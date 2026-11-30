// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Text that does not wrap, painted. In a white 240x240 window, from the top:
//   y 0-79    two blue buttons labelled "RON v", each in a box 40 wide: at
//             x 0 one with wrap: false, at x 60 one that wraps
//   y 80-99   "WWWWWWWWWWWW" in a box 100 wide, wrap: false, ellipsis
//   y 100-119 the same, clipped
//   y 120-139 "Wi", ellipsis, in a box 100 wide; y 140-159 the same, clipped
//   y 160-179 Romanian text with ș, ț, ă and € in a box 70 wide, ellipsis
//   y 180-199 the cut that text should show, drawn as a plain string
//   y 200-219 "WWW" in a box 6 wide, ellipsis: not even "..." fits
//   y 220-239 the line at y 80 again as a rich text, a black span on it

import { Config, run } from "../../runtime/app.js";
import { TextSpan, rgb } from "../../runtime/dom.js";
import { ellipsisCut } from "../../runtime/layout.js";

const RO = "Plăți în €: șase, țară, ăsta";

function spans(): TextSpan[] {
  return [{ start: 2, end: 5, color: "#000000", background: "", underline: false, clickable: false }];
}

function render(): number {
  const cut = ellipsisCut(RO, 15, false, 70);
  const expected = cut >= 0 ? RO.substring(0, cut) + "…" : RO;
  return (
    <box style={{ background: "#ffffff" }}>
      <row style={{ height: 80, align: "start", gap: 20 }}>
        <box style={{ width: 40 }}>
          <button key="cur" style={{ wrap: false, background: "#2060c0", color: "#ffffff", paddingX: 6, paddingY: 4 }}
                  onClick={() => {}}>RON v</button>
        </box>
        <box style={{ width: 40 }}>
          <button key="wraps" style={{ background: "#2060c0", color: "#ffffff", paddingX: 6, paddingY: 4 }}
                  onClick={() => {}}>RON v</button>
        </box>
      </row>
      <box style={{ width: 100, height: 20 }}>
        <text style={{ wrap: false, overflow: "ellipsis", color: "#000000" }}>WWWWWWWWWWWW</text>
      </box>
      <box style={{ width: 100, height: 20 }}>
        <text style={{ wrap: false, color: "#000000" }}>WWWWWWWWWWWW</text>
      </box>
      <box style={{ width: 100, height: 20 }}>
        <text style={{ wrap: false, overflow: "ellipsis", color: "#000000" }}>Wi</text>
      </box>
      <box style={{ width: 100, height: 20 }}>
        <text style={{ wrap: false, color: "#000000" }}>Wi</text>
      </box>
      <box style={{ width: 70, height: 20 }}>
        <text style={{ wrap: false, overflow: "ellipsis", color: "#000000" }}>{RO}</text>
      </box>
      <box style={{ width: 200, height: 20 }}>
        <text style={{ wrap: false, color: "#000000" }}>{expected}</text>
      </box>
      <box style={{ width: 6, height: 20 }}>
        <text style={{ wrap: false, overflow: "ellipsis", color: "#000000" }}>WWW</text>
      </box>
      <box style={{ width: 100, height: 20 }}>
        <text spans={spans()} style={{ wrap: false, overflow: "ellipsis", color: "#000000" }}>WWWWWWWWWWWW</text>
      </box>
    </box>
  );
}

const cfg = new Config();
cfg.title = "ellipsis";
cfg.width = 240;
cfg.height = 240;
cfg.background = rgb(255, 255, 255);
run(cfg, render);
