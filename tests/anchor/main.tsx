// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// A long list built only near its view, as a chat of a thousand messages is.
// scrollInfo says where the view stood when last laid out, keyedHeight what a
// row measured, and keepAnchor keeps the first row on screen in place when
// rows above it change height. Each row logs its number when clicked.
//
// ANCHOR_WINDOWED unset: 40 rows, all built. Set: 1000 rows, of which only
// those within a screen of the view are built, with a box standing in above
// and below for the rest.

import { Config, keyedHeight, openWindow, runLoop, scrollInfo, scrollToKey } from "../../runtime/app.js";
import { setScale } from "../../runtime/fonts.js";
import { init, windowScale } from "../../runtime/native.js";

const windowed = process.env["ANCHOR_WINDOWED"] !== undefined;
// ANCHOR_LOG: each render of the windowed list says how many rows it built.
const logRenders = process.env["ANCHOR_LOG"] !== undefined;
const count = windowed ? 1000 : 40;
let tall = false;
let built = 0;
let forced = -1;

function height(i: number): number { return tall && i < 5 ? 40 : 20; }

function Row(props: { index: number }): number {
  const i = props.index;
  return (
    <button key={"row-" + String(i)} onClick={() => { console.log("row " + String(i)); }}
            style={{ height: height(i), background: "#eeeeee", color: "#000000", fontSize: 12 }}>
      {"row " + String(i)}
    </button>
  );
}

function rows(): number[] {
  const out: number[] = [];
  if (!windowed) {
    for (let i = 0; i < count; i++) out.push(<Row index={i} />);
    built = count;
    return out;
  }
  // Heights as last measured, 20 until then.
  const h: number[] = [];
  for (let i = 0; i < count; i++) {
    const m = keyedHeight("row-" + String(i));
    h.push(m >= 0 ? m : 20);
  }
  const info = scrollInfo("list");
  const view = info.known ? info.viewport : 200;
  let first = 0;
  let last = -1;
  if (forced >= 0) {
    // Only the row a reveal goes to: the rows around it must come from the
    // frame that follows the reveal, built near the offset it moved to.
    first = forced;
    last = forced;
    forced = -1;
  } else {
    const top = info.offset - view;
    const bottom = info.offset + 2 * view;
    let y = 0;
    first = -1;
    for (let i = 0; i < count; i++) {
      if (first < 0 && y + h[i]! > top) first = i;
      if (y < bottom) last = i;
      y += h[i]!;
    }
  }
  let above = 0;
  for (let i = 0; i < first; i++) above += h[i]!;
  let below = 0;
  for (let i = last + 1; i < count; i++) below += h[i]!;
  if (above > 0) out.push(<box style={{ height: above }} />);
  for (let i = first; i <= last; i++) out.push(<Row index={i} />);
  if (below > 0) out.push(<box style={{ height: below }} />);
  built = last - first + 1;
  if (logRenders) console.log("render built " + String(built));
  return out;
}

function render(): number {
  return (
    <box style={{ background: "#ffffff" }}>
      <scroll key="list" style={{ grow: 1, keepAnchor: true }}>
        {rows()}
      </scroll>
      <row style={{ height: 60 }}>
        <button key="grow" onClick={() => { tall = true; }}
                style={{ width: 40, height: 60, background: "#dddddd", color: "#000000" }}>g</button>
        <button key="measure" onClick={() => {
                  console.log("h " + String(keyedHeight("row-3")) + " " + String(keyedHeight("nothing")));
                }}
                style={{ width: 40, height: 60, background: "#cccccc", color: "#000000" }}>m</button>
        <button key="info" onClick={() => {
                  const i = scrollInfo("list");
                  console.log("offset " + String(i.offset) + " viewport " + String(i.viewport) +
                              " content " + String(i.content) + " end " + String(i.atEnd));
                }}
                style={{ width: 40, height: 60, background: "#dddddd", color: "#000000" }}>i</button>
        <button key="reveal" onClick={() => { forced = 900; scrollToKey("list", "row-900"); }}
                style={{ width: 40, height: 60, background: "#cccccc", color: "#000000" }}>r</button>
        <button key="built" onClick={() => { console.log("built " + String(built)); }}
                style={{ width: 40, height: 60, background: "#dddddd", color: "#000000" }}>b</button>
      </row>
    </box>
  );
}

init();
const cfg = new Config();
cfg.title = "anchor";
cfg.width = 200;
cfg.height = 200;
const w = openWindow(cfg, render);
setScale(windowScale(w.handle));
void runLoop();
