// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Layout and hit-testing invariants, compiled and run natively.
//
// Runs headless: font measurement needs SDL and TTF initialised but no window,
// so these assertions cost nothing and never touch a compositor.

import {
  ALIGN_CENTER, ALIGN_START, DIR_ROW, JUSTIFY_BETWEEN, POS_ABSOLUTE, Style,
  TAG_BOX, TAG_BUTTON, TAG_IMAGE, TAG_INPUT, TAG_SCROLL, TAG_TEXT, Tree, rgb
} from "../../runtime/dom.js";
import { Dispatch, Input, KEY_A, KEY_END, KEY_HOME, KEY_LEFT, KEY_RIGHT,
         MOD_CTRL, MOD_SHIFT, hasSelection, keyDown, selEnd, selStart,
         textInput as typeInto } from "../../runtime/events.js";
import { hitTest } from "../../runtime/events.js";
import { ellipsisCut, layout, minContentW, wrap, wrapStats } from "../../runtime/layout.js";
import { init, quit } from "../../runtime/native.js";
import { ellipsisWidth, lineHeight, width as textWidth } from "../../runtime/fonts.js";
import { keyRepeats, loopTimeout } from "../../runtime/app.js";
import { animate, cancel as cancelTimer, tick as tickTimers, clearAll as clearTimers } from "../../runtime/timers.js";
import { arcSegments, fillTriangles, strokeTriangles } from "../../runtime/graphics.js";

let passed = 0;
let failed = 0;

function eq(name: string, actual: number, expected: number): void {
  if (actual === expected) { passed++; return; }
  failed++;
  console.log("  FAIL " + name + ": expected " + String(expected) + ", got " + String(actual));
}

// cancel() on the handle animate() returned must stop the animation at any
// point, not only before its first frame.
function testAnimateCancel(): void {
  clearTimers();
  let steps = 0;
  let done = 0;
  const h = animate(0, 1, 60000, 0, (_v: number) => { steps++; }, () => { done++; });
  tickTimers();
  tickTimers();
  const before = steps;
  cancelTimer(h);
  tickTimers();
  tickTimers();
  ok("animate: ran before the cancel", before >= 1);
  ok("animate: cancel after the first frame stops it", steps === before && done === 0);
  clearTimers();
  // A cancel from inside its own onUpdate also sticks.
  let selfSteps = 0;
  let self = 0;
  self = animate(0, 1, 60000, 0, (_v: number) => { selfSteps++; cancelTimer(self); }, () => {});
  tickTimers();
  tickTimers();
  tickTimers();
  ok("animate: cancel from its own onUpdate stops it", selfSteps === 1);
  clearTimers();
  // A cancel from inside the final onUpdate (the one that lands on `to`)
  // keeps onDone from running, as the README promises.
  let landed = false;
  let lastDone = 0;
  let last = 0;
  last = animate(0, 1, 2, 0, (v: number) => {
    if (v === 1) { landed = true; cancelTimer(last); }
  }, () => { lastDone++; });
  for (let i = 0; i < 10000000 && !landed; i++) tickTimers();
  tickTimers();
  ok("animate: reached its final frame", landed);
  ok("animate: cancel in the final onUpdate skips onDone", lastDone === 0);
  clearTimers();
}

function ok(name: string, cond: boolean): void {
  if (cond) { passed++; return; }
  failed++;
  console.log("  FAIL " + name);
}

function styled(): Style { return new Style(); }

function makeBox(t: Tree, s: Style): number { return t.create(TAG_BOX, s); }

// ---- grow distributes the whole row, with no pixel lost to rounding
function testGrowExact(): void {
  const t = new Tree();
  const rootS = styled();
  rootS.direction = DIR_ROW;
  const root = makeBox(t, rootS);
  t.root = root;
  const widths: number[] = [];
  for (let i = 0; i < 3; i++) {
    const s = styled();
    s.grow = 1;
    const id = makeBox(t, s);
    t.append(root, id);
    widths.push(id);
  }
  layout(t, 1000, 100);
  let sum = 0;
  for (let i = 0; i < widths.length; i++) sum += t.node(widths[i]!).w;
  eq("three growers fill the row exactly", sum, 1000);
  eq("last grower absorbs the remainder", t.node(widths[2]!).w, 1000 - 333 - 333);
}

// ---- padding and gap come out of the content box, not the border box
function testPaddingAndGap(): void {
  const t = new Tree();
  const rootS = styled();
  rootS.padLeft = 10; rootS.padRight = 10; rootS.padTop = 5; rootS.padBottom = 5;
  rootS.gap = 8;
  const root = makeBox(t, rootS);
  t.root = root;
  const a = makeBox(t, styled());
  const b = makeBox(t, styled());
  const heightS = t.node(a).style;
  heightS.height = 20;
  t.node(b).style.height = 20;
  t.append(root, a);
  t.append(root, b);
  layout(t, 200, 200);
  eq("first child starts below top padding", t.node(a).y, 5);
  eq("first child starts after left padding", t.node(a).x, 10);
  eq("child width is inner width", t.node(a).w, 180);
  eq("gap separates siblings", t.node(b).y, 5 + 20 + 8);
}

// ---- cross-axis centring
function testAlignCenter(): void {
  const t = new Tree();
  const rootS = styled();
  rootS.direction = DIR_ROW;
  rootS.align = ALIGN_CENTER;
  const root = makeBox(t, rootS);
  t.root = root;
  const child = makeBox(t, styled());
  t.node(child).style.height = 40;
  t.node(child).style.width = 50;
  t.append(root, child);
  layout(t, 200, 100);
  eq("centred child is vertically centred", t.node(child).y, 30);
}

// ---- justify: space-between pushes the ends outward
function testJustifyBetween(): void {
  const t = new Tree();
  const rootS = styled();
  rootS.direction = DIR_ROW;
  rootS.justify = JUSTIFY_BETWEEN;
  const root = makeBox(t, rootS);
  t.root = root;
  const a = makeBox(t, styled());
  const b = makeBox(t, styled());
  t.node(a).style.width = 40;
  t.node(b).style.width = 40;
  t.append(root, a);
  t.append(root, b);
  layout(t, 200, 50);
  eq("first sits at the start", t.node(a).x, 0);
  eq("second is pushed to the end", t.node(b).x, 160);
}

