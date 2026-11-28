// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Drives the t3code client against a live server over its own WebSocket RPC.
// Not part of the suite -- it needs a running server and real data, so it is a
// measurement tool, not an assertion.
import { init, quit, nowMs } from "../../runtime/native.js";
import { tick as wsTick } from "../../runtime/ws.js";
import { tick as httpTick } from "../../runtime/http.js";
import { savedToken } from "../../apps/t3/client.js";
import { Shell, ShellItem, ThreadDetail, ThreadItem, open, subscribe } from "../../apps/t3/rpc.js";

init();
const base = process.env["T3_URL"] ?? "http://127.0.0.1:47311";

function pump(ms: number): void {
  const until = nowMs() + ms;
  while (nowMs() < until) { httpTick(); wsTick(); }
}

const token = savedToken();
if (token.length === 0) { console.log("no saved token"); quit(); process.exit(1); }

let state = -1;
open(base, token, (s: number) => { state = s; });
pump(2000);
console.log("socket state: " + String(state));

let shell: Shell | null = null;
let shellValues = 0;
const t0 = nowMs();
subscribe("orchestration.subscribeShell", "{}", (json: string) => {
  shellValues++;
  const item = JSON.parse(json) as ShellItem;
  if (item.kind === "snapshot") shell = item.snapshot;
});
pump(6000);
console.log("shell values: " + String(shellValues)
            + " in " + String(Math.round(nowMs() - t0)) + " ms");

if (shell === null) { console.log("no shell snapshot"); quit(); process.exit(1); }

const s: Shell = shell;
console.log(String(s.projects.length) + " projects, "
            + String(s.threads.length) + " threads");

// ---- the on-demand half: one thread's messages
// The client auto-opens the first thread of the first project, so measure that
// one rather than the first in the flat list.
let th = s.threads[0]!;
for (let i = 0; i < s.threads.length; i++) {
  if (s.threads[i]!.projectId === s.projects[0]!.id) { th = s.threads[i]!; break; }
}
console.log("subscribing to thread: " + th.title + " (" + th.id + ")");
let got = 0;
let msgs = -1;
let raw = 0;
let held: ThreadDetail | null = null;
subscribe("orchestration.subscribeThread", "{\"threadId\":\"" + th.id + "\"}",
          (json: string) => {
  got++;
  raw += json.length;
  const item = JSON.parse(json) as ThreadItem;
  if (item.kind === "snapshot") { held = item.snapshot.thread; msgs = held.messages.length; }
});
pump(10000);
console.log("thread values: " + String(got) + ", " + String(raw) + " bytes, messages: "
            + String(msgs));

if (held !== null) {
  const hd: ThreadDetail = held;
  console.log("held a thread with " + String(hd.messages.length) + " messages");
}
quit();
