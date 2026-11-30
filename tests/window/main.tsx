// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The window's own settings, driven: a 320x240 window that may not be made
// smaller than 300x200 and names itself "mullion-window-test" to the desktop.
// MULLION_WINDOW_PLAIN opens it with neither. Every frame prints the size it
// was laid out at.

import { Config, renderHeight, renderWidth, run } from "../../runtime/app.js";
import { rgb } from "../../runtime/dom.js";

function render(): number {
  console.log("frame " + String(renderWidth()) + "x" + String(renderHeight()));
  return <box style={{ background: "#ffffff" }} />;
}

const cfg = new Config();
cfg.title = "window";
cfg.width = 320;
cfg.height = 240;
cfg.background = rgb(255, 255, 255);
if (process.env["MULLION_WINDOW_PLAIN"] === undefined) {
  cfg.minWidth = 300;
  cfg.minHeight = 200;
  cfg.appId = "mullion-window-test";
}
run(cfg, render);