// ---- wrapping never produces a line wider than the box
function testWrapFits(): void {
  const text = "The quick brown fox jumps over the lazy dog and keeps on running";
  const lines = wrap(text, 15, false, 180);
  ok("wrapping produced more than one line", lines.length > 1);
  let widest = 0;
  for (let i = 0; i < lines.length; i++) {
    const w = textWidth(15, false, lines[i]!);
    if (w > widest) widest = w;
  }
  ok("no wrapped line exceeds the width", widest <= 180);
  let joined = "";
  for (let i = 0; i < lines.length; i++) joined += (i === 0 ? "" : " ") + lines[i]!;
  ok("wrapping preserves the words", joined === text);
}

// ---- a link longer than the window does not make its row wider than the
// window: a chat message holding one stays inside the column and breaks it.
function testLongLinkShrinksItsRow(): void {
  const t = new Tree();
  const root = makeBox(t, styled());
  t.root = root;
  const rowS = styled();
  rowS.direction = DIR_ROW;
  const row = makeBox(t, rowS);
  t.append(root, row);
  const bubbleS = styled();
  bubbleS.grow = 1;
  const bubble = makeBox(t, bubbleS);
  t.append(row, bubble);
  const text = t.create(TAG_TEXT, styled());
  t.node(text).text = "https://www.example.com/a-very-long-product-page/p?tracking="
    + "AYCX9vLiNKgGzwtlu8KMpm7QB_1DZtZJ2y1dOTq7xY3mW9zQ4uVbN0pRs5TcEaHfG";
  t.append(bubble, text);
  const avatarS = styled();
  avatarS.width = 32;
  t.append(row, makeBox(t, avatarS));
  layout(t, 400, 400);
  ok("the row stays inside the window", t.node(row).w <= 400);
  ok("the link stays inside its bubble", t.node(text).w <= 400 - 32);
  ok("the link is broken over lines", t.node(text).lines.length > 1);
  // An ordinary long word still holds its width.
  ok("a word is still unbreakable", textWidth(15, false, "Supercalifragilistic") > 100);
}

// ---- a word wider than the line is broken rather than overflowing
function testWrapLongWord(): void {
  const lines = wrap("Supercalifragilisticexpialidocious", 15, false, 60);
  ok("long word was broken", lines.length > 1);
  let widest = 0;
  for (let i = 0; i < lines.length; i++) {
    const w = textWidth(15, false, lines[i]!);
    if (w > widest) widest = w;
  }
  ok("broken word still fits", widest <= 60);
}

// ---- hit testing returns the deepest node, and later siblings win
function testHitTest(): void {
  const t = new Tree();
  const root = makeBox(t, styled());
  t.root = root;
  const s = styled();
  s.height = 30;
  const a = makeBox(t, s);
  const b = makeBox(t, styled());
  t.node(b).style.height = 30;
  t.append(root, a);
  t.append(root, b);
  layout(t, 100, 100);
  eq("point in the first child hits it", hitTest(t, root, 10, 10, 0), a);
  eq("point in the second child hits it", hitTest(t, root, 10, 40, 0), b);
  eq("point outside the root misses", hitTest(t, root, 500, 500, 0), -1);
}

// ---- when children want more room than there is, the clipping ones give it up.
// Without shrink a scroll container is laid out at its content height, so its
// overflow is always zero and it can never scroll.
function testShrink(): void {
  const t = new Tree();
  const root = makeBox(t, styled());
  t.root = root;
  const a = makeBox(t, styled());
  const b = makeBox(t, styled());
  t.node(a).style.height = 400;
  t.node(a).style.clip = true;
  t.node(b).style.height = 400;
  t.node(b).style.clip = true;
  t.append(root, a);
  t.append(root, b);
  layout(t, 100, 200);
  eq("clipping children shrink to fit the container", t.node(a).h + t.node(b).h, 200);

  // A declared minimum is a floor that shrink must respect.
  const t2 = new Tree();
  const root2 = makeBox(t2, styled());
  t2.root = root2;
  const s1 = styled();
  s1.height = 400;
  s1.clip = true;
  s1.minHeight = 150;
  const c = makeBox(t2, s1);
  const d = makeBox(t2, styled());
  t2.node(d).style.height = 400;
  t2.node(d).style.clip = true;
  t2.append(root2, c);
  t2.append(root2, d);
  layout(t2, 100, 200);
  ok("shrink respects minHeight", t2.node(c).h >= 150);
}

// ---- an explicit size is honoured even under pressure. CSS would shrink a
// fixed-height flex item and make you write flex-shrink: 0; here the declared
// size wins, which is what an app author means by `height: 40`.
function testExplicitSizeIsFixed(): void {
  const t = new Tree();
  const root = makeBox(t, styled());
  t.root = root;
  const a = makeBox(t, styled());
  const b = makeBox(t, styled());
  t.node(a).style.height = 400;
  t.node(b).style.height = 400;
  t.append(root, a);
  t.append(root, b);
  layout(t, 100, 200);
  eq("first keeps its declared height", t.node(a).h, 400);
  eq("second keeps its declared height", t.node(b).h, 400);
}

// A long list must not flatten its siblings: only the clipping child gives up
// space. This is CSS's `min-height: auto`, and losing it squashes the toolbar.
function testShrinkSpares_NonClippingSiblings(): void {
  const t = new Tree();
  const root = makeBox(t, styled());
  t.root = root;

  const headerS = styled();
  headerS.height = 40;
  const header = makeBox(t, headerS);
  t.append(root, header);

  const toolbar = makeBox(t, styled());
  t.node(toolbar).style.height = 40;
  t.append(root, toolbar);

  const listS = styled();
  listS.grow = 1;
  const list = t.create(TAG_SCROLL, listS);
  t.append(root, list);
  for (let i = 0; i < 30; i++) {
    const cs = styled();
    cs.height = 40;
    t.append(list, makeBox(t, cs));
  }

  layout(t, 300, 300);
  eq("header keeps its height", t.node(header).h, 40);
  eq("toolbar keeps its height", t.node(toolbar).h, 40);
  eq("the clipping child absorbs the overflow", t.node(list).h, 220);
}

