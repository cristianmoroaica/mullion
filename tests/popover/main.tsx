// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Popovers, driven: an overflow menu on each row of a scrolled list, and the
// same menu opened from each corner of the window. Every frame prints which
// control has the keyboard and which menu is open, so the tests can follow
// focus through open, pick and dismiss.

import { Config, run } from "../../runtime/app.js";
import { input } from "../../runtime/events.js";

class State {
  /** Key of the trigger whose menu is open, or empty. */
  open: string = "";
  above: boolean = false;
  /** A row whose "…" button has been taken away while its menu was open. */
  hidden: number = -1;
}

const state = new State();

function openMenu(key: string, above: boolean): void {
  state.open = key;
  state.above = above;
  console.log("open " + key);
}

function pick(what: string): void {
  console.log("pick " + what + " " + state.open);
  state.open = "";
}

/** Take away the button the menu is anchored to and leave the menu open: its
 *  anchor is gone, which the runtime has to notice on its own. */
function removeAnchored(): void {
  state.hidden = parseInt(state.open.substring(5), 10);
  console.log("remove " + state.open);
}

function dismissed(): void {
  console.log("dismiss " + state.open);
  state.open = "";
}

function Menu(): number {
  return (
    <popover key="menu" anchor={state.open} place={state.above ? "above" : "below"} edge="end"
             onDismiss={dismissed} style={{ width: 100, background: "#4060dc" }}>
      <button key="m-reply" onClick={() => pick("reply")}
              style={{ height: 24, paddingX: 8, color: "#ffffff" }}>Reply</button>
      <button key="m-remove" onClick={removeAnchored}
              style={{ height: 24, paddingX: 8, color: "#ffffff" }}>Remove</button>
      <button key="m-edit" onClick={() => pick("edit")}
              style={{ height: 24, paddingX: 8, color: "#ffffff" }}>Edit</button>
    </popover>
  );
}

function menuFor(key: string): number[] {
  return state.open === key ? [Menu()] : [];
}

function Trigger(props: { k: string; above: boolean }): number {
  return (
    <box>
      <button key={props.k} onClick={() => openMenu(props.k, props.above)}
              style={{ width: 60, height: 40, background: "#202020", color: "#ffffff", align: "center" }}>
        {props.k}
      </button>
      {menuFor(props.k)}
    </box>
  );
}

function Row(props: { id: number }): number {
  const i = props.id;
  const key = "more-" + String(i);
  return (
    <row key={"row-" + String(i)} onClick={() => console.log("row " + String(i))}
         style={{ height: 40, align: "center", background: i % 2 === 0 ? "#d0d0d0" : "#f0f0f0" }}>
      <text style={{ grow: 1, paddingLeft: 10 }}>{"Message " + String(i)}</text>
      {state.hidden === i
        ? []
        : [<button key={key} onClick={() => openMenu(key, false)}
                   style={{ width: 40, height: 40, background: "#808080", color: "#ffffff", align: "center" }}>
             …
           </button>]}
      {menuFor(key)}
    </row>
  );
}

function render(): number {
  console.log("frame focus=" + input.focusKey + " open=" + state.open);
  return (
    <box style={{ background: "#ffffff" }}>
      <row style={{ height: 40 }}>
        <Trigger k="tl" above={true} />
        <spacer />
        <Trigger k="tr" above={true} />
      </row>
      <scroll key="list" style={{ height: 160 }}>
        {[0, 1, 2, 3, 4, 5, 6, 7].map((i: number) => <Row id={i} />)}
      </scroll>
      <row style={{ height: 40 }}>
        <Trigger k="bl" above={false} />
        <spacer />
        <Trigger k="br" above={false} />
      </row>
    </box>
  );
}

const cfg = new Config();
cfg.title = "popover";
cfg.width = 320;
cfg.height = 240;
run(cfg, render);
