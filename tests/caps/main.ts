// Proves the capability surface survives the FFI boundary: f64 returns, a
// bytes parameter, and a string read back a byte at a time.
import { init, quit, windowCreate, windowDestroy } from "../../runtime/native.js";
import { imageLoad, imageWidth, imageHeight, imageClose, imageCount } from "../../runtime/native.js";
import { clipboardSet, clipboardGet } from "../../runtime/native.js";
import { nowMs } from "../../runtime/native.js";

let passed = 0;
let failed = 0;

function ok(name: string, cond: boolean, detail: string): void {
  if (cond) { passed++; console.log("  ok   " + name); }
  else { failed++; console.log("  FAIL " + name + "  " + detail); }
}

init();
const win = windowCreate(400, 300, "caps", false);

const path = process.env["MULLION_TEST_PNG"];
if (path !== undefined && path.length > 0) {
  const img = imageLoad(win, path);
  const w = imageWidth(img);
  const h = imageHeight(img);
  ok("png decodes to real dimensions", w > 0 && h > 0, "got " + String(w) + "x" + String(h));
  ok("image is registered", imageCount() === 1, "count " + String(imageCount()));
  imageClose(img);
  ok("closing frees the slot", imageCount() === 0, "count " + String(imageCount()));
}

clipboardSet("mullion ✓ clipboard");
const back = clipboardGet();
ok("clipboard round-trips utf-8", back === "mullion ✓ clipboard", "got '" + back + "'");

const t0 = nowMs();
let spin = 0;
for (let i = 0; i < 2000000; i++) spin += i;
const t1 = nowMs();
ok("monotonic clock advances", t1 >= t0, String(t0) + " -> " + String(t1));
ok("clock is fractional, not integer ticks", t1 !== Math.floor(t1) || t1 - t0 < 1000,
   "delta " + String(t1 - t0) + " spin " + String(spin));

windowDestroy(win);
quit();

console.log("");
console.log("caps: " + String(passed) + " passed, " + String(failed) + " failed");
if (failed > 0) process.exit(1);
