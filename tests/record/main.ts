// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Microphone capture at both native and public-runtime boundaries. The test
// source is deterministic, so levels, duration, limits, finalization and
// cancellation need no audio hardware.
import { init, nowMs, quit } from "../../runtime/native.js";
import {
  ERR_ARG, ERR_FULL, ERR_HANDLE, ERR_INIT, ERR_IO,
  recordCancel, recordCount, recordDeviceCount, recordDeviceNameByte,
  recordDurationMs, recordKeep, recordLevelX1000, recordOpen, recordPoll, recordStop
} from "../../runtime/native.js";
import {
  FAILED, STOPPED, count, devices, start, tick
} from "../../runtime/recording.js";

let passed = 0;
let failed = 0;
function ok(name: string, cond: boolean, detail: string): void {
  if (cond) { passed++; console.log("  ok   " + name); }
  else { failed++; console.log("  FAIL " + name + "  " + detail); }
}

const dir = process.env["MULLION_RECORD_DIR"];
if (dir === undefined || dir.length === 0) process.exit(1);
const at = (name: string): string => dir + "/" + name;

function pollFor(record: number, ms: number): void {
  const until = nowMs() + ms;
  while (nowMs() < until) recordPoll(record);
  recordPoll(record);
}

function deviceName(index: number): string {
  let name = "";
  for (let i = 0; ; i++) {
    const b = recordDeviceNameByte(index, i);
    if (b < 0) break;
    name += String.fromCharCode(b);
  }
  return name;
}

ok("recording refuses use before initialization", recordOpen(at("before-init.wav"), -1) === ERR_INIT, "");
init();

ok("the deterministic microphone is enumerated", recordDeviceCount() === 1, String(recordDeviceCount()));
ok("its name crosses the scalar FFI", deviceName(0) === "Mullion test microphone", deviceName(0));
ok("the public device snapshot agrees", devices()[0] === "Mullion test microphone", devices()[0]!);
ok("an invalid device is refused", recordOpen(at("invalid.wav"), 2) === ERR_ARG, "");

const first = recordOpen(at("native.wav"), 0);
ok("native recording opens", first > 0, String(first));
ok("one recorder is live", recordCount() === 1, String(recordCount()));
pollFor(first, 120);
const quiet = recordLevelX1000(first);
pollFor(first, 260);
const loud = recordLevelX1000(first);
ok("the test source reports a quiet level", quiet > 40 && quiet < 100, String(quiet));
ok("its later loud section is stronger", loud > 300 && loud > quiet * 4, String(loud));
ok("duration follows captured samples", recordDurationMs(first) >= 300 && recordDurationMs(first) < 900,
   String(recordDurationMs(first)));
ok("stop finalizes but retains ownership", recordStop(first) === 0 && recordCount() === 1,
   String(recordCount()));
ok("keep transfers the finalized file", recordKeep(first) === 0 && recordCount() === 0,
   String(recordCount()));
ok("a stopped handle is stale", recordStop(first) === ERR_HANDLE, "");
ok("an existing path is never overwritten", recordOpen(at("native.wav"), -1) === ERR_IO, "");

let stoppedPath = "";
let levels = 0;
const publicRecorder = start(at("public.wav"));
publicRecorder.onLevel = (level: number, seconds: number) => {
  if (level > 0 && seconds > 0) levels++;
};
publicRecorder.onStopped = (path: string) => { stoppedPath = path; };
const publicUntil = nowMs() + 320;
while (nowMs() < publicUntil) tick();
publicRecorder.stop();
ok("the public recorder delivers levels", levels > 0, String(levels));
ok("the public recorder stops with its path",
   publicRecorder.state() === STOPPED && stoppedPath === at("public.wav"), stoppedPath);
ok("a stopped public take is still owned", count() === 1, String(count()));
ok("keep transfers the public take", publicRecorder.keep() === at("public.wav") && count() === 0,
   String(count()));

let failedReason = "";
const refused = start(at("public.wav"));
refused.onError = (reason: string) => { failedReason = reason; };
tick();
ok("a start failure is an app state", refused.state() === FAILED && failedReason.length > 0, failedReason);

const cancelled = start(at("cancelled.wav"));
tick();
cancelled.cancel();
ok("cancel releases its native recorder", count() === 0, String(count()));

const rejectedTake = start(at("discarded.wav"));
const rejectedUntil = nowMs() + 80;
while (nowMs() < rejectedUntil) tick();
rejectedTake.stop();
rejectedTake.discard();
ok("discard releases a finalized take", count() === 0, String(count()));

const many: number[] = [];
for (let i = 0; i < 4; i++) many.push(recordOpen(at("many-" + String(i) + ".wav"), -1));
ok("four recorders fit the fixed table", many[3]! > 0 && recordCount() === 4, String(recordCount()));
ok("a fifth recorder is refused", recordOpen(at("many-extra.wav"), -1) === ERR_FULL, "");
for (let i = 0; i < many.length; i++) recordCancel(many[i]!);
ok("cancelling all returns every slot", recordCount() === 0, String(recordCount()));

const abandoned = recordOpen(at("abandoned.wav"), -1);
ok("a final recorder opens", abandoned > 0, String(abandoned));
pollFor(abandoned, 80);
ok("the final recorder becomes an unclaimed take", recordStop(abandoned) === 0, "");
quit();

console.log("");
console.log("record: " + String(passed) + " passed, " + String(failed) + " failed");
process.exit(failed === 0 ? 0 : 1);
