// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// A scroll view with followEnd opens at its end and keeps the end in view as
// rows are added or the window changes size, until the user scrolls away;
// scrollToEnd brings it back whatever the user did.

import { Config, openWindow, runLoop, scrollToEnd } from "../../runtime/app.js";
import { setScale } from "../../runtime/fonts.js";
import { init, windowScale } from "../../runtime/native.js";

let count = 20;

function render(): number {
  const rows: number[] = [];
  for (let i = 0; i < count; i++) rows.push(i);
  return (
    <box style={{ background: "#ffffff" }}>
      <scroll key="log" style={{ grow: 1, followEnd: true, fontSize: 20 }}>
        {rows.map((i: number) =>
          <button key={"row-" + String(i)} onClick={() => { console.log("row " + String(i)); }}
                  style={{ height: 20, background: "#eeeeee", color: "#000000", fontSize: 12 }}>
            {"row " + String(i)}
          </button>)}
      </scroll>
      <row style={{ height: 60 }}>
        <button key="add" onClick={() => { count += 1; }}
                style={{ width: 100, height: 60, background: "#dddddd", color: "#000000" }}>
          add
        </button>
        <button key="end" onClick={() => { scrollToEnd("log"); }}
                style={{ width: 100, height: 60, background: "#cccccc", color: "#000000" }}>
          end
        </button>
      </row>
    </box>
  );
}

init();
const cfg = new Config();
cfg.title = "follow";
cfg.width = 200;
cfg.height = 200;
const w = openWindow(cfg, render);
setScale(windowScale(w.handle));
void runLoop();
