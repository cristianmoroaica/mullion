// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// HTTP for the event loop.
//
// Two constraints shape this. The FFI returns scalars, so a response body
// cannot come back through it -- pulling 200 KB one byte at a time would be
// 200,000 calls. The native side writes the body to a file instead and this
// module reads it with `readFileSync`, which is one syscall regardless of size.
// And the loop must stay non-blocking: requests run on a worker thread and are
// polled here, so a slow server stalls nothing but its own request.
//
// http:// and https:// alike. Over https the certificate is verified against
// the system trust store and the host name in the URL; there is no option to
// skip either, so a failure of trust is a distinct code rather than a warning.

import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { httpBegin, httpPoll, httpClose, nowMs } from "./native.js";
import { quietMark, spokeSince } from "./quiet.js";

export const HTTP_PENDING = 0;

/** Negative statuses a response can carry. They are distinct values rather
 *  than one generic failure so a caller can tell "server refused the
 *  connection" from "the URL was never valid". */
export const ERR_DNS = -10;
export const ERR_CONNECT = -11;
export const ERR_SEND = -12;
export const ERR_RECEIVE = -13;
export const ERR_PARSE = -14;
export const ERR_FILE = -15;
export const ERR_URL = -16;
/** The TLS handshake failed for a reason other than trust: the peer is not
 *  speaking TLS, or no protocol version is shared. */
export const ERR_TLS = -17;
/** The certificate chain is not trusted by the system store, or does not
 *  name the host in the URL. Nothing downgrades this to a warning. */
export const ERR_CERT = -18;
/** The caller's own deadline passed with no answer. Distinct from
 *  ERR_RECEIVE, which is the peer closing early. */
export const ERR_TIMEOUT = -19;

export function errorText(status: number): string {
  if (status === ERR_DNS) return "host not found";
  if (status === ERR_CONNECT) return "connection refused";
  if (status === ERR_SEND) return "send failed";
  if (status === ERR_RECEIVE) return "connection closed early";
  if (status === ERR_PARSE) return "malformed response";
  if (status === ERR_FILE) return "could not write the response body";
  if (status === ERR_URL) return "not an http:// or https:// url";
  if (status === ERR_TLS) return "tls handshake failed";
  if (status === ERR_CERT) return "certificate not trusted for this host";
  if (status === ERR_TIMEOUT) return "timed out";
  return "request failed (" + status + ")";
}

export class Response {
  status: number = 0;
  body: string = "";
  /** True only for 2xx. A 404 is a completed request, not an error, so callers
   *  that only care whether it worked check this rather than the status. */
  ok: boolean = false;
  error: string = "";
}

export class Request {
  method: string = "GET";
  url: string = "";
  /** Header lines without CRLF -- "Authorization: Bearer x". */
  headers: string[] = [];
  body: string = "";
}

class Pending {
  handle: number = 0;
  path: string = "";
  started: number = 0;
  timeoutMs: number = 0;
  done: (r: Response) => void;
  constructor(done: (r: Response) => void) { this.done = done; }
}

const inflight: Pending[] = [];

// A request that timed out has already been reported to its caller, but its
// worker thread is still sitting on a socket. Closing the handle would join
// that thread and block the UI for exactly as long as the timeout was meant to
// avoid, so the handle moves here and is reaped in a later tick once the worker
// gives up on its own.
const abandoned: Pending[] = [];
let seq = 0;

function tmpDir(): string {
  const t = process.env["TMPDIR"];
  return t !== undefined && t.length > 0 ? t : "/tmp";
}

// The body file needs a name no concurrent request can collide with. A counter
// alone is not enough -- two Mullion processes would both start at 1 -- so the
// clock joins it.
function bodyPath(): string {
  seq++;
  const stamp = Math.floor(nowMs() * 1000);
  return tmpDir() + "/mullion-http-" + stamp + "-" + seq + ".body";
}

function readAndRemove(path: string): string {
  if (!existsSync(path)) return "";
  let text = "";
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    text = "";
  }
  try {
    unlinkSync(path);
  } catch (e) {
    // A leftover temp file is untidy, not incorrect; never fail a good
    // response because the cleanup did not take.
  }
  return text;
}

/** Send a request. `done` is called on the loop thread once it completes, so
 *  it may touch UI state and call `invalidateAll()` directly.
 *
 *  `timeoutMs` of 0 means wait indefinitely. */
