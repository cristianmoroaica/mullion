// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Exercises every capability the alpha did not have: images, absolute
// positioning, opacity, timers and animation, text selection and the
// clipboard, and a second window.

import { Config, invalidate, openWindow, run } from "../../runtime/app.js";
import { animate, EASE_IN_OUT, setInterval } from "../../runtime/timers.js";
import { input } from "../../runtime/events.js";

const ICON = "/opt/t3code-bin/usr/share/icons/hicolor/128x128/apps/t3code.png";

let draft = "select me, copy me, paste me";
let overlay = 0;          // 0..1, driven by the animation
let overlayOpen = false;
let ticks = 0;
let inspectorOpen = false;

function toggleOverlay(): void {
  overlayOpen = !overlayOpen;
  animate(overlay, overlayOpen ? 1 : 0, 220, EASE_IN_OUT,
          (v: number) => { overlay = v; invalidate(); },
          () => { invalidate(); });
}

function Header(): JSX.Element {
  return (
    <row style={{ height: 56, paddingX: 16, gap: 12, align: "center", background: "#ffffff" }}>
      <image src={ICON} style={{ width: 28, height: 28, fit: "contain" }} />
      <text style={{ bold: true, fontSize: 17, grow: 1 }}>Mullion — capabilities</text>
      <text style={{ fontSize: 13, color: "#7a8090" }}>{"clock " + String(ticks) + "s"}</text>
    </row>
  );
}

function Swatch(label: string, fit: string): JSX.Element {
  return (
    <box style={{ gap: 6, width: 132 }}>
      <box style={{ height: 92, background: "#eceef4", radius: 8, clip: true }}>
        <image src={ICON} style={{ grow: 1, fit: fit as "contain" }} />
      </box>
      <text style={{ fontSize: 12, color: "#7a8090", align: "center" }}>{label}</text>
    </box>
  );
}

function App(): JSX.Element {
  const sel = input.caret !== input.anchor
    ? "selection " + String(Math.abs(input.caret - input.anchor)) + " chars"
    : "caret at " + String(input.caret);

  return (
    <box style={{ grow: 1, background: "#f6f6f8" }}>
      <Header />

      <scroll key="body" style={{ grow: 1, padding: 16, gap: 16 }}>
        <text style={{ bold: true, fontSize: 13, color: "#7a8090" }}>IMAGES — one decode, three fits</text>
        <row style={{ gap: 12 }}>
          {[Swatch("contain", "contain"), Swatch("cover", "cover"), Swatch("fill", "fill")]}
        </row>

        <text style={{ bold: true, fontSize: 13, color: "#7a8090" }}>SELECTION AND CLIPBOARD</text>
        <field key="draft" value={draft} placeholder="type here"
               onInput={(v: string) => { draft = v; invalidate(); }}
               style={{ height: 40, paddingX: 12, background: "#ffffff",
                        radius: 8, borderWidth: 1, borderColor: "#dfe2ea" }} />
        <text style={{ fontSize: 12, color: "#7a8090" }}>
          {sel + " — drag to select, ctrl+A/C/X/V, arrows and shift+arrows"}
        </text>

        <text style={{ bold: true, fontSize: 13, color: "#7a8090" }}>WINDOWS</text>
        <row style={{ gap: 10 }}>
          <button key="inspect" onClick={() => { openInspector(); }}
                  style={{ height: 38, paddingX: 16, radius: 8, background: "#3b56cc", color: "#ffffff" }}>
            Open second window
          </button>
          <button key="overlay" onClick={() => { toggleOverlay(); }}
                  style={{ height: 38, paddingX: 16, radius: 8, background: "#ffffff",
                           borderWidth: 1, borderColor: "#dfe2ea" }}>
            Animate overlay
          </button>
        </row>
      </scroll>

      {overlayBox()}
    </box>
  );
}

// Absolute positioning + opacity: pinned to all four edges of the window, so it
// spans whatever size the window happens to be, and faded by the animation.
function overlayBox(): JSX.Element {
  if (overlay <= 0.004) return <spacer grow={0} />;
  return (
    <box key="scrim"
         style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0,
                  zIndex: 10, opacity: overlay, background: "#10121aE0",
                  align: "center", justify: "center" }}>
      <box style={{ width: 320, padding: 24, gap: 12, background: "#ffffff", radius: 14 }}>
        <text style={{ bold: true, fontSize: 18 }}>Absolutely positioned</text>
        <text style={{ fontSize: 14, color: "#5a6070" }}>
          Pinned to all four edges, so it spans the window without being told its size. Faded by a clock-driven animation, not a frame counter.
        </text>
        <button key="dismiss" onClick={() => { toggleOverlay(); }}
                style={{ height: 38, paddingX: 16, radius: 8, background: "#3b56cc", color: "#ffffff" }}>
          Dismiss
        </button>
      </box>
    </box>
  );
}

function openInspector(): void {
  if (inspectorOpen) return;
  inspectorOpen = true;
  const cfg = new Config();
  cfg.title = "Inspector";
  cfg.width = 420;
  cfg.height = 320;
  openWindow(cfg, (): number => Inspector());
}

function Inspector(): JSX.Element {
  return (
    <box style={{ grow: 1, padding: 20, gap: 10, background: "#ffffff" }}>
      <text style={{ bold: true, fontSize: 16 }}>Second window</text>
      <text style={{ fontSize: 13, color: "#5a6070" }}>
        Its own tree, its own scroll state, its own render function — one process, one event loop.
      </text>
      <text style={{ fontSize: 13, color: "#5a6070" }}>{"draft: " + draft}</text>
      <spacer grow={1} />
      <text style={{ fontSize: 12, color: "#9aa0b0" }}>{"clock " + String(ticks) + "s"}</text>
    </box>
  );
}

const cfg = new Config();
cfg.title = "Mullion — capabilities";
cfg.width = 720;
cfg.height = 620;

setInterval(1000, () => { ticks++; invalidate(); });

run(cfg, (): number => App());