function testScrollOverflow(): void {
  const t = new Tree();
  const rootS = styled();
  const root = makeBox(t, rootS);
  t.root = root;
  const listS = styled();
  listS.grow = 1;
  const list = t.create(TAG_SCROLL, listS);
  t.append(root, list);
  for (let i = 0; i < 20; i++) {
    const cs = styled();
    cs.height = 40;
    const id = makeBox(t, cs);
    t.append(list, id);
  }
  layout(t, 200, 300);
  ok("a grown scroll container is bounded by its parent", t.node(list).h <= 300);
  ok("so it actually has overflow to scroll", t.node(list).contentH > t.node(list).h);
}

// ---- scroll offset is clamped to the overflow, never past it
function testScrollClamp(): void {
  const t = new Tree();
  const s = styled();
  s.height = 100;
  const root = t.create(TAG_SCROLL, s);
  t.root = root;
  for (let i = 0; i < 10; i++) {
    const cs = styled();
    cs.height = 30;
    const id = makeBox(t, cs);
    t.append(root, id);
  }
  t.node(root).scrollY = 10000;
  layout(t, 100, 100);
  eq("scroll clamps to the overflow", t.node(root).scrollY, 300 - 100);
  t.node(root).scrollY = -50;
  layout(t, 100, 100);
  eq("scroll never goes negative", t.node(root).scrollY, 0);
}

// ---- a text node reports the height of its wrapped lines
function testTextMeasure(): void {
  const t = new Tree();
  const s = styled();
  s.fontSize = 15;
  const id = t.create(TAG_TEXT, s);
  t.node(id).text = "one two three four five six seven eight nine ten";
  t.root = id;
  layout(t, 120, 400);
  const node = t.node(id);
  ok("measured height covers every line", node.contentH >= node.lines.length * 10);
  ok("measured width fits the box", node.contentW <= 120);
}

// ---- colours round-trip through the packed form
function testColor(): void {
  const c = rgb(64, 96, 220);
  eq("red channel", c.r, 64);
  eq("green channel", c.g, 96);
  eq("blue channel", c.b, 220);
  eq("opaque by default", c.a, 255);
}


// ---- an absolutely positioned child leaves the flow entirely
function testAbsoluteLeavesFlow(): void {
  const t = new Tree();
  const rootS = styled();
  const root = makeBox(t, rootS);
  t.root = root;

  const aS = styled(); aS.height = 40;
  const bS = styled(); bS.height = 40;
  // Pinned to the bottom-right, and sized by its own declared box.
  const fS = styled();
  fS.position = POS_ABSOLUTE;
  fS.right = 10; fS.bottom = 10; fS.width = 50; fS.height = 50;

  const a = makeBox(t, aS);
  const b = makeBox(t, bS);
  const float = makeBox(t, fS);
  t.node(root).children = [a, float, b];

  layout(t, 200, 300);
  // The floated child contributed nothing: b still sits directly under a.
  eq("absolute: first child y", t.node(a).y, 0);
  eq("absolute: sibling ignores it", t.node(b).y, 40);
  eq("absolute: pinned right", t.node(float).x, 200 - 10 - 50);
  eq("absolute: pinned bottom", t.node(float).y, 300 - 10 - 50);
}

// ---- pinning both edges of an axis sizes the box from the gap
function testAbsoluteBothEdgesSizes(): void {
  const t = new Tree();
  const rootS = styled();
  rootS.padLeft = 12; rootS.padTop = 8; rootS.padRight = 12; rootS.padBottom = 8;
  const root = makeBox(t, rootS);
  t.root = root;

  const sS = styled();
  sS.position = POS_ABSOLUTE;
  sS.left = 0; sS.top = 0; sS.right = 0; sS.bottom = 0;
  const scrim = makeBox(t, sS);
  t.node(root).children = [scrim];

  layout(t, 400, 200);
  // Against the *padding* box, so a full-bleed overlay respects the container's
  // own padding rather than spilling over it.
  eq("absolute: spans width", t.node(scrim).w, 400 - 24);
  eq("absolute: spans height", t.node(scrim).h, 200 - 16);
  eq("absolute: starts at padding", t.node(scrim).x, 12);
}

// ---- an image with no size given takes its own pixel size
function testImageIntrinsicSize(): void {
  const t = new Tree();
  const rootS = styled();
  // `stretch` is the default and would legitimately widen the image to the
  // container, which is what a browser does too -- so pin the cross axis to
  // isolate the intrinsic size.
  rootS.align = ALIGN_START;
  const root = makeBox(t, rootS);
  t.root = root;
  const iS = styled();
  const img = t.create(TAG_IMAGE, iS);
  t.node(img).imgW = 64;
  t.node(img).imgH = 48;
  t.node(root).children = [img];
  layout(t, 500, 500);
  eq("image: intrinsic width", t.node(img).w, 64);
  eq("image: intrinsic height", t.node(img).h, 48);
}

function field(t: Tree, value: string): number {
  const s = styled();
  const id = t.create(TAG_INPUT, s);
  t.node(id).key = "f";
  t.node(id).value = value;
  t.node(id).text = value;
  t.node(id).onInput = 0;
  return id;
}

// ---- typing replaces the selection rather than appending
function testSelectionReplace(): void {
  const t = new Tree();
  let current = "hello world";
  t.inputHandlers.push((v: string) => { current = v; });
  const id = field(t, current);
  t.root = id;

  const io = new Input();
  io.focusKey = "f";
  io.anchor = 0; io.caret = 5;              // "hello" selected
  ok("selection is live", hasSelection(io));
  eq("selection start", selStart(io), 0);
  eq("selection end", selEnd(io), 5);

  typeInto(t, io, new Dispatch(), "goodbye");
  ok("typing replaced the selection", current === "goodbye world");
  eq("caret follows the insertion", io.caret, 7);
  ok("selection collapsed", !hasSelection(io));
}

