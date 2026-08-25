// Drives the t3code client against a live server: pair, snapshot, and read the
// real read model. Not part of the suite -- it needs a running server and real
// data, so it is a measurement tool, not an assertion.
import { init, quit, nowMs } from "../../runtime/native.js";
import { busy, tick } from "../../runtime/http.js";
import { Snapshot, Thread, pair, savedToken, snapshot } from "../../apps/t3/client.js";

init();
const base = process.env["T3_URL"] ?? "http://127.0.0.1:47311";

function settle(): void {
  const deadline = nowMs() + 120000;
  while (busy() && nowMs() < deadline) tick();
  tick();
}

let token = savedToken();
const pairing = process.env["T3_PAIR"];
if (token.length === 0 && pairing !== undefined && pairing.length > 0) {
  pair(base, pairing, (t: string, err: string) => {
    if (err.length > 0) console.log("pair failed: " + err);
    else console.log("paired, token " + String(t.length) + " chars");
    token = t;
  });
  settle();
}
if (token.length === 0) { console.log("no token; set T3_PAIR"); quit(); process.exit(1); }

const t0 = nowMs();
snapshot(base, token, (snap: Snapshot | null, err: string) => {
  if (snap === null) { console.log("snapshot failed: " + err); return; }
  console.log("snapshot in " + String(Math.round(nowMs() - t0)) + " ms: "
              + String(snap.projects.length) + " projects, "
              + String(snap.threads.length) + " threads, seq "
              + String(snap.snapshotSequence));
  for (let i = 0; i < snap.projects.length; i++) {
    const p = snap.projects[i]!;
    let n = 0;
    let msgs = 0;
    for (let k = 0; k < snap.threads.length; k++) {
      const th: Thread = snap.threads[k]!;
      if (th.projectId === p.id) { n++; msgs += th.messages.length; }
    }
    console.log("  " + p.title + " — " + String(n) + " threads, " + String(msgs) + " messages");
  }
});
settle();
quit();
