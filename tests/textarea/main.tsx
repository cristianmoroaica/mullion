// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// A field that shows several lines: it grows with its text up to `maxLines`,
// Shift+Return starts a line, and the caret moves by line.

import { Config, openWindow, runLoop } from "../../runtime/app.js";
import { setScale } from "../../runtime/fonts.js";
import { init, windowScale } from "../../runtime/native.js";

let draft = "";

function render(): number {
  return (
    <box style={{ padding: 10, background: "#ffffff" }}>
      <box style={{ row: true, gap: 10, align: "end" }}>
        <field key="draft" value={draft} placeholder="a placeholder much too long to fit on one line of this field"
               onInput={(v: string) => { draft = v; }}
               onSubmit={() => { console.log("submit " + draft.split("\n").join("|")); draft = ""; }}
               style={{ grow: 1, maxLines: 3, paddingX: 4, paddingY: 6, fontSize: 14,
                        background: "#00ff00", color: "#000000" }} />
        <button key="send" onClick={() => { console.log("send"); }}
                style={{ width: 60, height: 30, background: "#dddddd", color: "#000000" }}>
          send
        </button>
      </box>
    </box>
  );
}

init();
const cfg = new Config();
cfg.title = "textarea";
cfg.width = 260;
cfg.height = 200;
const w = openWindow(cfg, render);
setScale(windowScale(w.handle));
void runLoop();
