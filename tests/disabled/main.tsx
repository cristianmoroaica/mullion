// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Disabled buttons, driven. In a white 320x240 window, a column of 100x30
// buttons, 10 apart from (10,10): "on", enabled; "off", disabled; a
// clickable grey row "card" holding the disabled button "inner"; "save",
// which disables itself once clicked; and "last". Each button is blue, red
// while hovered and green while pressed, as an app would style them. Every
// handler prints its name and every frame prints the focus, the hover, the
// press and whether `hovering` sees "off".

import { Config, run } from "../../runtime/app.js";
import { rgb } from "../../runtime/dom.js";
import { hovering, input } from "../../runtime/events.js";

class State {
  saving: boolean = false;
}

const state = new State();

function colour(key: string): string {
  if (input.pressedKey === key) return "#20c020";
  if (hovering(key)) return "#c02020";
  return "#2060c0";
}

function render(): number {
  console.log("frame focus=" + input.focusKey + " hover=" + input.hoverKey + " press=" + input.pressedKey +
              " over=" + (hovering("off") ? "1" : "0"));
  return (
    <box style={{ background: "#ffffff", padding: 10, gap: 10, align: "start" }}>
      <button key="on" onClick={() => { console.log("on"); }}
              style={{ width: 100, height: 30, color: "#ffffff", background: colour("on") }}>On</button>
      <button key="off" disabled={true} onClick={() => { console.log("off"); }}
              style={{ width: 100, height: 30, color: "#ffffff", background: colour("off") }}>Off</button>
      <row key="card" onClick={() => { console.log("card"); }}
           style={{ width: 200, height: 30, background: "#e0e0e0" }}>
        <button key="inner" disabled={true} onClick={() => { console.log("inner"); }}
                style={{ width: 100, height: 30, color: "#ffffff", background: colour("inner") }}>Inner</button>
      </row>
      <button key="save" disabled={state.saving} onClick={() => { console.log("save"); state.saving = true; }}
              style={{ width: 100, height: 30, color: "#ffffff", background: colour("save") }}>Save</button>
      <button key="last" onClick={() => { console.log("last"); }}
              style={{ width: 100, height: 30, color: "#ffffff", background: colour("last") }}>Last</button>
    </box>
  );
}

const cfg = new Config();
cfg.title = "disabled";
cfg.width = 320;
cfg.height = 240;
cfg.background = rgb(255, 255, 255);
run(cfg, render);
