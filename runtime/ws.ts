// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// WebSocket messages, delivered on the loop thread.
//
// Same arrangement as http.ts: the socket lives on a worker thread and is
// drained here between event dispatch and paint, so a handler may touch UI
// state directly. Messages arrive through a file rather than the FFI because
// they run to hundreds of kilobytes. ws:// and wss:// are the same from here;
// over wss the certificate is verified and a failure of trust is its own code.

import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { nowMs, wake, wsClose, wsDropped, wsOpen, wsPending, wsSend, wsState, wsTake } from "./native.js";
import { quietMark, spokeSince } from "./quiet.js";

export const WS_CONNECTING = 0;
export const WS_OPEN = 1;
export const WS_CLOSED = 2;

export const WS_ERR_DNS = -10;
export const WS_ERR_CONNECT = -11;
export const WS_ERR_SEND = -12;
export const WS_ERR_RECEIVE = -13;
export const WS_ERR_PROTOCOL = -14;
export const WS_ERR_URL = -16;
/** The TLS handshake failed for a reason other than trust. */
export const WS_ERR_TLS = -17;
/** The certificate is not trusted, or does not name the host in the URL. */
export const WS_ERR_CERT = -18;

export function wsErrorText(state: number): string {
  if (state === WS_ERR_DNS) return "host not found";
  if (state === WS_ERR_CONNECT) return "connection refused";
  if (state === WS_ERR_SEND) return "send failed";
  if (state === WS_ERR_RECEIVE) return "connection closed";
  if (state === WS_ERR_PROTOCOL) return "the server did not accept the upgrade";
  if (state === WS_ERR_URL) return "not a ws:// or wss:// url";
  if (state === WS_ERR_TLS) return "tls handshake failed";
  if (state === WS_ERR_CERT) return "certificate not trusted for this host";
  return "websocket failed (" + String(state) + ")";
}

class Sock {
  handle: number = 0;
  path: string = "";
  lastState: number = WS_CONNECTING;
  onMessage: (text: string) => void;
  onState: (state: number) => void;
  constructor(onMessage: (text: string) => void, onState: (state: number) => void) {
    this.onMessage = onMessage;
    this.onState = onState;
  }
}

const socks: Sock[] = [];
let seq = 0;

function scratchPath(): string {
  const t = process.env["TMPDIR"];
  const base = t !== undefined && t.length > 0 ? t : "/tmp";
  seq++;
  return base + "/mullion-ws-" + String(Math.floor(nowMs() * 1000)) + "-" + String(seq) + ".msg";
}

/** Connect. `onMessage` is called on the loop thread for every text message;
 *  `onState` whenever the connection's state changes, including failure. */
export function connect(url: string, headers: string[],
                        onMessage: (text: string) => void,
                        onState: (state: number) => void): number {
  let head = "";
  for (let i = 0; i < headers.length; i++) head += headers[i]! + "\r\n";
  const h = wsOpen(url, head);
  if (h < 0) { onState(h); return h; }
  const s = new Sock(onMessage, onState);
  s.handle = h;
  // One scratch file per socket, reused for every message: the content is
  // consumed immediately and never needs to outlive the call.
  s.path = scratchPath();
  socks.push(s);
  return h;
}

export function send(handle: number, text: string): void { wsSend(handle, text); }

export function close(handle: number): void {
  for (let i = 0; i < socks.length; i++) {
    if (socks[i]!.handle !== handle) continue;
    const p = socks[i]!.path;
    socks.splice(i, 1);
    wsClose(handle);
    if (existsSync(p)) { try { unlinkSync(p); } catch (e) { /* untidy, not wrong */ } }
    return;
  }
}

/** How many messages this socket has refused for exceeding the size ceiling.
 *  A subscription whose reply was dropped never completes, so a caller that has
 *  been waiting can check this and say so instead of showing a spinner. */
export function dropped(handle: number): number { return wsDropped(handle); }

/** True while any socket is live. */
export function busy(): boolean { return socks.length > 0; }

/** Drain every socket. Returns true if anything happened, which the loop treats
 *  as a reason to redraw, unless each callback that ran called `unchanged()`. */
export function tick(): boolean {
  if (socks.length === 0) return false;
  let did = false;
  for (let i = 0; i < socks.length; i++) {
    const s = socks[i]!;

    const st = wsState(s.handle);
    if (st !== s.lastState) {
      s.lastState = st;
      const mark = quietMark();
      s.onState(st);
      if (spokeSince(mark)) did = true;
    }

    // Bounded per tick: a burst of messages must not starve the frame. What is
    // left stays queued in the worker and arrives next tick.
    let budget = 32;
    while (budget > 0 && wsPending(s.handle) > 0) {
      budget--;
      const n = wsTake(s.handle, s.path);
      if (n <= 0) break;
      let text = "";
      try {
        text = readFileSync(s.path, "utf8");
      } catch (e) {
        text = "";
      }
      if (text.length > 0) {
        const mark = quietMark();
        s.onMessage(text);
        if (spokeSince(mark)) did = true;
      }
    }
    // The worker woke the loop once for messages this tick left queued; wake
    // it again, so the rest arrive on the next turn rather than the next event.
    if (budget === 0 && wsPending(s.handle) > 0) wake();
  }
  return did;
}

export function closeAll(): void {
  while (socks.length > 0) close(socks[0]!.handle);
}
