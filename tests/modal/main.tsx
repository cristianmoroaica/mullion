// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// A modal, driven: a confirm dialog over a window with a background button,
// holding two answers and a button that opens a menu inside the dialog.
// Every handler prints a line and every frame prints which control has the
// keyboard, so the tests can follow presses, Escape and focus.

import { Config, run } from "../../runtime/app.js";
import { hovering, input } from "../../runtime/events.js";

class State {
  asking: boolean = false;
  menu: boolean = false;
}

const state = new State();

function close(what: string): void {
  console.log(what);
  state.asking = false;
  state.menu = false;
}

function Menu(): number {
  return (
    <popover key="menu" anchor="more" onDismiss={() => { console.log("menu-dismiss"); state.menu = false; }}
             style={{ width: 80, background: "#40a060" }}>
      <button key="m-pick" onClick={() => { console.log("menu-pick"); state.menu = false; }}
              style={{ height: 24, paddingX: 8, color: "#ffffff" }}>Pick</button>
    </popover>
  );
}

function Dialog(): number {
  return (
    <modal key="confirm" onDismiss={() => close("dismiss")}
           style={{ width: 160, padding: 8, background: "#2050a0" }}>
      <button key="no" onClick={() => close("no")}
              style={{ height: 24, color: "#ffffff" }}>No</button>
      <button key="yes" onClick={() => close("yes")}
              style={{ height: 24, color: "#ffffff" }}>Yes</button>
      <button key="more" onClick={() => { console.log("menu"); state.menu = true; }}
              style={{ height: 24, color: "#ffffff" }}>More</button>
      {state.menu ? [Menu()] : []}
    </modal>
  );
}

function render(): number {
  console.log("frame focus=" + input.focusKey + " open=" + (state.asking ? "1" : "0") +
              " hover=" + (hovering("bg") ? "1" : "0"));
  return (
    <box style={{ background: "#ffffff" }}>
      <button key="bg" onClick={() => console.log("bg")}
              style={{ height: 40, background: "#d0d0d0" }}>Background</button>
      <button key="ask" onClick={() => { console.log("open"); state.asking = true; }}
              style={{ height: 40, background: "#a0a0a0" }}>Delete…</button>
      {state.asking ? [Dialog()] : []}
    </box>
  );
}

const cfg = new Config();
cfg.title = "modal";
cfg.width = 320;
cfg.height = 240;
run(cfg, render);