export function send(req: Request, timeoutMs: number, done: (r: Response) => void): void {
  const path = bodyPath();
  let head = "";
  for (let i = 0; i < req.headers.length; i++) head += req.headers[i]! + "\r\n";

  const h = httpBegin(req.method, req.url, head, req.body, path);
  if (h < 0) {
    const r = new Response();
    r.status = h;
    r.error = errorText(h);
    done(r);
    return;
  }
  const p = new Pending(done);
  p.handle = h;
  p.path = path;
  p.started = nowMs();
  p.timeoutMs = timeoutMs;
  inflight.push(p);
}

/** Convenience wrappers. JSON is the only body shape these produce, which is
 *  what a local helper process speaks. */
export function get(url: string, headers: string[], done: (r: Response) => void): void {
  const req = new Request();
  req.method = "GET";
  req.url = url;
  req.headers = headers;
  send(req, 0, done);
}

export function postJson(url: string, headers: string[], json: string,
                         done: (r: Response) => void): void {
  const req = new Request();
  req.method = "POST";
  req.url = url;
  const h: string[] = [];
  for (let i = 0; i < headers.length; i++) h.push(headers[i]!);
  h.push("Content-Type: application/json");
  req.headers = h;
  req.body = json;
  send(req, 0, done);
}

/** True while any request is outstanding, or a timed-out worker is still being
 *  waited for. */
export function busy(): boolean { return inflight.length > 0 || abandoned.length > 0; }

/** Milliseconds until the earliest request deadline passes, or -1 if no
 *  request has one. A finished request wakes the loop from its worker; a
 *  deadline is the loop's own business, so it bounds the sleep like a timer. */
export function nextDeadline(): number {
  let soonest = -1;
  const now = nowMs();
  for (let i = 0; i < inflight.length; i++) {
    const p = inflight[i]!;
    if (p.timeoutMs <= 0) continue;
    // tick() times a request out once strictly more than timeoutMs passed.
    let left = Math.ceil(p.started + p.timeoutMs - now) + 1;
    if (left < 0) left = 0;
    if (soonest < 0 || left < soonest) soonest = left;
  }
  return soonest;
}

/** Called once per loop iteration. Completed requests fire their callbacks
 *  here, on the render thread. Returns true if any completed, which the loop
 *  treats as a reason to redraw -- a callback should not have to remember to
 *  ask for one after changing what the UI shows. A callback that calls
 *  `unchanged()` is left out of that. */
export function tick(): boolean {
  reap();
  if (inflight.length === 0) return false;
  const now = nowMs();

  // Collect first, fire after: a callback is free to start another request,
  // and mutating `inflight` mid-scan would skip entries.
  const ready: Pending[] = [];
  const ripe: Response[] = [];
  let i = 0;
  while (i < inflight.length) {
    const p = inflight[i]!;
    const status = httpPoll(p.handle);
    const timedOut = p.timeoutMs > 0 && now - p.started > p.timeoutMs;
    if (status === HTTP_PENDING && !timedOut) { i++; continue; }

    const r = new Response();
    if (timedOut && status === HTTP_PENDING) {
      r.status = ERR_TIMEOUT;
      r.error = "timed out after " + p.timeoutMs + "ms";
    } else if (status < 0) {
      r.status = status;
      r.error = errorText(status);
    } else {
      r.status = status;
      r.ok = status >= 200 && status < 300;
      r.body = readAndRemove(p.path);
    }
    if (status === HTTP_PENDING) abandoned.push(p);   // timed out; reap later
    else httpClose(p.handle);
    inflight.splice(i, 1);
    ready.push(p);
    ripe.push(r);
  }

  let spoke = false;
  for (let k = 0; k < ready.length; k++) {
    const mark = quietMark();
    ready[k]!.done(ripe[k]!);
    if (spokeSince(mark)) spoke = true;
  }
  return spoke;
}

/** Release handles whose workers have finally finished after a timeout. The
 *  body file is discarded: the caller was told the request failed and must not
 *  see a late answer. */
function reap(): void {
  let i = 0;
  while (i < abandoned.length) {
    const p = abandoned[i]!;
    if (httpPoll(p.handle) === HTTP_PENDING) { i++; continue; }
    httpClose(p.handle);
    readAndRemove(p.path);
    abandoned.splice(i, 1);
  }
}