// ---- caret movement, extension, and select-all
function testCaretMovement(): void {
  const t = new Tree();
  let current = "abcdef";
  t.inputHandlers.push((v: string) => { current = v; });
  const id = field(t, current);
  t.root = id;

  const io = new Input();
  io.focusKey = "f";
  io.caret = 0; io.anchor = 0;
  const out = new Dispatch();

  keyDown(t, io, out, KEY_RIGHT, 0);
  keyDown(t, io, out, KEY_RIGHT, 0);
  eq("right moves the caret", io.caret, 2);
  ok("moving without shift collapses", !hasSelection(io));

  keyDown(t, io, out, KEY_RIGHT, MOD_SHIFT);
  eq("shift+right extends", io.caret, 3);
  eq("anchor stays put", io.anchor, 2);

  keyDown(t, io, out, KEY_LEFT, 0);
  eq("left collapses to the selection start", io.caret, 2);

  keyDown(t, io, out, KEY_END, 0);
  eq("end goes to the end", io.caret, 6);
  keyDown(t, io, out, KEY_HOME, 0);
  eq("home goes to the start", io.caret, 0);

  keyDown(t, io, out, KEY_A, MOD_CTRL);
  eq("ctrl+A selects to the end", io.caret, 6);
  eq("ctrl+A anchors at the start", io.anchor, 0);
  ok("current text untouched by navigation", current === "abcdef");
}

// ---- the caret cannot outlive the text the app owns
function testCaretClampedToValue(): void {
  const t = new Tree();
  let current = "abcdef";
  t.inputHandlers.push((v: string) => { current = v; });
  const id = field(t, "ab");            // app shortened the value under us
  t.root = id;
  const io = new Input();
  io.focusKey = "f";
  io.caret = 99; io.anchor = 99;
  typeInto(t, io, new Dispatch(), "X");
  ok("insertion clamped into range", current === "abX");
  eq("caret clamped", io.caret, 3);
}

// ---- a row child gets its text wrapped at the width it actually receives.
// Children are measured before `grow` is resolved, so a pane in a sidebar
// layout would otherwise wrap its text at the whole window width and then be
// cut off at its own edge.
function testRowChildWrapsAtFinalWidth(): void {
  const t = new Tree();
  const root = makeBox(t, styled());
  t.root = root;
  t.node(root).style.direction = DIR_ROW;

  const sidebar = makeBox(t, styled());
  t.node(sidebar).style.width = 200;

  const pane = makeBox(t, styled());
  t.node(pane).style.grow = 1;

  const long = t.create(TAG_TEXT, styled());
  // Long enough that it must wrap at 600 and would wrap differently at 800.
  t.node(long).text =
    "The quick brown fox jumps over the lazy dog and keeps on running well past the edge "
    + "and then keeps going for long enough that no single line could ever hold it all "
    + "no matter how wide the window happens to be on this particular afternoon.";
  t.append(pane, long);

  t.append(root, sidebar);
  t.append(root, pane);
  layout(t, 800, 600);

  const n = t.node(long);
  ok("the pane took the remaining width", t.node(pane).w === 600);
  let widest = 0;
  for (let i = 0; i < n.lines.length; i++) {
    const w = textWidth(n.style.fontSize, n.style.bold, n.lines[i]!);
    if (w > widest) widest = w;
  }
  ok("no line is wider than the pane it sits in, got " + String(widest), widest <= 600);
}

// ---- a box given a width and told to grow is measured at the width it got.
// `width: 0, grow: 1` is the flex-basis-0 idiom: take what is left, whatever the
// content wants. The box used to be measured only at its declared 0, so the
// text in it was wrapped one word per line for its height and drawn at the
// real width: the row was the wrong height, and in a scroll view the content
// height was wrong, cutting off the last rows.
function testGrownSizedBoxMeasuresAtItsWidth(): void {
  const t = new Tree();
  const root = makeBox(t, styled());
  t.root = root;

  const row = makeBox(t, styled());
  t.node(row).style.direction = DIR_ROW;
  t.append(root, row);
  const side = makeBox(t, styled());
  t.node(side).style.width = 100;
  t.append(row, side);
  const pane = makeBox(t, styled());
  t.node(pane).style.width = 0;
  t.node(pane).style.grow = 1;
  t.append(row, pane);
  const text = t.create(TAG_TEXT, styled());
  t.node(text).text = "A message long enough to wrap over a few lines at the width the pane "
    + "really gets, and over very many more if it were wrapped one word to a line.";
  t.append(pane, text);
  const below = makeBox(t, styled());
  t.node(below).style.height = 10;
  t.append(root, below);

  layout(t, 500, 1000);
  const n = t.node(text);
  ok("the pane grew to what is left", t.node(pane).w === 400);
  ok("the text wrapped at the pane's width, got " + String(n.wrapW), n.wrapW === 400);
  ok("the text took a few lines, got " + String(n.lines.length),
     n.lines.length > 1 && n.lines.length < 6);
  eq("the row is as tall as its text", t.node(row).h, n.lines.length * lineHeight(15, false));
  eq("what comes below starts under the text", t.node(below).y, t.node(row).h);

  // In a scroll view the content height is the drawn height, so the end of
  // the content can be scrolled to.
  const s = new Tree();
  const sroot = makeBox(s, styled());
  s.root = sroot;
  s.node(sroot).style.direction = DIR_ROW;
  const sside = makeBox(s, styled());
  s.node(sside).style.width = 100;
  s.append(sroot, sside);
  const spane = makeBox(s, styled());
  s.node(spane).style.width = 0;
  s.node(spane).style.grow = 1;
  s.append(sroot, spane);
  const scrollS = styled();
  scrollS.grow = 1;
  const view = s.create(TAG_SCROLL, scrollS);
  s.append(spane, view);
  let last = -1;
  for (let i = 0; i < 20; i++) {
    const line = s.create(TAG_TEXT, styled());
    s.node(line).text = t.node(text).text;
    s.append(view, line);
    last = line;
  }
  layout(s, 500, 300);
  const v = s.node(view);
  const l = s.node(last);
  eq("the scroll content ends where its last row does", v.contentH, l.y + l.h - v.y);
}

init();

