// Hit testing, hover, focus and dispatch.
//
// Focus is tracked by the node's `key`, not by arena index, because the arena is
// rebuilt from scratch on every render — an index would point at a different
// node one frame later.

import { TAG_SCROLL, Tree } from "./dom.js";
import { CURSOR_DEFAULT, CURSOR_POINTER, setCursor } from "./native.js";

export class Input {
  mouseX: number = 0;
  mouseY: number = 0;
  hoverKey: string = "";
  focusKey: string = "";
  pressedKey: string = "";
}

/** Live pointer and focus state. Lives here rather than in the loop so the
 *  painter can read focus without importing the loop that drives it. */
export const input = new Input();

/** Deepest node containing the point, respecting scroll offsets and clipping. */
export function hitTest(t: Tree, id: number, px: number, py: number, offsetY: number): number {
  const node = t.node(id);
  const y = node.y - offsetY;
  if (px < node.x || px >= node.x + node.w || py < y || py >= y + node.h) return -1;

  const childOffset = node.tag === TAG_SCROLL ? offsetY + node.scrollY : offsetY;
  const kids = node.children;
  // Later siblings paint on top, so search back to front.
  for (let i = kids.length - 1; i >= 0; i--) {
    const hit = hitTest(t, kids[i]!, px, py, childOffset);
    if (hit >= 0) return hit;
  }
  return id;
}

/** Walks up from `id` to the nearest ancestor that handles clicks. */
function clickableAncestor(t: Tree, id: number): number {
  let cur = id;
  while (cur >= 0) {
    if (t.node(cur).onClick >= 0) return cur;
    cur = t.node(cur).parent;
  }
  return -1;
}

/** Focus follows anything interactive, not just click targets: a text field
 *  handles input but has no onClick, and clicking it must still focus it. */
function focusableAncestor(t: Tree, id: number): number {
  let cur = id;
  while (cur >= 0) {
    const node = t.node(cur);
    if (node.onClick >= 0 || node.onInput >= 0) return cur;
    cur = node.parent;
  }
  return -1;
}

function scrollableAncestor(t: Tree, id: number): number {
  let cur = id;
  while (cur >= 0) {
    if (t.node(cur).tag === TAG_SCROLL) return cur;
    cur = t.node(cur).parent;
  }
  return -1;
}

export function findByKey(t: Tree, key: string): number {
  if (key.length === 0) return -1;
  for (let i = 0; i < t.nodes.length; i++) if (t.nodes[i]!.key === key) return i;
  return -1;
}

/** Scroll offsets survive re-render by key, so a list does not jump to the top
 *  every time state changes. */
export function carryScroll(from: Tree, to: Tree): void {
  for (let i = 0; i < to.nodes.length; i++) {
    const dst = to.nodes[i]!;
    if (dst.tag !== TAG_SCROLL || dst.key.length === 0) continue;
    const src = findByKey(from, dst.key);
    if (src >= 0) dst.scrollY = from.nodes[src]!.scrollY;
  }
}

export class Dispatch {
  redraw: boolean = false;
  quit: boolean = false;
}

export function mouseDown(t: Tree, io: Input, out: Dispatch, x: number, y: number): void {
  if (t.root < 0) return;
  const hit = hitTest(t, t.root, x, y, 0);
  const focusTarget = hit >= 0 ? focusableAncestor(t, hit) : -1;
  if (focusTarget < 0) {
    if (io.focusKey.length > 0) { io.focusKey = ""; out.redraw = true; }
    io.pressedKey = "";
    return;
  }
  io.focusKey = t.node(focusTarget).key;

  // Press tracking is separate: only click targets can be "held".
  const clickTarget = clickableAncestor(t, hit);
  io.pressedKey = clickTarget >= 0 ? t.node(clickTarget).key : "";
  out.redraw = true;
}

