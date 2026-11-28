// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The WebSocket client against a real server: handshake, echo, a message far
// larger than one frame, a burst, a server-initiated ping, the refusals, and
// the same conversation again over TLS.
import { init, quit, nowMs } from "../../runtime/native.js";
import { WS_OPEN, WS_CLOSED, WS_ERR_CERT, WS_ERR_TLS, WS_ERR_URL, WS_ERR_CONNECT,
         busy, close, connect, dropped, send, tick } from "../../runtime/ws.js";

let passed = 0;
let failed = 0;
function ok(name: string, cond: boolean, detail: string): void {
  if (cond) { passed++; console.log("  ok   " + name); }
  else { failed++; console.log("  FAIL " + name + "  " + detail); }
}

init();
const port = process.env["MULLION_TEST_PORT"]!;
// MULLION_TEST_TLS makes the port a wss one, so the size-ceiling run below can
// be repeated over TLS without a second entry point.
const scheme = process.env["MULLION_TEST_TLS"] !== undefined ? "wss://localhost:" : "ws://127.0.0.1:";
const url = scheme + port + "/";

function pump(ms: number): void {
  const until = nowMs() + ms;
  while (nowMs() < until) tick();
}

// ---- the size ceiling, run as its own process so MULLION_WS_MAX_MSG is in
// effect from the start. A message over the ceiling must be discarded without
// desynchronising the stream: the frames are already on the wire, so a client
// that merely stops reading would misparse everything after them.
if (process.env["MULLION_WS_OVERSIZE"] !== undefined) {
  const got: string[] = [];
  let up = false;
  const hb = connect(url, [], (text: string) => { got.push(text); },
                     (st: number) => { if (st === WS_OPEN) up = true; });
  pump(1500);
  ok("the handshake completed", up, "never reached open");

  send(hb, "big");                    // 300 KB, against a 64 KB ceiling
  pump(3000);
  ok("an oversized message is not delivered", got.length === 0,
     String(got.length) + " messages");
  ok("the drop is counted", dropped(hb) === 1, "count " + String(dropped(hb)));

  send(hb, "hello");
  pump(1500);
  ok("the stream survives the drop", got.length === 1 && got[0] === "echo:hello",
     String(got.length) + " messages, first [" + (got.length > 0 ? got[0]! : "") + "]");

  close(hb);
  quit();
  console.log("websocket: " + String(passed) + " passed, " + String(failed) + " failed");
  process.exit(failed === 0 ? 0 : 1);
}

// ---- a refusal happens before any socket is opened
let urlState = 0;
connect("http://example.com/", [], (t: string) => { }, (st: number) => { urlState = st; });
ok("a non-ws scheme is refused", urlState === WS_ERR_URL, "state " + String(urlState));

// ---- the real connection
const seen: string[] = [];
let opened = false;
let closed = false;
const h = connect(url, [], (text: string) => { seen.push(text); },
                  (st: number) => {
                    if (st === WS_OPEN) opened = true;
                    if (st === WS_CLOSED) closed = true;
                  });
ok("connect returned a handle", h > 0, "got " + String(h));
pump(1500);
ok("the handshake completed", opened, "never reached open");

send(h, "hello");
pump(1000);
ok("a text message round-trips", seen.length === 1 && seen[0] === "echo:hello",
   String(seen.length) + " messages, first [" + (seen.length > 0 ? seen[0]! : "") + "]");

// A 300 KB message spans many TCP reads and exercises the 64-bit length path.
seen.splice(0, seen.length);
send(h, "big");
pump(3000);
ok("a large message arrives whole",
   seen.length === 1 && seen[0]!.length === 300000,
   seen.length === 1 ? "length " + String(seen[0]!.length) : String(seen.length) + " messages");

// Ten at once: the drain is bounded per tick, so this also checks nothing is lost.
seen.splice(0, seen.length);
send(h, "burst");
pump(2000);
ok("every message in a burst arrives", seen.length === 10, "got " + String(seen.length));
let ordered = true;
for (let i = 0; i < seen.length; i++) if (seen[i] !== "burst-" + String(i)) ordered = false;
ok("a burst keeps its order", ordered, "out of order");

// The server pings; if our pong were missing it would eventually drop us.
seen.splice(0, seen.length);
send(h, "ping");
pump(1500);
ok("a server ping is answered and the socket survives",
   seen.length === 1 && seen[0] === "pinged", String(seen.length) + " messages");

seen.splice(0, seen.length);
send(h, "bye");
pump(1500);
ok("a server close is reported", closed, "never saw closed");

close(h);
ok("closing releases the socket", !busy(), "still busy");

// ---- a refused connection reports itself rather than hanging
let deadState = 0;
connect("ws://127.0.0.1:1/", [], (t: string) => { },
        (st: number) => { deadState = st; });
pump(2000);
ok("a refused connection is reported", deadState === WS_ERR_CONNECT,
   "state " + String(deadState));

// ---- over TLS: the same conversation on a verified session
const wssPort = process.env["MULLION_TEST_WSS_PORT"];
if (wssPort !== undefined && wssPort.length > 0) {
  const wss = "wss://localhost:" + wssPort + "/";
  const got: string[] = [];
  let up = false;
  let down = false;
  const hs = connect(wss, [], (text: string) => { got.push(text); },
                     (st: number) => {
                       if (st === WS_OPEN) up = true;
                       if (st === WS_CLOSED) down = true;
                     });
  pump(2000);
  ok("the wss handshake completed", up, "never reached open, state " + String(hs));

  send(hs, "hello");
  pump(1000);
  ok("a text message round-trips over wss", got.length === 1 && got[0] === "echo:hello",
     String(got.length) + " messages");

  got.splice(0, got.length);
  send(hs, "big");
  pump(3000);
  ok("a large message arrives whole over wss",
     got.length === 1 && got[0]!.length === 300000,
     got.length === 1 ? "length " + String(got[0]!.length) : String(got.length) + " messages");

  got.splice(0, got.length);
  send(hs, "ping");
  pump(1500);
  ok("a server ping over wss is answered", got.length === 1 && got[0] === "pinged",
     String(got.length) + " messages");

  got.splice(0, got.length);
  send(hs, "bye");
  pump(1500);
  ok("a server close over wss is reported", down, "never saw closed");
  close(hs);

  // Trust is decided before the upgrade is even attempted.
  const rogue = process.env["MULLION_TEST_WSS_ROGUE_PORT"]!;
  let rogueState = 0;
  connect("wss://localhost:" + rogue + "/", [], (t: string) => { },
          (st: number) => { rogueState = st; });
  pump(2000);
  ok("a wss certificate from an unknown ca is refused", rogueState === WS_ERR_CERT,
     "state " + String(rogueState));

  // wss to the plain ws port: nothing there speaks TLS.
  let plainState = 0;
  connect("wss://127.0.0.1:" + port + "/", [], (t: string) => { },
          (st: number) => { plainState = st; });
  pump(2000);
  ok("wss to a plain ws port is a handshake failure", plainState === WS_ERR_TLS,
     "state " + String(plainState));
}

quit();
console.log("websocket: " + String(passed) + " passed, " + String(failed) + " failed");
process.exit(failed === 0 ? 0 : 1);
