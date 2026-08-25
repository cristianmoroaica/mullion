// Real-scale probe: fetch t3code's orchestration snapshot through Mullion's
// HTTP client, then see whether parsing it is viable at all.
import { init, quit, nowMs } from "../../runtime/native.js";
import { Response, get, busy, tick } from "../../runtime/http.js";

type Project = { id: string; title: string };
type Thread = { id: string; title: string; projectId: string };
type Snapshot = { projects: Project[]; threads: Thread[]; snapshotSequence: number };

init();
const url = process.env["T3_URL"]!;
const at = process.env["T3_TOKEN"]!;
const t0 = nowMs();
let body = "";
get(url, ["Authorization: Bearer " + at], (r: Response) => {
  console.log("fetch: status " + String(r.status) + " in " + String(Math.round(nowMs() - t0)) + " ms, "
              + String(r.body.length) + " chars");
  body = r.body;
});
const deadline = nowMs() + 120000;
while (busy() && nowMs() < deadline) tick();
tick();

if (body.length > 0) {
  const t1 = nowMs();
  const snap = JSON.parse(body) as Snapshot;
  console.log("parse: " + String(Math.round(nowMs() - t1)) + " ms");
  console.log("projects: " + String(snap.projects.length)
              + "  threads: " + String(snap.threads.length)
              + "  seq: " + String(snap.snapshotSequence));
  for (let i = 0; i < snap.projects.length && i < 3; i++) {
    console.log("  project " + snap.projects[i]!.title);
  }
}
quit();