export function mouseUp(t: Tree, io: Input, out: Dispatch, x: number, y: number): void {
  if (t.root < 0 || io.pressedKey.length === 0) { io.pressedKey = ""; return; }
  const hit = hitTest(t, t.root, x, y, 0);
  const target = hit >= 0 ? clickableAncestor(t, hit) : -1;
  // A click only fires if press and release land on the same control, which is
  // what every desktop toolkit does and what users expect when they drag off.
  if (target >= 0 && t.node(target).key === io.pressedKey) {
    const h = t.node(target).onClick;
    if (h >= 0) { t.clickHandlers[h]!(); out.redraw = true; }
  }
  io.pressedKey = "";
  out.redraw = true;
}

export function mouseMove(t: Tree, io: Input, out: Dispatch, x: number, y: number): void {
  io.mouseX = x; io.mouseY = y;
  if (t.root < 0) return;
  const hit = hitTest(t, t.root, x, y, 0);
  const target = hit >= 0 ? clickableAncestor(t, hit) : -1;
  const key = target >= 0 ? t.node(target).key : "";
  if (key !== io.hoverKey) {
    io.hoverKey = key;
    setCursor(key.length > 0 ? CURSOR_POINTER : CURSOR_DEFAULT);
    out.redraw = true;
  }
}

export function wheel(t: Tree, io: Input, out: Dispatch, dyX100: number): void {
  if (t.root < 0) return;
  const hit = hitTest(t, t.root, io.mouseX, io.mouseY, 0);
  const target = hit >= 0 ? scrollableAncestor(t, hit) : -1;
  if (target < 0) return;
  const node = t.node(target);
  const s = node.style;
  const inner = node.h - s.padTop - s.padBottom;
  const max = node.contentH - inner;
  // Wheel deltas arrive scaled x100; three lines per notch matches GTK and Qt.
  let next = node.scrollY - Math.floor(dyX100 * 3 * s.fontSize / 100);
  if (next < 0) next = 0;
  if (next > max) next = max > 0 ? max : 0;
  if (next !== node.scrollY) { node.scrollY = next; out.redraw = true; }
}

export const KEY_TAB = 9;
export const KEY_RETURN = 13;
export const KEY_ESCAPE = 27;
export const KEY_BACKSPACE = 8;

/** Tab order is document order over focusable nodes. */
export function focusNext(t: Tree, io: Input, backwards: boolean): void {
  const order: string[] = [];
  for (let i = 0; i < t.nodes.length; i++) {
    const node = t.nodes[i]!;
    if (node.focusable && node.key.length > 0) order.push(node.key);
  }
  if (order.length === 0) return;
  let idx = -1;
  for (let i = 0; i < order.length; i++) if (order[i] === io.focusKey) idx = i;
  if (backwards) idx = idx <= 0 ? order.length - 1 : idx - 1;
  else idx = idx < 0 || idx >= order.length - 1 ? 0 : idx + 1;
  io.focusKey = order[idx]!;
}

export function keyDown(t: Tree, io: Input, out: Dispatch, key: number, mods: number): void {
  if (key === KEY_TAB) {
    focusNext(t, io, (mods & 0x0003) !== 0);   // shift held
    out.redraw = true;
    return;
  }
  if (key === KEY_ESCAPE) {
    if (io.focusKey.length > 0) { io.focusKey = ""; out.redraw = true; }
    return;
  }
  const focused = findByKey(t, io.focusKey);
  if (focused < 0) return;
  const node = t.node(focused);

  if (key === KEY_RETURN && node.onClick >= 0) {
    t.clickHandlers[node.onClick]!();
    out.redraw = true;
    return;
  }
  if (key === KEY_BACKSPACE && node.onInput >= 0) {
    const v = node.value;
    if (v.length > 0) {
      t.inputHandlers[node.onInput]!(v.substring(0, v.length - 1));
      out.redraw = true;
    }
  }
}

export function textInput(t: Tree, io: Input, out: Dispatch, s: string): void {
  const focused = findByKey(t, io.focusKey);
  if (focused < 0) return;
  const node = t.node(focused);
  if (node.onInput < 0) return;
  t.inputHandlers[node.onInput]!(node.value + s);
  out.redraw = true;
}
