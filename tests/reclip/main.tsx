// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// A messenger's conversation pane, driven: a fixed app header, a banner that
// comes and goes under it, and beside a sidebar a pane holding a fixed
// thread header, a keyed scroll of wrapped messages and a fixed composer.
// When the banner appears after the first frame the pane must give up its
// height and the scroll must be clipped again, short of the composer. Prints
// what is pressed so a driven run can be checked.

import { Config, run } from "../../runtime/app.js";

class State {
  banner: boolean = false;
}
const state = new State();

function toggle(): void {
  state.banner = !state.banner;
  console.log(state.banner ? "banner on" : "banner off");
}

function pane(): number {
  const rows: number[] = [];
  for (let i = 0; i < 20; i++) {
    rows.push(
      <box key={"row-" + String(i)} style={{ background: i % 2 === 0 ? "#d0d0d0" : "#f0f0f0", padding: 4 }}>
        <text>{"message " + String(i) + " with enough words in it to wrap over several lines in a narrow pane"}</text>
      </box>
    );
  }
  return (
    <box style={{ grow: 1 }}>
      <box style={{ height: 24, background: "#606060" }}><text>thread</text></box>
      <scroll key="list" style={{ grow: 1 }}>{rows}</scroll>
      <row style={{ height: 68, background: "#4060dc", align: "center", paddingX: 8 }}>
        <button key="send" onClick={() => { console.log("send"); }}
                style={{ width: 80, height: 32, background: "#ffffff", align: "center" }}>
          send
        </button>
      </row>
    </box>
  );
}

function sidebar(): number {
  const items: number[] = [];
  for (let i = 0; i < 12; i++) {
    items.push(<box key={"t-" + String(i)} style={{ height: 40 }}><text>{"thread " + String(i)}</text></box>);
  }
  return (
    <box style={{ width: 100, background: "#e0e0e0" }}>
      <box style={{ height: 40, background: "#a0a0a0" }}><text>threads</text></box>
      <scroll key="threads" style={{ grow: 1 }}>{items}</scroll>
    </box>
  );
}

function render(): number {
  // The banner is a sibling that is simply not there until it is.
  const parts: number[] = [];
  parts.push(
    <row style={{ height: 64, background: "#202020", align: "center", paddingX: 8 }}>
      <button key="toggle" onClick={toggle} style={{ width: 80, height: 32, background: "#808080", align: "center" }}>
        banner
      </button>
    </row>
  );
  if (state.banner) parts.push(<box style={{ height: 32, background: "#c04040" }}><text>saved</text></box>);
  parts.push(<row style={{ grow: 1 }}>{sidebar()}{pane()}</row>);
  return <box style={{ background: "#ffffff" }}>{parts}</box>;
}

const cfg = new Config();
cfg.title = "reclip";
cfg.width = 320;
cfg.height = 300;
run(cfg, render);