// ---- how long the loop may sleep: the idle floor, armed timers, a held key,
// a pending redraw and an animation each bound it. Workers wake the loop
// themselves, so an outstanding request no longer shortens the sleep.
function testLoopTimeout(): void {
  eq("idle sleeps the 250 ms floor", loopTimeout(-1, false, false, -1), 250);
  eq("an armed timer bounds the sleep", loopTimeout(40, false, false, -1), 40);
  eq("a held key polls at the repeat interval", loopTimeout(-1, true, false, -1), 16);
  eq("a pending redraw does not sleep", loopTimeout(-1, false, true, -1), 0);
  eq("an animation frame bounds the sleep", loopTimeout(-1, false, false, 30), 30);
  // SDL repeats a held letter, not a held modifier: holding Shift, Ctrl, Alt
  // or Super must leave the loop at its idle floor.
  eq("a held letter repeats", keyRepeats(KEY_A) ? 1 : 0, 1);
  const modifiers = [0x400000e0, 0x400000e1, 0x400000e2, 0x400000e3,
                     0x400000e4, 0x400000e5, 0x400000e6, 0x400000e7];
  for (let i = 0; i < modifiers.length; i++) {
    eq("held modifier " + String(modifiers[i]!) + " sleeps the idle floor",
       loopTimeout(-1, keyRepeats(modifiers[i]!), false, -1), 250);
  }
}

testGrowExact();

// ---- wrapped lines are carried across frames, but only when they still apply.
// Layout consults the previous frame's tree to avoid re-wrapping text that has
// not changed. If that reuse were ever taken when the text, the font or the
// width had moved, the window would paint last frame's words at this frame's
// size, so each of those is checked here.
function testWrapReuseAcrossFrames(): void {
  const body =
    "The quick brown fox jumps over the lazy dog and keeps on running well past "
    + "the edge of the page and onwards into the margin beyond it.";

  function build(text: string, size: number): Tree {
    const t = new Tree();
    const root = makeBox(t, styled());
    t.root = root;
    const n = t.create(TAG_TEXT, styled());
    t.node(n).text = text;
    t.node(n).style.fontSize = size;
    t.append(root, n);
    return t;
  }

  const first = build(body, 14);
  layout(first, 400, 600);
  const wrapped = first.node(1).lines.length;
  ok("the text wrapped to more than one line", wrapped > 1);

  // Same everything: the lines may be reused, and must be identical.
  const same = build(body, 14);
  layout(same, 400, 600, first);
  eq("an unchanged node keeps its line count", same.node(1).lines.length, wrapped);
  ok("an unchanged node keeps its first line",
     same.node(1).lines[0] === first.node(1).lines[0]);

  // Narrower window: the reuse must not be taken.
  const narrow = build(body, 14);
  layout(narrow, 200, 600, first);
  ok("a narrower window re-wraps, got " + String(narrow.node(1).lines.length),
     narrow.node(1).lines.length > wrapped);

  // Different text at the same width: the reuse must not be taken.
  const other = build("Short.", 14);
  layout(other, 400, 600, first);
  eq("changed text is re-wrapped", other.node(1).lines.length, 1);
  ok("changed text shows its own words", other.node(1).lines[0] === "Short.");

  // Same text, larger font: the reuse must not be taken.
  const bigger = build(body, 28);
  layout(bigger, 400, 600, first);
  ok("a larger font re-wraps, got " + String(bigger.node(1).lines.length),
     bigger.node(1).lines.length > wrapped);
}


// ---- a thread of bubbles in nested rows is wrapped once, not every frame.
// Each bubble's text is measured at several widths in a frame (the row's whole
// width, then the width it got, at every level of nesting). A cache that held
// two widths per node re-wrapped nearly every bubble on every frame of a long
// chat; the second identical frame must wrap nothing.
function testNestedRowsWrapOnce(): void {
  function build(): Tree {
    const t = new Tree();
    const root = makeBox(t, styled());
    t.root = root;
    for (let i = 0; i < 40; i++) {
      const row = makeBox(t, styled());
      t.node(row).style.direction = DIR_ROW;
      t.append(root, row);
      const avatar = makeBox(t, styled());
      t.node(avatar).style.width = 32;
      t.append(row, avatar);
      const column = makeBox(t, styled());
      t.node(column).style.grow = 1;
      t.append(row, column);
      const header = makeBox(t, styled());
      t.node(header).style.direction = DIR_ROW;
      t.append(column, header);
      const name = t.create(TAG_TEXT, styled());
      t.node(name).text = "Sender " + String(i % 3);
      t.append(header, name);
      const body = t.create(TAG_TEXT, styled());
      t.node(body).text = "message " + String(i) + " says something long enough to wrap over "
        + "more than one line of the column it sits in, as chat messages do";
      t.append(column, body);
    }
    return t;
  }
  const first = build();
  layout(first, 300, 4000);
  const before = wrapStats(0);
  const second = build();
  layout(second, 300, 4000, first);
  eq("an unchanged frame wraps no text again", wrapStats(0) - before, 0);
  const lastFirst = first.node(first.node(first.root).children[39]!).y;
  const lastSecond = second.node(second.node(second.root).children[39]!).y;
  eq("and lays the bubbles out the same", lastSecond, lastFirst);
  ok("the bodies did wrap", second.node(6).lines.length > 1);
}

// ---- a strip of a set height under a long list keeps its height: the list,
// which has none, gives way first. Shrunk in proportion to their sizes, the
// strip lost nearly all of its 112 to a list five thousand tall.
function testSizedScrollKeepsHeightUnderLongList(): void {
  const t = new Tree();
  const root = makeBox(t, styled());
  t.root = root;
  const list = t.create(TAG_SCROLL, styled());
  t.node(list).style.grow = 1;
  const tall = makeBox(t, styled());
  t.node(tall).style.height = 5000;
  t.append(list, tall);
  const strip = t.create(TAG_SCROLL, styled());
  t.node(strip).style.height = 112;
  const tile = makeBox(t, styled());
  t.node(tile).style.height = 92;
  t.append(strip, tile);
  const composer = makeBox(t, styled());
  t.node(composer).style.height = 56;
  t.append(root, list);
  t.append(root, strip);
  t.append(root, composer);
  layout(t, 400, 600);
  eq("the strip keeps its set height", t.node(strip).h, 112);
  eq("the list takes what is left", t.node(list).h, 600 - 112 - 56);
}

