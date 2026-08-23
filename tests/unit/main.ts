// Layout and hit-testing invariants, compiled and run natively.
//
// Runs headless: font measurement needs SDL and TTF initialised but no window,
// so these assertions cost nothing and never touch a compositor.

import {
  ALIGN_CENTER, DIR_ROW, JUSTIFY_BETWEEN, Style, TAG_BOX, TAG_SCROLL, TAG_TEXT, Tree, rgb
} from "../../runtime/dom.js";
import { hitTest } from "../../runtime/events.js";
import { layout, wrap } from "../../runtime/layout.js";
import { init, quit } from "../../runtime/native.js";
import { width as textWidth } from "../../runtime/fonts.js";

let passed = 0;
let failed = 0;

function eq(name: string, actual: number, expected: number): void {
  if (actual === expected) { passed++; return; }
  failed++;
  console.log("  FAIL " + name + ": expected " + String(expected) + ", got " + String(actual));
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

init();
testGrowExact();
testPaddingAndGap();
testAlignCenter();
testJustifyBetween();
testWrapFits();
testWrapLongWord();
testHitTest();
testScrollClamp();
testTextMeasure();
testColor();
quit();

console.log("unit: " + String(passed) + " passed, " + String(failed) + " failed");
if (failed > 0) process.exit(1);
