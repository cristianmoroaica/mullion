// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Window focus: initial state from the window system, per-window state that
// follows the focus events, a change listener with an unsubscribe, and control
// focus that survives the window going to the back.

import { Config, Win, isFocused, onWindowFocusChanged, openWindow, runLoop, windowFocused } from "../../runtime/app.js";
import { setScale } from "../../runtime/fonts.js";
import { init, windowScale } from "../../runtime/native.js";

let main: Win | null = null;
let second: Win | null = null;
let draft = "";

function frame(w: Win | null): string {
  return w !== null && windowFocused(w) ? "#204080" : "#c0c0c0";
}

function renderSecond(): number {
  return (
    <box style={{ padding: 12, background: frame(second) }}>
      <text style={{ color: "#000000" }}>second</text>
    </box>
  );
}

function renderMain(): number {
  return (
    <box style={{ padding: 12, gap: 8, background: frame(main) }}>
      <field key="draft" value={draft} placeholder="type here"
             onInput={(v: string) => { draft = v; console.log("input " + v); }}
             style={{ width: 200, height: 32, background: "#ffffff", color: "#000000" }} />
    </box>
  );
}

onWindowFocusChanged((w: Win, focused: boolean) => {
  console.log("change " + w.title + " " + String(focused) + " any=" + String(isFocused()));
});
// A listener that leaves after its first call: the unsubscribe must work
// from inside the callback, and must not disturb the listener above.
let onceOff: () => void = () => {};
onceOff = onWindowFocusChanged((w: Win, focused: boolean) => {
  console.log("once " + w.title + " " + String(focused));
  onceOff();
});

init();
const cfg = new Config();
cfg.title = "main";
cfg.width = 240;
cfg.height = 120;
main = openWindow(cfg, renderMain);
setScale(windowScale(main.handle));
const cfg2 = new Config();
cfg2.title = "second";
cfg2.width = 200;
cfg2.height = 120;
second = openWindow(cfg2, renderSecond);
console.log("initial main=" + String(windowFocused(main)) +
            " second=" + String(windowFocused(second)) +
            " any=" + String(isFocused()));
void runLoop();