// ---- a pane that contains a scroll can shrink, so its footer stays put.
// The pane itself does not clip, but the list inside it does, and that is what
// has to give way when the content is taller than the window. Charging the pane
// its whole content height instead pushes the composer off the bottom -- the
// bug CSS makes people fix by hand with `min-height: 0`.
function testScrollAbsorbsSoSiblingsSurvive(): void {
  const t = new Tree();
  const root = makeBox(t, styled());
  t.root = root;

  const pane = makeBox(t, styled());
  t.node(pane).style.grow = 1;

  const header = makeBox(t, styled());
  t.node(header).style.height = 40;

  const list = t.create(TAG_SCROLL, styled());
  t.node(list).style.grow = 1;
  // Far taller than the window: this is what must absorb the overflow.
  const tall = makeBox(t, styled());
  t.node(tall).style.height = 5000;
  t.append(list, tall);

  const composer = makeBox(t, styled());
  t.node(composer).style.height = 56;

  t.append(pane, header);
  t.append(pane, list);
  t.append(pane, composer);

  const status = makeBox(t, styled());
  t.node(status).style.height = 20;
  t.append(root, pane);
  t.append(root, status);

  layout(t, 400, 300);

  eq("the header keeps its height", t.node(header).h, 40);
  eq("the composer keeps its height", t.node(composer).h, 56);
  eq("the status bar keeps its height", t.node(status).h, 20);
  ok("the composer sits inside the window, bottom "
     + String(t.node(composer).y + t.node(composer).h),
     t.node(composer).y + t.node(composer).h <= 280);
  ok("the status bar sits inside the window, bottom "
     + String(t.node(status).y + t.node(status).h),
     t.node(status).y + t.node(status).h <= 300);
  ok("the list absorbed the overflow, height " + String(t.node(list).h),
     t.node(list).h > 0 && t.node(list).h <= 300 - 40 - 56);
}

// ---- canvas geometry: arcs, fills and strokes as triangles with a fringe

/** How much the triangles cover: each one's area times its mean coverage,
 *  which is what coverage interpolated across it adds up to. With the
 *  fringe straddling the outline this is the shape's own area, give or take
 *  what rounding its corners costs. */
function coveredArea(tris: number[]): number {
  let area = 0;
  for (let i = 0; i + 8 < tris.length; i += 9) {
    const ax = tris[i]!, ay = tris[i + 1]!;
    const bx = tris[i + 3]!, by = tris[i + 4]!;
    const cx = tris[i + 6]!, cy = tris[i + 7]!;
    const mean = (tris[i + 2]! + tris[i + 5]! + tris[i + 8]!) / 3;
    area += Math.abs((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)) / 2 * mean;
  }
  return area;
}

/** How many fully covered triangles have their middle outside `poly`. */
function solidOutside(tris: number[], poly: number[]): number {
  let outside = 0;
  for (let i = 0; i + 8 < tris.length; i += 9) {
    if (tris[i + 2]! !== 1 || tris[i + 5]! !== 1 || tris[i + 8]! !== 1) continue;
    const cx = (tris[i]! + tris[i + 3]! + tris[i + 6]!) / 3;
    const cy = (tris[i + 1]! + tris[i + 4]! + tris[i + 7]!) / 3;
    if (!insidePolygon(cx, cy, poly)) outside++;
  }
  return outside;
}

/** The farthest any vertex of coverage 0, where the fringe fades out, lies
 *  from the outline `poly`; -1 if there is none. */
function fringeReach(tris: number[], poly: number[]): number {
  let worst = -1;
  for (let i = 0; i + 2 < tris.length; i += 3) {
    if (tris[i + 2]! !== 0) continue;
    const d = outlineDistance(tris[i]!, tris[i + 1]!, poly);
    if (d > worst) worst = d;
  }
  return worst;
}

function segmentDistance(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  if (t < 0) t = 0;
  if (t > 1) t = 1;
  const qx = ax + t * dx - px, qy = ay + t * dy - py;
  return Math.sqrt(qx * qx + qy * qy);
}

/** How far the point is from the closed outline `poly` (x,y pairs). */
function outlineDistance(px: number, py: number, poly: number[]): number {
  let best = 1e9;
  const n = poly.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const d = segmentDistance(px, py, poly[2 * i]!, poly[2 * i + 1]!, poly[2 * j]!, poly[2 * j + 1]!);
    if (d < best) best = d;
  }
  return best;
}

