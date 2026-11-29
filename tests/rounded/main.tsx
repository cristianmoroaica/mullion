// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// A picture with a radius is drawn inside its rounded corners: the corner of
// its box shows what is behind it, its middle shows the picture. Two of them,
// a circle and a rounded rectangle, over a white window; tests/rounded.sh
// gives the picture (a solid red PNG) and checks the pixels.

import { Config, openWindow, runLoop } from "../../runtime/app.js";
import { setScale } from "../../runtime/fonts.js";
import { init, windowScale } from "../../runtime/native.js";

const src = process.env["MULLION_ROUNDED_PNG"] ?? "";

function render(): number {
  return (
    <row style={{ padding: 10, gap: 10, background: "#ffffff" }}>
      <image src={src} style={{ width: 80, height: 80, radius: 40, fit: "cover" }} />
      <image src={src} style={{ width: 120, height: 80, radius: 16, fit: "fill" }} />
      <image src={src} style={{ width: 80, height: 80, fit: "fill" }} />
    </row>
  );
}

init();
const cfg = new Config();
cfg.title = "rounded";
cfg.width = 320;
cfg.height = 100;
const w = openWindow(cfg, render);
setScale(windowScale(w.handle));
void runLoop();
