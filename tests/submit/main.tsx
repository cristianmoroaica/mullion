// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Return on a focused field calls its onSubmit; a field without one ignores
// Return; clicking into a field with onSubmit never submits. A button's action
// can hand focus to a field, with the caret after what the field holds.

import { Config, focusControl, openWindow, runLoop } from "../../runtime/app.js";
import { setScale } from "../../runtime/fonts.js";
import { init, windowScale } from "../../runtime/native.js";

let draft = "";
let other = "";

function render(): number {
  return (
    <box style={{ padding: 10, gap: 10, background: "#ffffff" }}>
      <field key="draft" value={draft} placeholder="message"
             onInput={(v: string) => { draft = v; }}
             onSubmit={() => { console.log("submit " + draft); draft = ""; }}
             style={{ width: 200, height: 32, background: "#ffffff", color: "#000000" }} />
      <field key="plain" value={other} placeholder="no submit"
             onInput={(v: string) => { other = v; console.log("plain " + v); }}
             style={{ width: 200, height: 32, background: "#ffffff", color: "#000000" }} />
      <button key="reply" onClick={() => { draft = "re: "; focusControl("draft"); }}
              style={{ width: 200, height: 32, background: "#dddddd", color: "#000000" }}>
        reply
      </button>
    </box>
  );
}

init();
const cfg = new Config();
cfg.title = "submit";
cfg.width = 220;
cfg.height = 136;
const w = openWindow(cfg, render);
setScale(windowScale(w.handle));
void runLoop();