function insidePolygon(px: number, py: number, poly: number[]): boolean {
  let inside = false;
  const n = poly.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[2 * i]!, yi = poly[2 * i + 1]!, xj = poly[2 * j]!, yj = poly[2 * j + 1]!;
    if ((yi > py) !== (yj > py) && px < (xj - xi) * (py - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function testArcSegments(): void {
  ok("a small full circle has at least 8 segments, got " + String(arcSegments(10, 2 * Math.PI)),
     arcSegments(10, 2 * Math.PI) >= 8);
  ok("a large circle has more segments than a small one",
     arcSegments(200, 2 * Math.PI) > arcSegments(10, 2 * Math.PI));
  ok("a tiny sweep still has 2 segments", arcSegments(50, 0.001) >= 2);
  // Every chord stays within a quarter pixel of the arc.
  const radii = [3, 10, 40, 80, 200, 600];
  let worst = 0;
  for (let i = 0; i < radii.length; i++) {
    const r = radii[i]!;
    const n = arcSegments(r, 2 * Math.PI);
    const dev = r * (1 - Math.cos(Math.PI / n));
    if (dev > worst) worst = dev;
  }
  ok("each chord deviates under 0.25 px, worst " + String(worst), worst < 0.25);
}

function testFillSquare(): void {
  const sq = [0, 0, 10, 0, 10, 10, 0, 10];
  const tris = fillTriangles(sq);
  ok("fill emits whole triangles of x,y,coverage", tris.length > 0 && tris.length % 9 === 0);
  const area = coveredArea(tris);
  ok("a 10 px square covers 100, got " + String(area), Math.abs(area - 100) <= 0.3);
  eq("no fully covered part of the square lies outside it", solidOutside(tris, sq), 0);
  const reach = fringeReach(tris, sq);
  ok("the square's fringe fades out within 0.5 px of its outline, worst " + String(reach),
     reach > 0 && reach <= 0.5 + 1e-6);
  // The same square wound the other way is the same shape.
  const back = coveredArea(fillTriangles([0, 0, 0, 10, 10, 10, 10, 0]));
  ok("winding does not change the area, got " + String(back), Math.abs(back - area) <= 1e-6);
  // A sliver too thin to keep a body inside its fringe is still drawn.
  const sliver = [0, 0, 10, 0, 10, 0.6, 0, 0.6];
  const thin = fillTriangles(sliver);
  ok("a 0.6 px sliver is drawn, covering at least its area, got " + String(coveredArea(thin)),
     coveredArea(thin) >= 6);
  ok("the sliver's fringe stays within 0.5 px, worst " + String(fringeReach(thin, sliver)),
     fringeReach(thin, sliver) <= 0.5 + 1e-6);
}

function testFillConcave(): void {
  const ell = [0, 0, 20, 0, 20, 10, 10, 10, 10, 20, 0, 20];
  const tris = fillTriangles(ell);
  eq("no fully covered part of an L lies outside it", solidOutside(tris, ell), 0);
  ok("the L covers 300, got " + String(coveredArea(tris)), Math.abs(coveredArea(tris) - 300) <= 0.5);
  const reach = fringeReach(tris, ell);
  ok("the L's fringe hugs its outline, worst " + String(reach), reach > 0 && reach <= 0.5 + 1e-6);
}

function testStroke(): void {
  const butt = coveredArea(strokeTriangles([0, 0, 10, 0], false, 2, "butt"));
  ok("a butt stroke 10 long and 2 wide covers 20, got " + String(butt), Math.abs(butt - 20) <= 0.3);
  const round = coveredArea(strokeTriangles([0, 0, 10, 0], false, 2, "round"));
  ok("round caps add a circle, got " + String(round), Math.abs(round - (20 + Math.PI)) <= 0.4);
  // A bent line: the corner is covered once, not twice, so a translucent
  // stroke shows no darker joint. The L of two 10 px arms, 2 px wide, covers
  // two 10x2 bands less their shared corner square, plus the round join's
  // quarter circle outside it.
  const bent = coveredArea(strokeTriangles([0, 0, 10, 0, 10, 10], false, 2, "butt"));
  const want = 10 * 2 + 10 * 2 - 1 + Math.PI / 4;
  ok("a bent stroke covers its corner once, got " + String(bent) + " want " + String(want),
     Math.abs(bent - want) <= 0.4);
  // A closed square outline: a 2 px band around a 10 px square.
  const ring = coveredArea(strokeTriangles([0, 0, 10, 0, 10, 10, 0, 10], true, 2, "butt"));
  const ringWant = 12 * 12 - 8 * 8 - 4 + Math.PI;
  ok("a closed stroke covers its band once, got " + String(ring) + " want " + String(ringWant),
     Math.abs(ring - ringWant) <= 0.4);
  // A hairline is fainter, not wider.
  const hair = coveredArea(strokeTriangles([0, 0, 10, 0], false, 0.5, "butt"));
  ok("a 0.5 px line 10 long covers 5, got " + String(hair), Math.abs(hair - 5) <= 0.3);
}

// ---- wrap: false keeps a text on one line. It is measured at its whole line
// and may shrink to nothing: a currency select's label at the window's
// narrowest stayed "RO / N" on two lines, and a table header broke mid-word.
const LONG_LABEL = "Revenue by category this month";

function testNoWrapIsOneLine(): void {
  const t = new Tree();
  const root = makeBox(t, styled());
  t.root = root;
  const boxS = styled();
  boxS.width = 60;
  const box = makeBox(t, boxS);
  t.append(root, box);
  const s = styled();
  s.wrap = false;
  const text = t.create(TAG_TEXT, s);
  t.node(text).text = LONG_LABEL;
  t.append(box, text);
  layout(t, 400, 400);
  const n = t.node(text);
  eq("a text that does not wrap has one line", n.lines.length, 1);
  eq("its preferred width is the whole line", n.contentW, textWidth(15, false, LONG_LABEL));
  eq("it is one line high", n.h, lineHeight(15, false));
  eq("it is placed at its box's width", n.w, 60);
  eq("its min-content width is 0", minContentW(t, text), 0);
}

function testNoWrapButtonStaysOneLineHigh(): void {
  const t = new Tree();
  const rowS = styled();
  rowS.direction = DIR_ROW;
  const row = makeBox(t, rowS);
  t.root = row;
  const boxS = styled();
  boxS.width = 30;
  const box = makeBox(t, boxS);
  t.append(row, box);
  const s = styled();
  s.wrap = false;
  s.padTop = 4; s.padBottom = 4; s.padLeft = 6; s.padRight = 6;
  const button = t.create(TAG_BUTTON, s);
  t.node(button).text = "RON v";
  t.append(box, button);
  // The same label wrapping, beside it, for contrast.
  const box2 = makeBox(t, boxS);
  t.append(row, box2);
  const s2 = styled();
  s2.padTop = 4; s2.padBottom = 4; s2.padLeft = 6; s2.padRight = 6;
  const wrapping = t.create(TAG_BUTTON, s2);
  t.node(wrapping).text = "RON v";
  t.append(box2, wrapping);
  layout(t, 400, 400);
  eq("a narrow button that does not wrap keeps one line", t.node(button).lines.length, 1);
  eq("and is one line high", t.node(button).h, lineHeight(15, false) + 8);
  ok("a wrapping one in the same box breaks", t.node(wrapping).lines.length > 1);
}

function testNoWrapShrinksInARow(): void {
  const t = new Tree();
  const rowS = styled();
  rowS.direction = DIR_ROW;
  rowS.width = 100;
  const root = makeBox(t, styled());
  t.root = root;
  const row = makeBox(t, rowS);
  t.append(root, row);
  const s = styled();
  s.wrap = false;
  const text = t.create(TAG_TEXT, s);
  t.node(text).text = "Supercalifragilistic";
  t.append(row, text);
  const sideS = styled();
  sideS.width = 40;
  const side = makeBox(t, sideS);
  t.append(row, side);
  layout(t, 400, 400);
  eq("a long word that does not wrap shrinks to what the row leaves", t.node(text).w, 60);
  eq("its sibling keeps its width", t.node(side).w, 40);
  eq("it stays one line", t.node(text).lines.length, 1);
}

function testWrappingTextUnchanged(): void {
  const t = new Tree();
  const root = makeBox(t, styled());
  t.root = root;
  const text = t.create(TAG_TEXT, styled());
  t.node(text).text = LONG_LABEL;
  t.append(root, text);
  layout(t, 90, 400);
  const lines = wrap(LONG_LABEL, 15, false, 90);
  eq("a wrapping text keeps its wrap", t.node(text).lines.length, lines.length);
  ok("into more than one line", lines.length > 1);
  const words = LONG_LABEL.split(" ");
  let widest = 0;
  for (let i = 0; i < words.length; i++) {
    const w = textWidth(15, false, words[i]!);
    if (w > widest) widest = w;
  }
  eq("and its min-content is its widest word", minContentW(t, text), widest);
}

function testRichNoWrapIsOneLine(): void {
  const t = new Tree();
  const root = makeBox(t, styled());
  t.root = root;
  const s = styled();
  s.wrap = false;
  const text = t.create(TAG_TEXT, s);
  t.node(text).text = "first line\nsecond part of it";
  t.node(text).rich = true;
  t.append(root, text);
  layout(t, 60, 400);
  eq("a rich text that does not wrap has one line", t.node(text).lines.length, 1);
  eq("starting at 0", t.node(text).lineStarts[0]!, 0);
  eq("keeping every character", t.node(text).lines[0]!.length, 28);
}

// Whether `cut` UTF-16 units of `text` end inside a character: in a surrogate
// pair, before a combining mark, or right after a zero width joiner.
function splitsAt(text: string, cut: number): boolean {
  if (cut <= 0 || cut >= text.length) return false;
  const before = text.charCodeAt(cut - 1);
  const after = text.charCodeAt(cut);
  if (before >= 0xd800 && before <= 0xdbff) return true;
  if (before === 0x200d) return true;
  if (after >= 0x0300 && after <= 0x036f) return true;
  if (after === 0x200d || (after >= 0xfe00 && after <= 0xfe0f)) return true;
  return false;
}

function testEllipsisCut(): void {
  eq("the ellipsis is measured in the text's font", ellipsisWidth(15, false), textWidth(15, false, "\u2026"));
  eq("and again from the cache", ellipsisWidth(15, false), textWidth(15, false, "\u2026"));
  eq("bold has its own", ellipsisWidth(15, true), textWidth(15, true, "\u2026"));
  const short = "Total";
  eq("a text that fits is shown whole", ellipsisCut(short, 15, false, textWidth(15, false, short)), -1);
  const cut = ellipsisCut(LONG_LABEL, 15, false, 80);
  ok("a text too long is cut, got " + String(cut), cut > 0 && cut < LONG_LABEL.length);
  const shown = textWidth(15, false, LONG_LABEL.substring(0, cut)) + ellipsisWidth(15, false);
  ok("what is shown with the ellipsis fits, got " + String(shown), shown <= 80);
  eq("not even the ellipsis fits: nothing is drawn", ellipsisCut(LONG_LABEL, 15, false, 2), -2);
  eq("only the ellipsis fits", ellipsisCut(LONG_LABEL, 15, false, ellipsisWidth(15, false)), 0);
  // Every width across the text: no cut lands inside a character.
  const samples = [
    "\u0103\u0103\u0219\u0219\u021b\u021b\u20ac\u20ac lei \u0219i \u021bar\u0103",
    "a\u0306a\u0306s\u0326s\u0326t\u0326t\u0326e\u0301e\u0301",
    "\ud83d\ude00\ud83d\ude00\ud83d\udc4d\ud83c\udffd\ud83d\udc68\u200d\ud83d\udc69\u200d\ud83d\udc67 ok"
  ];
  let broken = 0;
  let cuts = 0;
  for (let k = 0; k < samples.length; k++) {
    const sample = samples[k]!;
    for (let w = 0; w < 260; w++) {
      const c = ellipsisCut(sample, 15, false, w);
      if (c >= 0) cuts++;
      if (splitsAt(sample, c)) broken++;
    }
  }
  ok("multi-byte text is cut at all, got " + String(cuts), cuts > 100);
  eq("and never inside a character", broken, 0);
}

testRowChildWrapsAtFinalWidth();
testGrownSizedBoxMeasuresAtItsWidth();
testWrapReuseAcrossFrames();
testNestedRowsWrapOnce();
testScrollAbsorbsSoSiblingsSurvive();
testSizedScrollKeepsHeightUnderLongList();
testPaddingAndGap();
testAlignCenter();
testJustifyBetween();
testWrapFits();
testWrapLongWord();
testLongLinkShrinksItsRow();
testHitTest();
testShrink();
testExplicitSizeIsFixed();
testShrinkSpares_NonClippingSiblings();
testScrollOverflow();
testScrollClamp();
testTextMeasure();
testColor();
testAbsoluteLeavesFlow();
testAbsoluteBothEdgesSizes();
testImageIntrinsicSize();
testSelectionReplace();
testCaretMovement();
testCaretClampedToValue();
testLoopTimeout();
testArcSegments();
testFillSquare();
testFillConcave();
testStroke();
testNoWrapIsOneLine();
testNoWrapButtonStaysOneLineHigh();
testNoWrapShrinksInARow();
testWrappingTextUnchanged();
testRichNoWrapIsOneLine();
testEllipsisCut();
testAnimateCancel();
quit();

console.log("unit: " + String(passed) + " passed, " + String(failed) + " failed");
if (failed > 0) process.exit(1);
