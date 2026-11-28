// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// A plain-TypeScript app written straight against the runtime. The TSX front end
// compiles down to exactly this shape, so if this works the generated code works.

import { Config, input, privateKb, run, stats } from "../../runtime/app.js";
import {
  ALIGN_CENTER,
  DIR_ROW,
  Style,
  TAG_BOX,
  TAG_BUTTON,
  TAG_INPUT,
  TAG_SCROLL,
  TAG_TEXT,
  Tree,
  rgb
} from "../../runtime/dom.js";

const ACCENT = rgb(64, 96, 220);
const CARD = rgb(255, 255, 255);
const INK = rgb(24, 26, 32);
const MUTED = rgb(110, 116, 130);
const LINE = rgb(226, 228, 234);

class State {
  count: number = 0;
  filter: string = "";
  items: string[] = [];
}

const state = new State();
for (let i = 1; i <= 60; i++) state.items.push("Row " + String(i) + " — native, no browser");

function style(): Style { return new Style(); }

function box(t: Tree, s: Style, key: string): number {
  const id = t.create(TAG_BOX, s);
  t.node(id).key = key;
  return id;
}

function text(t: Tree, value: string, s: Style): number {
  const id = t.create(TAG_TEXT, s);
  t.node(id).text = value;
  return id;
}

function button(t: Tree, label: string, key: string, onPress: () => void): number {
  const s = style();
  s.padTop = 9; s.padBottom = 9; s.padLeft = 18; s.padRight = 18;
  s.radius = 8;
  s.align = ALIGN_CENTER;
  s.color = rgb(255, 255, 255);
  s.bold = true;
  const pressed = input.pressedKey === key;
  const hover = input.hoverKey === key;
  s.background = pressed ? rgb(44, 70, 180) : (hover ? rgb(80, 112, 236) : ACCENT);
  if (input.focusKey === key) { s.borderWidth = 2; s.borderColor = rgb(20, 40, 140); }
  const id = t.create(TAG_BUTTON, s);
  t.node(id).text = label;
  t.node(id).key = key;
  t.onClick(id, onPress);
  return id;
}

function field(t: Tree, value: string, placeholder: string, key: string,
               onChange: (v: string) => void): number {
  const s = style();
  s.padTop = 9; s.padBottom = 9; s.padLeft = 12; s.padRight = 12;
  s.radius = 8;
  s.height = 38;
  s.background = rgb(255, 255, 255);
  s.borderWidth = input.focusKey === key ? 2 : 1;
  s.borderColor = input.focusKey === key ? ACCENT : LINE;
  s.color = value.length === 0 ? MUTED : INK;
  const id = t.create(TAG_INPUT, s);
  t.node(id).text = value.length === 0 ? placeholder : value;
  t.node(id).key = key;
  t.onInput(id, onChange);
  return id;
}

function render(t: Tree): number {
  const rootStyle = style();
  rootStyle.padTop = 24; rootStyle.padBottom = 24; rootStyle.padLeft = 24; rootStyle.padRight = 24;
  rootStyle.gap = 18;
  const root = box(t, rootStyle, "root");

  // ---- header
  const headStyle = style();
  headStyle.direction = DIR_ROW;
  headStyle.gap = 12;
  headStyle.align = ALIGN_CENTER;
  const head = box(t, headStyle, "head");

  const titleStyle = style();
  titleStyle.fontSize = 24;
  titleStyle.bold = true;
  titleStyle.color = INK;
  titleStyle.grow = 1;
  t.append(head, text(t, "Mullion", titleStyle));

  const subStyle = style();
  subStyle.fontSize = 13;
  subStyle.color = MUTED;
  t.append(head, text(t, "private " + String(privateKb()) + " KiB · frame " +
                         String(stats.lastFrameMs) + " ms", subStyle));
  t.append(root, head);

  // ---- counter card
  const cardStyle = style();
  cardStyle.direction = DIR_ROW;
  cardStyle.gap = 14;
  cardStyle.align = ALIGN_CENTER;
  cardStyle.padTop = 16; cardStyle.padBottom = 16; cardStyle.padLeft = 16; cardStyle.padRight = 16;
  cardStyle.background = CARD;
  cardStyle.radius = 12;
  cardStyle.borderWidth = 1;
  cardStyle.borderColor = LINE;
  const card = box(t, cardStyle, "card");

  const countStyle = style();
  countStyle.fontSize = 30;
  countStyle.bold = true;
  countStyle.color = ACCENT;
  countStyle.width = 90;
  t.append(card, text(t, String(state.count), countStyle));

  t.append(card, button(t, "Increment", "inc", () => { state.count++; }));
  t.append(card, button(t, "Reset", "reset", () => { state.count = 0; }));

  const spacer = style();
  spacer.grow = 1;
  t.append(card, box(t, spacer, "sp"));
  t.append(root, card);

  // ---- filter
  t.append(root, field(t, state.filter, "Filter rows…", "filter", (v: string) => { state.filter = v; }));

  // ---- scrolling list
  const listStyle = style();
  listStyle.grow = 1;
  listStyle.background = CARD;
  listStyle.radius = 12;
  listStyle.borderWidth = 1;
  listStyle.borderColor = LINE;
  listStyle.padTop = 8; listStyle.padBottom = 8; listStyle.padLeft = 8; listStyle.padRight = 8;
  listStyle.clip = true;
  const list = t.create(TAG_SCROLL, listStyle);
  t.node(list).key = "list";

  let shown = 0;
  for (let i = 0; i < state.items.length; i++) {
    const item = state.items[i]!;
    if (state.filter.length > 0 && item.indexOf(state.filter) < 0) continue;
    const rowStyle = style();
    rowStyle.padTop = 10; rowStyle.padBottom = 10; rowStyle.padLeft = 10; rowStyle.padRight = 10;
    rowStyle.color = INK;
    rowStyle.fontSize = 14;
    rowStyle.radius = 6;
    if (shown % 2 === 1) rowStyle.background = rgb(248, 249, 252);
    t.append(list, text(t, item, rowStyle));
    shown++;
  }
  t.append(root, list);

  return root;
}

const cfg = new Config();
cfg.title = "Mullion — native TypeScript UI";
cfg.width = 880;
cfg.height = 640;
run(cfg, render);
