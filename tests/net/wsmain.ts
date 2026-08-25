// The WebSocket client against a real server: handshake, echo, a message far
// larger than one frame, a burst, a server-initiated ping, and the refusals.
import { init, quit, nowMs } from "../../runtime/native.js";
import { WS_OPEN, WS_CLOSED, WS_ERR_TLS, WS_ERR_URL, WS_ERR_CONNECT,
         busy, close, connect, dropped, send, tick } from "../../runtime/ws.js";

let passed = 0;
let failed = 0;
function ok(name: string, cond: boolean, detail: string): void {
  if (cond) { passed++; console.log("  ok   " + name); }
  else { failed++; console.log("  FAIL " + name + "  " + detail); }
}

init();
const port = process.env["MULLION_TEST_PORT"]!;
const url = "ws://127.0.0.1:" + port + "/";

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
  console.log(String(passed) + " passed, " + String(failed) + " failed");
  process.exit(failed === 0 ? 0 : 1);
}

// ---- refusals happen before any socket is opened
let tlsState = 0;
connect("wss://example.com/", [], (t: string) => { }, (st: number) => { tlsState = st; });
ok("wss is refused, not downgraded", tlsState === WS_ERR_TLS, "state " + String(tlsState));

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

quit();
console.log(String(passed) + " passed, " + String(failed) + " failed");
process.exit(failed === 0 ? 0 : 1);
