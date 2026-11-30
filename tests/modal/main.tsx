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
  /** The modal opened by "nest", and the one opened from inside it. */
  outer: boolean = false;
  inner: boolean = false;
  /** A second modal opened beside `outer`, in the same frame. */
  side: boolean = false;
  /** A popover opened by "pm", and the modal opened from inside it. */
  pop: boolean = false;
  popModal: boolean = false;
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

function Inner(): number {
  return (
    <modal key="inner" onDismiss={() => { console.log("inner-dismiss"); state.inner = false; }}
           style={{ width: 100, padding: 4, background: "#a02020" }}>
      <button key="i1" onClick={() => { console.log("i1"); state.inner = false; }}
              style={{ height: 24, color: "#ffffff" }}>I1</button>
    </modal>
  );
}

function Outer(): number {
  return (
    <modal key="outer" onDismiss={() => { console.log("outer-dismiss"); state.outer = false; }}
           style={{ width: 200, padding: 8, background: "#6030a0" }}>
      <button key="o1" onClick={() => console.log("o1")}
              style={{ height: 24, color: "#ffffff" }}>O1</button>
      <button key="o-in" onClick={() => { console.log("o-in"); state.inner = true; }}
              style={{ height: 24, color: "#ffffff" }}>Inner</button>
      {state.inner ? [Inner()] : []}
    </modal>
  );
}

function Side(): number {
  return (
    <modal key="side" onDismiss={() => { console.log("side-dismiss"); state.side = false; }}
           style={{ width: 100, padding: 4, background: "#20a020" }}>
      <button key="s1" onClick={() => { console.log("s1"); state.side = false; }}
              style={{ height: 24, color: "#ffffff" }}>S1</button>
    </modal>
  );
}

function PopModal(): number {
  return (
    <modal key="pmodal" onDismiss={() => { console.log("pmodal-dismiss"); state.popModal = false; }}
           style={{ width: 100, padding: 4, background: "#c0a020" }}>
      <button key="pm1" onClick={() => { console.log("pm1"); state.popModal = false; }}
              style={{ height: 24, color: "#ffffff" }}>P1</button>
    </modal>
  );
}

function Pop(): number {
  return (
    <popover key="pop" anchor="pm" onDismiss={() => { console.log("pop-dismiss"); state.pop = false; }}
             style={{ width: 80, background: "#40a060" }}>
      <button key="pm-open" onClick={() => { console.log("pm-open"); state.popModal = true; }}
              style={{ height: 24, color: "#ffffff" }}>Open</button>
      {state.popModal ? [PopModal()] : []}
    </popover>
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
      <spacer />
      <row style={{ height: 30 }}>
        <button key="nest" onClick={() => { console.log("nest"); state.outer = true; }}
                style={{ width: 60, background: "#a0a0a0" }}>Nest</button>
        <button key="two" onClick={() => { console.log("two"); state.outer = true; state.side = true; }}
                style={{ width: 60, background: "#a0a0a0" }}>Two</button>
        <button key="pm" onClick={() => { console.log("pm"); state.pop = true; }}
                style={{ width: 60, background: "#a0a0a0" }}>Pop</button>
      </row>
      {state.asking ? [Dialog()] : []}
      {state.outer ? [Outer()] : []}
      {state.side ? [Side()] : []}
      {state.pop ? [Pop()] : []}
    </box>
  );
}

const cfg = new Config();
cfg.title = "modal";
cfg.width = 320;
cfg.height = 240;
run(cfg, render);
