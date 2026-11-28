// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Colour emoji next to text at several sizes. The emoji face carries one
// 128-pixel bitmap strike, so this is where "scaled to the line, on the
// baseline" is either true or visibly not. The rows above and below the
// samples exist so a capture can prove they are untouched by what sits
// between them, and the button swaps the emoji for plain text so the same
// rows can be compared against a run that never drew one.

import { Config, run } from "../../runtime/app.js";
import { ascent, fit, lineHeight, useFallbacks, width } from "../../runtime/fonts.js";

const SIZES: number[] = [11, 14, 24, 48];
const EMOJI = "Before \u{1F44B} after";     // 17 bytes: 7 + 4 + 6
const PLAIN = "Before -- after";
const INK = "#202020";

class State {
  plain: boolean = false;
  reported: boolean = false;
}
const state = new State();

// One line per row with what layout was told, for the script to check the
// pixels against. Fits are byte counts: the whole run at its own width, one
// pixel less than that, a cut that lands inside the emoji (must fall back to
// the space before it), and a cut exactly after the emoji.
function report(): void {
  for (let i = 0; i < SIZES.length; i++) {
    const n = SIZES[i]!;
    const w = width(n, false, EMOJI);
    console.log("row:" + String(n) + ":" + String(lineHeight(n, false)) + ":" +
                String(ascent(n, false)) + ":" + String(w) + ":" +
                String(width(n, false, "Before ")));
    console.log("fit:" + String(n) + ":" + String(fit(n, false, EMOJI, w)) + ":" +
                String(fit(n, false, EMOJI, w - 1)) + ":" +
                String(fit(n, false, EMOJI, width(n, false, "Before ") + 3)) + ":" +
                String(fit(n, false, EMOJI, width(n, false, "Before \u{1F44B}"))));
  }
  console.log("plain:14:" + String(lineHeight(14, false)));
}

function render(): number {
  if (!state.reported) { state.reported = true; report(); }
  const label = state.plain ? PLAIN : EMOJI;
  return (
    <box style={{ padding: 10, gap: 6, background: "#ffffff" }}>
      <button key="toggle" onClick={() => { state.plain = !state.plain; }}
              style={{ width: 120, height: 30, radius: 6, align: "center",
                       background: "#4060dc", color: "#ffffff", bold: true }}>
        Toggle
      </button>
      <text style={{ fontSize: 14, color: INK }}>Row above the samples</text>
      <text style={{ fontSize: 11, color: INK }}>{label}</text>
      <text style={{ fontSize: 14, color: INK }}>{label}</text>
      <text style={{ fontSize: 24, color: INK }}>{label}</text>
      <text style={{ fontSize: 48, color: INK }}>{label}</text>
      <text style={{ fontSize: 14, color: INK }}>Row below the samples</text>
    </box>
  );
}

useFallbacks([
  "/usr/share/fonts/noto/NotoSansSymbols2-Regular.ttf",
  "/usr/share/fonts/noto/NotoColorEmoji.ttf"
]);

const cfg = new Config();
cfg.title = "Emoji — Mullion";
cfg.width = 520;
cfg.height = 280;
run(cfg, render);
