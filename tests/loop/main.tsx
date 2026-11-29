// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// node: callbacks arrive while a window is open. A child process prints, a
// request reaches a listening server, a watched file changes and a setTimeout
// comes due; each prints how late it ran and repaints. Once all four arrived,
// the window closes with the server still listening, and the process must end
// anyway.

import { Config, Win, closeWindow, invalidate, run } from "../../runtime/app.js";
import { spawn } from "node:child_process";
import * as http from "node:http";
import * as fs from "node:fs";

const watched = process.env["LOOP_WATCH"] ?? "/tmp/mullion-loop-watch.json";
let frames = 0;
let arrived = 0;
let shown = "waiting";
let win: Win | null = null;
const seen: string[] = [];

function arrive(event: string, due: number): void {
  if (seen.indexOf(event) >= 0) return;
  seen.push(event);
  arrived++;
  shown = event;
  console.log("loop: " + event + " late=" + String(Date.now() - due));
  invalidate();
  if (arrived === 4) {
    setTimeout(() => {
      console.log("loop: done");
      if (win !== null) closeWindow(win);
    }, 50);
  }
}

fs.writeFileSync(watched, "{}");
const started = Date.now();

const timeoutDue = started + 100;
setTimeout(() => { arrive("timeout", timeoutDue); }, 100);

const childDue = Date.now() + 200;
const child = spawn("sh", ["-c", "sleep 0.2; echo out"]);
child.stdout!.on("data", (_d: Buffer) => { arrive("child", childDue); });

let httpDue = 0;
const server = http.createServer((_req, res) => {
  res.end("ok");
  arrive("http", httpDue);
});
server.listen(0, "127.0.0.1", () => {
  const addr = server.address() as { port: number };
  httpDue = Date.now() + 300;
  spawn("sh", ["-c", "sleep 0.3; curl -s -o /dev/null http://127.0.0.1:" + String(addr.port) + "/cb"]);
});

let watchDue = 0;
fs.watch(watched, () => { if (watchDue > 0) arrive("watch", watchDue); });
setTimeout(() => {
  watchDue = Date.now();
  fs.writeFileSync(watched, "{\"changed\":1}");
}, 400);

function render(): JSX.Element {
  frames++;
  console.log("frame " + String(frames));
  return (
    <box style={{ padding: 10, background: "#ffffff" }}>
      <text style={{ color: "#000000" }}>{shown}</text>
    </box>
  );
}

const cfg = new Config();
cfg.title = "loop";
cfg.width = 200;
cfg.height = 60;
run(cfg, render, (w: Win) => { win = w; });
