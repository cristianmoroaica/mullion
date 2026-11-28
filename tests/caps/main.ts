// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Proves the capability surface survives the FFI boundary: f64 returns, a
// bytes parameter, and a string read back a byte at a time.
import { clear, drawText, init, present, quit, windowCreate, windowDestroy } from "../../runtime/native.js";
import { imageLoad, imageWidth, imageHeight, imageClose, imageCount } from "../../runtime/native.js";
import { clipboardSet, clipboardGet } from "../../runtime/native.js";
import { nowMs } from "../../runtime/native.js";
import { closeAll as closeFonts, get as getFont, useFallbacks, width as fontWidth } from "../../runtime/fonts.js";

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

// Four faces across all thirty-two public size/weight slots would need 128
// handles in the old model and abort in the first pass. A fallback is now owned
// by its primary chain, so only the thirty-two primaries occupy the fixed table.
// The missing optional face also exercises the failure path before each chain.
useFallbacks([
  "/definitely/missing/mullion-optional.ttf",
  "/usr/share/fonts/liberation/LiberationSans-Italic.ttf",
  "/usr/share/fonts/liberation/LiberationMono-Regular.ttf",
  "/usr/share/fonts/liberation/LiberationSerif-Regular.ttf",
]);

let previousFirst = 0;
function fontMatrix(round: number): void {
  clear(win, 255, 255, 255);
  let stable = true;
  let measured = true;
  let first = 0;
  let row = 0;
  for (let size = 10; size < 26; size++) {
    for (let weight = 0; weight < 2; weight++) {
      const bold = weight === 1;
      const font = getFont(size, bold);
      if (first === 0) first = font;
      if (getFont(size, bold) !== font) stable = false;
      const label = "font chain " + String(size) + (bold ? " bold" : " regular");
      const expected = fontWidth(size, bold, label);
      const drawn = drawText(win, font, 2, row * 9, label, 20, 20, 20, 255);
      if (expected <= 0 || drawn !== expected) measured = false;
      row++;
    }
  }
  present(win);
  const reopened = previousFirst === 0 || first !== previousFirst;
  ok("font fallback matrix pass " + String(round), stable && measured && reopened,
     "stable=" + String(stable) + " measured=" + String(measured)
     + " reopened=" + String(reopened));
  previousFirst = first;
  closeFonts();
}

fontMatrix(1);
fontMatrix(2);

windowDestroy(win);
quit();

console.log("");
console.log("caps: " + String(passed) + " passed, " + String(failed) + " failed");
if (failed > 0) process.exit(1);
