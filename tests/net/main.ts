// Exercises the HTTP capability end to end against a real server: status
// handling, chunked framing, UTF-8 bodies, a body far too large to move over
// the FFI, request headers, and every failure mode that has its own code.
import { init, quit } from "../../runtime/native.js";
import { Request, Response, ERR_CONNECT, ERR_TLS, ERR_URL,
         get, postJson, send, busy, tick } from "../../runtime/http.js";
import { nowMs } from "../../runtime/native.js";

// A checked cast of JSON.parse's result only accepts JSON-representable
// shapes, so this is a record type, not a class.
type EchoReply = { echo: { n: number }; len: number };

let passed = 0;
let failed = 0;

function ok(name: string, cond: boolean, detail: string): void {
  if (cond) { passed++; console.log("  ok   " + name); }
  else { failed++; console.log("  FAIL " + name + "  " + detail); }
}

init();

const port = process.env["MULLION_TEST_PORT"];
if (port === undefined || port.length === 0) {
  console.log("MULLION_TEST_PORT is not set");
  quit();
  process.exit(1);
}
const base = "http://127.0.0.1:" + port;

/** Drive the poll loop until everything in flight has settled. The runtime
 *  loop does this between frames; a test has no frames, so it spins. */
function settle(): void {
  const deadline = nowMs() + 15000;
  while (busy() && nowMs() < deadline) tick();
  tick();
  if (busy()) { failed++; console.log("  FAIL requests never settled"); }
}

get(base + "/hello", [], (r: Response) => {
  ok("200 body arrives intact", r.body === "hello mullion", "[" + r.body + "]");
  ok("200 is ok", r.ok && r.status === 200, "status " + String(r.status));
});
settle();

get(base + "/missing", [], (r: Response) => {
  ok("404 reports its status", r.status === 404, "status " + String(r.status));
  // A 404 is a completed request. Conflating it with a transport failure would
  // make a caller retry something the server answered clearly.
  ok("404 is not ok", !r.ok, "ok was true");
  ok("404 still yields a body", r.body === "nope", "[" + r.body + "]");
});
settle();

get(base + "/chunked", [], (r: Response) => {
  ok("chunked body is reassembled", r.body === "chunk one chunk two chunk three",
     "[" + r.body + "]");
});
settle();

get(base + "/big", [], (r: Response) => {
  // 300 lines of 1025 bytes. The point is that this costs one file read, not
  // 300,000 FFI calls.
  ok("large body is complete", r.body.length === 300 * 1025,
     "got " + String(r.body.length));
});
settle();

get(base + "/utf8", [], (r: Response) => {
  ok("utf-8 body decodes", r.body === "héllo — ünïcode ✓", "[" + r.body + "]");
});
settle();

get(base + "/header", ["X-Probe: mullion"], (r: Response) => {
  ok("request headers are sent", r.body === "mullion", "[" + r.body + "]");
});
settle();

postJson(base + "/echo", [], "{\"n\":42}", (r: Response) => {
  // The server re-serialises what it parsed, so compare against parsed values
  // rather than its exact spacing.
  const echoed = JSON.parse(r.body) as EchoReply;
  ok("post body reaches the server", r.ok && echoed.echo.n === 42,
     "status " + String(r.status) + " [" + r.body + "]");
  ok("content-length matches the body", echoed.len === 8, "[" + r.body + "]");
});
settle();

// A refused connection must be distinguishable from a server that answered.
// Port 1 is reserved and nothing listens there.
get("http://127.0.0.1:1/", [], (r: Response) => {
  ok("refused connection is reported", r.status === ERR_CONNECT,
     "status " + String(r.status));
  ok("failure carries an explanation", r.error.length > 0, "error was empty");
});
settle();

// https is rejected rather than silently downgraded to plaintext.
get("https://example.com/", [], (r: Response) => {
  ok("https is refused, not downgraded", r.status === ERR_TLS,
     "status " + String(r.status));
});
settle();

get("ftp://example.com/", [], (r: Response) => {
  ok("non-http scheme is refused", r.status === ERR_URL, "status " + String(r.status));
});
settle();

// Several at once: the whole point of the worker-thread design.
let done = 0;
for (let i = 0; i < 4; i++) {
  get(base + "/hello", [], (r: Response) => { if (r.ok) done++; });
}
settle();
ok("concurrent requests all complete", done === 4, "completed " + String(done));

const req = new Request();
req.method = "GET";
req.url = base + "/hello";
send(req, 5000, (r: Response) => {
  ok("explicit timeout does not fire early", r.ok, "status " + String(r.status));
});
settle();

quit();
console.log(String(passed) + " passed, " + String(failed) + " failed");
process.exit(failed === 0 ? 0 : 1);
