// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Heap steadiness under repeated JSON.parse (#12). A typed parse of a small
// status document runs in a tight loop, then once per frame from the app loop
// with the parsed value read and dropped, as a polling client does. The live
// heap is sampled through heapKb(), which counts what malloc holds rather than
// the pages the OS has mapped, so the allocator's own caching does not read
// as a leak. MULLION_HEAP_INTERVAL_MS switches the frame hook for a timer at
// that period, for a slow run like the one in the report.
import { Config, heapKb, invalidate, privateKb, run } from "../../runtime/app.js";
import { onFrame, setInterval } from "../../runtime/timers.js";

const json = "{\"sync\":{\"phase\":\"ready\",\"revision\":12345,\"peers\":[{\"id\":\"a1\",\"name\":\"alpha\",\"online\":true},{\"id\":\"b2\",\"name\":\"beta\",\"online\":false},{\"id\":\"c3\",\"name\":\"gamma\",\"online\":true}],\"unread\":7,\"last\":\"2026-08-26T01:00:00Z\",\"note\":\"a small status document about three hundred and fifty bytes long, like the one a messenger polls\"}}";
let phase = "";
let ticks = 0;

function poll(): void {
  const parsed = JSON.parse(json) as { sync: { phase: string; unread: number } };
  phase = parsed.sync.phase + " " + String(parsed.sync.unread);
}

// The first parses allocate the parser's own tables once (about 150 KiB on
// scriptc 0.4.17). Take the baseline after them, so it measures what repeated
// parses keep, not that one-time cost.
for (let i = 0; i < 100; i++) poll();
const before = heapKb();
for (let i = 0; i < 20000; i++) poll();
console.log("loop parses 20000 heap_before " + String(before) + " heap_after " + String(heapKb()));

const intervalMs = parseInt(process.env["MULLION_HEAP_INTERVAL_MS"] ?? "0", 10);
const every = intervalMs > 0 ? 5 : 1000;

function tick(): void {
  poll();
  ticks++;
  if (ticks % every === 0) {
    console.log("tick " + String(ticks) + " heap_kb " + String(heapKb()) + " private_kb " + String(privateKb()));
  }
  invalidate();
}

function frame(now: number): void {
  onFrame(frame);
  tick();
}

if (intervalMs > 0) setInterval(intervalMs, tick);
else onFrame(frame);

function render(): number {
  return (
    <box style={{ padding: 16, gap: 8, background: "#ffffff" }}>
      <text style={{ color: "#000000" }}>polling</text>
      <text style={{ color: "#000000" }}>{"phase " + phase}</text>
    </box>
  );
}

const cfg = new Config();
cfg.title = "heap";
cfg.width = 320;
cfg.height = 120;
run(cfg, render);
