// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Callbacks that change nothing do not repaint. A fast interval and a request
// whose callbacks call unchanged() leave the frame count where it was; a timer
// that changes state repaints, and so does invalidate() after unchanged().
// Prints the frame count at each step.

import { Config, Win, closeWindow, invalidate, run, unchanged } from "../../runtime/app.js";
import { get, Response } from "../../runtime/http.js";
import { cancel, setInterval, setTimer } from "../../runtime/timers.js";

const URL = process.env["QUIET_URL"] ?? "";
let frames = 0;
let ticks = 0;
let shown = "idle";

const ticker = setInterval(10, () => { ticks++; unchanged(); });
if (URL.length > 0) {
  setTimer(100, () => {
    unchanged();
    get(URL, [], (r: Response) => {
      unchanged();
      console.log("quiet:http:" + (r.ok ? "ok" : "failed"));
    });
  });
}
setTimer(600, () => {
  console.log("quiet:idle:frames=" + String(frames) + ":ticks=" + String(ticks >= 40 ? "many" : String(ticks)));
  unchanged();
});
setTimer(650, () => { shown = "changed"; });
setTimer(750, () => {
  console.log("quiet:changed:frames=" + String(frames));
  unchanged();
});
setTimer(800, () => { unchanged(); invalidate(); });
setTimer(900, () => {
  console.log("quiet:invalidated:frames=" + String(frames));
  cancel(ticker);
  unchanged();
});

function render(): JSX.Element {
  frames++;
  return (
    <box style={{ padding: 10, background: "#ffffff" }}>
      <text style={{ color: "#000000" }}>{shown}</text>
    </box>
  );
}

const cfg = new Config();
cfg.title = "quiet";
cfg.width = 200;
cfg.height = 60;
run(cfg, render, (w: Win) => { setTimer(950, () => closeWindow(w)); });
