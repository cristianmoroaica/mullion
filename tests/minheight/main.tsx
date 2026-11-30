// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Boxes held open by minHeight and minWidth, driven: each sits in a parent
// that must measure it at its minimum, not at its content, so what follows
// the parent starts after it. In a white 240x240 window, from the top:
//   y 0-59    a red row, minHeight 60, holding one short line, in a column
//   y 60-79   a blue strip
//   y 80-99   a row holding a column with a green box of minWidth 60, then
//             a yellow box 20 wide (x 60-79)
//   y 100-149 a row aligned to the start: a magenta box of minHeight 50 and
//             a cyan one 10 high, both 30 wide
//   y 150-169 a black strip

import { Config, run } from "../../runtime/app.js";
import { rgb } from "../../runtime/dom.js";

function render(): number {
  return (
    <box style={{ background: "#ffffff" }}>
      <box>
        <row style={{ minHeight: 60, background: "#ff0000" }}>
          <text style={{ color: "#ff0000" }}>one line</text>
        </row>
      </box>
      <box style={{ height: 20, background: "#0000ff" }} />
      <row>
        <box>
          <box style={{ minWidth: 60, height: 20, background: "#00ff00" }} />
        </box>
        <box style={{ width: 20, height: 20, background: "#ffff00" }} />
      </row>
      <row style={{ align: "start" }}>
        <box style={{ width: 30, minHeight: 50, background: "#ff00ff" }} />
        <box style={{ width: 30, height: 10, background: "#00ffff" }} />
      </row>
      <box style={{ height: 20, background: "#000000" }} />
    </box>
  );
}

const cfg = new Config();
cfg.title = "minheight";
cfg.width = 240;
cfg.height = 240;
cfg.background = rgb(255, 255, 255);
run(cfg, render);
