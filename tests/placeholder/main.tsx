// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// An empty field's placeholder must read as a hint, not as typed text: the
// same dark text colour on two fields, one empty and one with a value, and
// tests/placeholder.sh checks that the placeholder's ink is clearly lighter.

import { Config, openWindow, runLoop } from "../../runtime/app.js";
import { setScale } from "../../runtime/fonts.js";
import { init, windowScale } from "../../runtime/native.js";

let empty = "";
let filled = "Typed text";

function render(): number {
  return (
    <box style={{ padding: 10, gap: 10, background: "#ffffff" }}>
      <field key="empty" value={empty} placeholder="Typed text"
             onInput={(v: string) => { empty = v; }}
             style={{ width: 240, height: 32, background: "#ffffff", color: "#000000" }} />
      <field key="filled" value={filled} placeholder="unused"
             onInput={(v: string) => { filled = v; }}
             style={{ width: 240, height: 32, background: "#ffffff", color: "#000000" }} />
    </box>
  );
}

init();
const cfg = new Config();
cfg.title = "placeholder";
cfg.width = 260;
cfg.height = 94;
const w = openWindow(cfg, render);
setScale(windowScale(w.handle));
void runLoop();
