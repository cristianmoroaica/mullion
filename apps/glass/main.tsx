// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// A see-through window: its ground and cards are translucent, so the desktop
// shows behind them, blurred (or as glass) by a compositor that does that.
// On Hyprland, decoration blur covers it as it is; hyprglass needs a rule.
import { Config, run } from "../../runtime/app.js";
import { rgba } from "../../runtime/dom.js";

class State {
  count: number = 0;
}
const state = new State();

function Card(props: { title: string; body: string }): JSX.Element {
  return (
    <box style={{ padding: 16, gap: 6, radius: 14, background: "#ffffff1f",
                  borderWidth: 1, borderColor: "#ffffff33" }}>
      <text style={{ color: "#ffffff", bold: true, fontSize: 15 }}>{props.title}</text>
      <text style={{ color: "#ffffffb3", fontSize: 13 }}>{props.body}</text>
    </box>
  );
}

function render(): number {
  return (
    <box style={{ padding: 22, gap: 14 }}>
      <text style={{ color: "#ffffff", bold: true, fontSize: 22 }}>Glass</text>
      <Card title="The window is see-through"
            body="Its ground is dark at 45 %, so the desktop shows behind it." />
      <Card title="Cards are lighter"
            body="White at 12 % over the ground, with a faint rim." />
      <row style={{ gap: 10, align: "center" }}>
        <button key="more" onClick={() => { state.count++; }}
                style={{ paddingX: 18, paddingY: 10, radius: 9, align: "center",
                         background: "#4060dcd9", color: "#ffffff", bold: true }}>
          Press
        </button>
        <text style={{ color: "#ffffffb3", fontSize: 13 }}>{"pressed " + String(state.count)}</text>
      </row>
    </box>
  );
}

const cfg = new Config();
cfg.title = "Glass — Mullion";
cfg.width = 460;
cfg.height = 360;
cfg.background = rgba(16, 18, 24, 115);
run(cfg, render);
