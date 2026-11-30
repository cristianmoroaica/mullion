// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Hit testing, hover, focus and dispatch.
//
// Focus is tracked by the node's `key`, not by arena index, because the arena is
// rebuilt from scratch on every render — an index would point at a different
// node one frame later.

import { DIR_ROW, Node, TAG_CANVAS, TAG_INPUT, TAG_MODAL, TAG_POPOVER, TAG_SCROLL, TAG_TEXT, Tree, floats } from "./dom.js";
import { CURSOR_DEFAULT, CURSOR_POINTER, clipboardGet, clipboardSet, setCursor } from "./native.js";
import { lineHeight, width } from "./fonts.js";
import { fieldRows, lineLeft, trimEnd } from "./layout.js";

export class Input {
  mouseX: number = 0;
  mouseY: number = 0;
  hoverKey: string = "";
  /** Keys of every keyed node under the pointer, innermost first, as
   *  "|a|b|": what `hovering` reads. */
  hoverTrail: string = "";
  /** The pointer has left the window. */
  pointerOut: boolean = false;
  focusKey: string = "";
  pressedKey: string = "";
  /** The span of a rich text that was pressed, or -1: it is clicked when the
   *  release lands on it too. */
  pressedSpan: number = -1;
  /** The canvas the pointer was last reported over, by key, and where in it:
   *  what it hears once more, with `inside` false, when the pointer leaves. */
  pointerCanvas: string = "";
  pointerX: number = 0;
  pointerY: number = 0;

  // --- text selection, in UTF-16 offsets into the focused node's value.
  /** Where the caret sits. */
  caret: number = 0;
  /** Where the selection was started. Equal to `caret` means no selection, so
   *  the two-field form covers "no selection", "selecting forwards" and
   *  "selecting backwards" without a separate direction flag. */
  anchor: number = 0;
  /** True while a drag is extending the selection. */
  selecting: boolean = false;

  // --- which lines a field taller than its `maxLines` is showing.
  /** The field `scrollLine` belongs to; another field starts from its top. */
  scrollKey: string = "";
  /** The first line shown. */
  scrollLine: number = 0;
  /** The caret `scrollLine` was last settled for. The view follows the caret
   *  only when the caret moves, so the wheel can look elsewhere meanwhile. */
  scrollCaret: number = -1;

  /** For each open modal, by key, the key that had the keyboard just before
   *  it opened: where focus goes back to when it closes. */
  modalKeys: string[] = [];
  modalReturns: string[] = [];
}

/** The text a caret and a selection index into. A field's is its value even
 *  while that is empty: the placeholder painted in its place is a hint, not
 *  text the user has, so it takes no caret position and cannot be selected. */
export function caretText(node: Node): string {
  if (node.tag === TAG_INPUT) return node.value;
  return node.value.length > 0 ? node.value : node.text;
}

/** Past the end of any value. Clamped wherever a caret is used, so it means
 *  "after the last character" without knowing the value's length. */
export const CARET_END = 1073741823;

/** Ordered selection bounds. */
export function selStart(io: Input): number { return io.caret < io.anchor ? io.caret : io.anchor; }
export function selEnd(io: Input): number { return io.caret > io.anchor ? io.caret : io.anchor; }
export function hasSelection(io: Input): boolean { return io.caret !== io.anchor; }

/** Live pointer and focus state. Lives here rather than in the loop so the
 *  painter can read focus without importing the loop that drives it. */
export const input = new Input();

/** Called on Ctrl+V in an editable field, with the field's key, before the
 *  clipboard's text is pasted. Returning true takes the paste: the app has
 *  used what the clipboard holds (a picture, copied files) and no text goes in. */
let pasteHandler: ((fieldKey: string) => boolean) | null = null;
export function onPaste(handler: ((fieldKey: string) => boolean) | null): void { pasteHandler = handler; }

/** Whether the pointer is over the node keyed `key` or anything inside it,
 *  as of the last frame laid out or pointer move. */
export function hovering(key: string): boolean {
  return input.hoverTrail.indexOf("|" + key + "|") >= 0;
}

function trailAt(t: Tree, io: Input): string {
  if (io.pointerOut || t.root < 0) return "";
  let cur = hitTop(t, io.mouseX, io.mouseY);
  let trail = "";
  while (cur >= 0) {
    const key = t.node(cur).key;
    // A disabled button is never hovered, so an app's hover style skips it.
    if (key.length > 0 && !t.node(cur).disabled) trail = trail + "|" + key;
    cur = t.node(cur).parent;
  }
  return trail.length > 0 ? trail + "|" : "";
}

/** Works out again what is under the pointer, against a tree just laid out:
 *  scrolling or new content moves things under a pointer that has not moved.
 *  Returns whether it changed. */
export function refreshHover(t: Tree, io: Input): boolean {
  const trail = trailAt(t, io);
  if (trail === io.hoverTrail) return false;
  io.hoverTrail = trail;
  return true;
}

/** Deepest node containing the point, respecting scroll offsets and clipping. */
export function hitTest(t: Tree, id: number, px: number, py: number, offsetY: number): number {
  const node = t.node(id);
  const y = node.y - offsetY;
  if (px < node.x || px >= node.x + node.w || py < y || py >= y + node.h) return -1;

  const childOffset = node.tag === TAG_SCROLL ? offsetY + node.scrollY : offsetY;
  const kids = node.children;
  // Later siblings paint on top, so search back to front.
  for (let i = kids.length - 1; i >= 0; i--) {
    // A popover or a modal is not where its parent put it; hitTop tests it
    // on its own.
    if (floats(t.node(kids[i]!).tag)) continue;
    const hit = hitTest(t, kids[i]!, px, py, childOffset);
    if (hit >= 0) return hit;
  }
  return id;
}

/** What `hitTop` answers for a point on the scrim of an open modal: outside
 *  it, where the rest of the window cannot be reached. */
export const HIT_SCRIM = -2;

/** The modal `id` sits in, through any popover inside it, or -1. */
export function modalOf(t: Tree, id: number): number {
  let cur = id;
  while (cur >= 0) {
    if (t.node(cur).tag === TAG_MODAL) return cur;
    cur = t.node(cur).parent;
  }
  return -1;
}

/** The open modal that holds `id`, nearest first, or -1. */
function openModalAbove(t: Tree, id: number): number {
  let cur = t.node(id).parent;
  while (cur >= 0) {
    const n = t.node(cur);
    if (n.tag === TAG_MODAL && !n.dismissed) return cur;
    cur = n.parent;
  }
  return -1;
}

/** How many open modals hold the modal `id`: 0 for one declared outside any. */
export function modalDepth(t: Tree, id: number): number {
  let depth = 0;
  let cur = openModalAbove(t, id);
  while (cur >= 0) { depth++; cur = openModalAbove(t, cur); }
  return depth;
}

/** The open modal on top of the others, or -1: one that holds no other open
 *  modal (a modal opened from inside another sits above it), and of several
 *  such, the last in document order. The arena is built children first, so
 *  a holder always comes after what it holds; among modals that hold none of
 *  the others, arena order is document order. */
export function topModal(t: Tree): number {
  let top = -1;
  const holds: boolean[] = [];
  for (let i = 0; i < t.nodes.length; i++) holds.push(false);
  for (let i = 0; i < t.nodes.length; i++) {
    const n = t.nodes[i]!;
    if (n.tag !== TAG_MODAL || n.dismissed) continue;
    const up = openModalAbove(t, i);
    if (up >= 0) holds[up] = true;
  }
  for (let i = 0; i < t.nodes.length; i++) {
    const n = t.nodes[i]!;
    if (n.tag === TAG_MODAL && !n.dismissed && !holds[i]!) top = i;
  }
  return top;
}

/** Hit test the whole window: open popovers first, the most recent on top,
 *  then the tree beneath them. Nothing under a popover can be reached through
 *  it, which is what makes an open menu safe to click around. With a modal
 *  open only it and the popovers opened inside it can be hit; anywhere else
 *  is its scrim. */
export function hitTop(t: Tree, px: number, py: number): number {
  if (t.root < 0) return -1;
  const modal = topModal(t);
  for (let i = t.nodes.length - 1; i >= 0; i--) {
    const n = t.nodes[i]!;
    if (n.tag !== TAG_POPOVER || n.dismissed) continue;
    if (modal >= 0 && modalOf(t, i) !== modal) continue;
    const hit = hitTest(t, i, px, py, 0);
    if (hit >= 0) return hit;
  }
  if (modal >= 0) {
    const hit = hitTest(t, modal, px, py, 0);
    return hit >= 0 ? hit : HIT_SCRIM;
  }
  return hitTest(t, t.root, px, py, 0);
}

/** The popover `id` sits in, or -1. */
export function popoverAncestor(t: Tree, id: number): number {
  let cur = id;
  while (cur >= 0) {
    if (t.node(cur).tag === TAG_POPOVER) return cur;
    cur = t.node(cur).parent;
  }
  return -1;
}

/** Walks up from `id` to the nearest ancestor that handles clicks. */
function clickableAncestor(t: Tree, id: number): number {
  let cur = id;
  while (cur >= 0) {
    // A disabled button takes the click and does nothing with it.
    if (t.node(cur).disabled) return -1;
    if (t.node(cur).onClick >= 0 || t.node(cur).onCanvasClick >= 0) return cur;
    // A popover or a modal is a boundary: a press inside it never reaches
    // the row it was declared in.
    if (floats(t.node(cur).tag)) return -1;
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
    if (node.disabled) return -1;
    if (node.onClick >= 0 || node.onCanvasClick >= 0 || node.onInput >= 0 || node.selectable) return cur;
    if (floats(node.tag)) return -1;
    cur = node.parent;
  }
  return -1;
}

function scrollableAncestor(t: Tree, id: number): number {
  let cur = id;
  while (cur >= 0) {
    if (t.node(cur).tag === TAG_SCROLL) return cur;
    if (floats(t.node(cur).tag)) return -1;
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
    if (dst.tag !== TAG_SCROLL) continue;
    const src = dst.key.length === 0 ? -1 : findByKey(from, dst.key);
    if (src < 0) {
      // A view that follows its end opens there.
      if (dst.style.followEnd) dst.scrollY = SCROLL_END;
      continue;
    }
    const was = from.nodes[src]!;
    dst.scrollY = was.scrollY;
    if (dst.style.followEnd && scrollAtEnd(was)) dst.scrollY = SCROLL_END;
  }
}

/** An offset past any content. Layout clamps a scroll view's offset to what
 *  its content overflows by, so this lands on the end. */
export const SCROLL_END = 1073741823;

/** Whether a laid-out scroll view shows the end of its content. */
function scrollAtEnd(node: Node): boolean {
  const s = node.style;
  const row = s.direction === DIR_ROW;
  const inner = row ? node.w - s.padLeft - s.padRight : node.h - s.padTop - s.padBottom;
  return node.scrollY >= (row ? node.contentW : node.contentH) - inner - 1;
}

/** Put the keyed scroll view at its end. False when the tree has no such
 *  view. Layout clamps the offset, so call it before layout. */
export function scrollKeyToEnd(t: Tree, key: string): boolean {
  const id = findByKey(t, key);
  if (id < 0 || t.nodes[id]!.tag !== TAG_SCROLL) return false;
  t.nodes[id]!.scrollY = SCROLL_END;
  return true;
}

export class Dispatch {
  redraw: boolean = false;
  quit: boolean = false;
}

/** Close every open popover through its handler. Each fires once: the tree is
 *  marked so that a second press or key before the next frame does nothing. */
export function dismissPopovers(t: Tree, out: Dispatch): boolean {
  let any = false;
  for (let i = 0; i < t.nodes.length; i++) {
    const n = t.nodes[i]!;
    if (n.tag !== TAG_POPOVER || n.dismissed) continue;
    n.dismissed = true;
    any = true;
    if (n.onDismiss >= 0) t.dismissHandlers[n.onDismiss]!();
  }
  if (any) out.redraw = true;
  return any;
}

/** Close the topmost open modal through its handler, once. False when no
 *  modal is open. */
export function dismissModal(t: Tree, out: Dispatch): boolean {
  const id = topModal(t);
  if (id < 0) return false;
  const n = t.node(id);
  n.dismissed = true;
  if (n.onDismiss >= 0) t.dismissHandlers[n.onDismiss]!();
  out.redraw = true;
  return true;
}

/** Nearest character boundary to `x` within a text-bearing node.
 *
 *  Walks prefixes and measures each, which is O(n) glyph-shaping per click.
 *  A binary search over prefix widths would be O(log n) measurements but is
 *  only correct for monospaced runs -- proportional text is monotonic in
 *  length, so the linear walk is the version that cannot be subtly wrong. */
export function caretFromX(node: Node, x: number): number {
  const s = node.style;
  const v = caretText(node);
  const left = node.x + s.padLeft;
  if (x <= left) return 0;
  let best = 0;
  let bestDist = Math.abs(x - left);
  for (let i = 1; i <= v.length; i++) {
    const w = width(s.fontSize, s.bold, v.substring(0, i));
    const d = Math.abs(x - (left + w));
    if (d < bestDist) { bestDist = d; best = i; }
  }
  return best;
}

/** The line of a field that holds offset `at` of its value. */
export function fieldLineOf(node: Node, at: number): number {
  let line = 0;
  for (let i = 1; i < node.lineStarts.length; i++) {
    if (node.lineStarts[i]! <= at) line = i;
  }
  return line;
}

/** Where line `line` of a field ends in its value: before the newline or the
 *  space the line broke at, so a caret put there stays on this line. */
function fieldLineEnd(node: Node, line: number): number {
  const v = node.value;
  if (line + 1 >= node.lineStarts.length) return v.length;
  const next = node.lineStarts[line + 1]!;
  const last = v.charAt(next - 1);
  return (last === "\n" || last === " ") && next - 1 >= node.lineStarts[line]! ? next - 1 : next;
}

/** The first line a field shows. One with more lines than it shows scrolls
 *  by whole lines, just far enough to keep the caret's line in view. */
export function fieldFirstLine(io: Input, node: Node): number {
  const rows = fieldRows(node);
  const most = node.lines.length - rows;
  if (most <= 0 || node.key.length === 0 || node.key !== io.focusKey) return 0;
  if (io.scrollKey !== node.key) {
    io.scrollKey = node.key;
    io.scrollLine = 0;
    io.scrollCaret = -1;
  }
  if (io.scrollCaret !== io.caret) {
    const v = node.value;
    const line = fieldLineOf(node, io.caret > v.length ? v.length : io.caret);
    if (line < io.scrollLine) io.scrollLine = line;
    if (line >= io.scrollLine + rows) io.scrollLine = line - rows + 1;
    io.scrollCaret = io.caret;
  }
  if (io.scrollLine > most) io.scrollLine = most;
  if (io.scrollLine < 0) io.scrollLine = 0;
  return io.scrollLine;
}

/** Nearest character boundary of line `line` of a field to window `x`. */
function fieldOffsetAt(node: Node, line: number, x: number): number {
  const s = node.style;
  const text = node.lines[line]!;
  const start = node.lineStarts[line]!;
  const left = lineLeft(node, line);
  if (x <= left) return start;
  let best = 0;
  let bestDist = Math.abs(x - left);
  for (let i = 1; i <= text.length; i++) {
    const d = Math.abs(x - (left + width(s.fontSize, s.bold, text.substring(0, i))));
    if (d < bestDist) { bestDist = d; best = i; }
  }
  const end = fieldLineEnd(node, line);
  return start + best > end ? end : start + best;
}

/** The caret offset for a press at window (x, y) on a text-bearing node. A
 *  field answers by line; everything else has only `caretFromX`. */
function caretFromPoint(t: Tree, io: Input, id: number, x: number, y: number): number {
  const node = t.node(id);
  if (node.tag === TAG_TEXT && node.rich) return textOffsetAt(t, node, x, y);
  if (node.tag !== TAG_INPUT) return caretFromX(node, x);
  if (node.value.length === 0 || node.lines.length === 0) return 0;
  const s = node.style;
  const scrolled = scrolledAbove(t, node);
  const rows = fieldRows(node);
  const lh = lineHeight(s.fontSize, s.bold);
  let top = node.y - scrolled + s.padTop;
  if (rows === 1) {
    const free = node.h - s.padTop - s.padBottom - lh;
    if (free > 0) top += Math.floor(free / 2);
  }
  let row = Math.floor((y - top) / lh);
  if (row < 0) row = 0;
  if (row > rows - 1) row = rows - 1;
  let line = fieldFirstLine(io, node) + row;
  if (line > node.lines.length - 1) line = node.lines.length - 1;
  return fieldOffsetAt(node, line, x);
}

/** The offset one line above or below the caret, as near its x as that line
 *  allows; the start or the end of the value from the first or last line. */
function fieldLineMove(node: Node, caret: number, down: boolean): number {
  const s = node.style;
  const line = fieldLineOf(node, caret);
  if (!down && line === 0) return 0;
  if (down && line >= node.lines.length - 1) return node.value.length;
  const within = node.lines[line]!.substring(0, caret - node.lineStarts[line]!);
  const x = node.x + s.padLeft + width(s.fontSize, s.bold, within);
  return fieldOffsetAt(node, down ? line + 1 : line - 1, x);
}

/** How far the views around `n` are scrolled, which moves it up the window.
 *  Inside a popover or a modal only the views inside it count: it is placed
 *  against the window, whatever scrolls around where it was declared. */
function scrolledAbove(t: Tree, n: Node): number {
  let scrolled = 0;
  let up = n.parent;
  while (up >= 0) {
    const parent = t.node(up);
    if (floats(parent.tag)) break;
    if (parent.tag === TAG_SCROLL) scrolled += parent.scrollY;
    up = parent.parent;
  }
  return scrolled;
}

/** Where a node is in the window. */
export class ScreenPoint {
  x: number; y: number;
  constructor(x: number, y: number) { this.x = x; this.y = y; }
}

/** Where node `id`'s top left is on screen: its laid-out place moved up by
 *  the scroll views around it, up to the popover or modal it is in. */
export function screenOrigin(t: Tree, id: number): ScreenPoint {
  const n = t.node(id);
  return new ScreenPoint(n.x, n.y - scrolledAbove(t, n));
}

/** Tell the canvas the pointer was over that it has left, once. */
export function pointerLeft(t: Tree, io: Input, out: Dispatch): void {
  if (io.pointerCanvas.length === 0) return;
  const id = findByKey(t, io.pointerCanvas);
  io.pointerCanvas = "";
  if (id < 0 || t.node(id).tag !== TAG_CANVAS || t.node(id).onPointer < 0) return;
  t.pointerHandlers[t.node(id).onPointer]!(io.pointerX, io.pointerY, false);
  out.redraw = true;
}

/** Report the pointer at window (x, y), over node `hit`, to the canvas it
 *  is over, in that canvas's coordinates, and to the one it has left. */
function trackCanvas(t: Tree, io: Input, out: Dispatch, hit: number, x: number, y: number): void {
  const over = hit >= 0 && t.node(hit).tag === TAG_CANVAS && t.node(hit).onPointer >= 0 ? hit : -1;
  const key = over >= 0 ? t.node(over).key : "";
  if (io.pointerCanvas.length > 0 && io.pointerCanvas !== key) pointerLeft(t, io, out);
  if (over < 0) return;
  const at = screenOrigin(t, over);
  const lx = x - at.x, ly = y - at.y;
  if (io.pointerCanvas === key && io.pointerX === lx && io.pointerY === ly) return;
  io.pointerCanvas = key;
  io.pointerX = lx;
  io.pointerY = ly;
  t.pointerHandlers[t.node(over).onPointer]!(lx, ly, true);
  out.redraw = true;
}

/** The offset in a rich text nearest the point: its line by height, then the
 *  nearest gap between characters on it, never past the line's last
 *  character. */
export function textOffsetAt(t: Tree, node: Node, x: number, y: number): number {
  if (node.lines.length === 0) return 0;
  const s = node.style;
  const lh = lineHeight(s.fontSize, s.bold);
  const top = node.y - scrolledAbove(t, node) + s.padTop;
  let line = Math.floor((y - top) / lh);
  if (line < 0) return 0;
  if (line > node.lines.length - 1) return node.text.length;
  const text = trimEnd(node.lines[line]!);
  const left = lineLeft(node, line);
  let best = 0;
  let bestDist = Math.abs(x - left);
  for (let i = 1; i <= text.length; i++) {
    const d = Math.abs(x - (left + width(s.fontSize, s.bold, text.substring(0, i))));
    if (d < bestDist) { bestDist = d; best = i; }
  }
  return node.lineStarts[line]! + best;
}

/** The clickable span of a rich text under the point, or -1. Only a point on
 *  the characters themselves counts, not the room beside a short line. */
function spanUnder(t: Tree, node: Node, x: number, y: number): number {
  if (node.tag !== TAG_TEXT || !node.rich || node.onSpanClick < 0 || node.lines.length === 0) return -1;
  const s = node.style;
  const lh = lineHeight(s.fontSize, s.bold);
  const line = Math.floor((y - (node.y - scrolledAbove(t, node) + s.padTop)) / lh);
  if (line < 0 || line > node.lines.length - 1) return -1;
  const text = trimEnd(node.lines[line]!);
  const left = lineLeft(node, line);
  if (x < left || x > left + width(s.fontSize, s.bold, text)) return -1;
  // The character under the point, not the gap nearest it.
  let offset = node.lineStarts[line]!;
  for (let i = 1; i <= text.length; i++) {
    if (left + width(s.fontSize, s.bold, text.substring(0, i)) > x) { offset += i - 1; break; }
  }
  for (let k = 0; k < node.spans.length; k++) {
    const sp = node.spans[k]!;
    if (sp.clickable && sp.start <= offset && offset < sp.end) return k;
  }
  return -1;
}

/** True for nodes whose text the user can select: fields and plain labels. */
function selectable(t: Tree, id: number): boolean {
  const n = t.node(id);
  return n.tag === TAG_INPUT || n.tag === TAG_TEXT;
}

export function mouseDown(t: Tree, io: Input, out: Dispatch, x: number, y: number): void {
  if (t.root < 0) return;
  const hit = hitTop(t, x, y);
  // A press outside every open popover closes them and goes no further: the
  // control underneath does not also get the click, and the trigger itself
  // does not reopen what it just closed.
  if (popoverAncestor(t, hit) < 0 && dismissPopovers(t, out)) {
    io.pressedKey = "";
    io.selecting = false;
    return;
  }
  // A press on a modal's scrim closes it and reaches nothing else.
  if (hit === HIT_SCRIM) {
    io.pressedKey = "";
    io.pressedSpan = -1;
    io.selecting = false;
    dismissModal(t, out);
    return;
  }
  const focusTarget = hit >= 0 ? focusableAncestor(t, hit) : -1;
  if (focusTarget < 0) {
    if (io.focusKey.length > 0) { io.focusKey = ""; out.redraw = true; }
    // A link in a text that cannot be selected is still pressed.
    io.pressedSpan = hit >= 0 ? spanUnder(t, t.node(hit), x, y) : -1;
    io.pressedKey = io.pressedSpan >= 0 ? t.node(hit).key : "";
    return;
  }
  io.focusKey = t.node(focusTarget).key;

  // Place the caret where the click landed and start a possible drag. Without
  // this the caret could only ever sit at the end of the value, which is what
  // made editing feel append-only.
  if (selectable(t, focusTarget)) {
    const at = caretFromPoint(t, io, focusTarget, x, y);
    io.caret = at;
    io.anchor = at;
    io.selecting = true;
  } else {
    io.selecting = false;
  }

  // Press tracking is separate: only click targets can be "held".
  const clickTarget = clickableAncestor(t, hit);
  io.pressedKey = clickTarget >= 0 ? t.node(clickTarget).key : "";
  // A span of a text takes the press from any box around the text.
  io.pressedSpan = hit >= 0 ? spanUnder(t, t.node(hit), x, y) : -1;
  if (io.pressedSpan >= 0) io.pressedKey = t.node(hit).key;
  out.redraw = true;
}

/** The secondary button: the nearest node under the point that answers it
 *  gets it. Like any press it first closes popovers it lands outside of. */
export function contextPress(t: Tree, io: Input, out: Dispatch, x: number, y: number): void {
  if (t.root < 0) return;
  const hit = hitTop(t, x, y);
  if (popoverAncestor(t, hit) < 0 && dismissPopovers(t, out)) return;
  io.pressedKey = "";
  io.pressedSpan = -1;
  io.selecting = false;
  if (hit === HIT_SCRIM) { dismissModal(t, out); return; }
  let cur = hit;
  while (cur >= 0) {
    const h = t.node(cur).onContext;
    if (h >= 0) { t.contextHandlers[h]!(); out.redraw = true; return; }
    if (floats(t.node(cur).tag)) return;
    cur = t.node(cur).parent;
  }
}

export function mouseUp(t: Tree, io: Input, out: Dispatch, x: number, y: number): void {
  if (t.root < 0 || io.pressedKey.length === 0) { io.pressedKey = ""; io.selecting = false; return; }
  const hit = hitTop(t, x, y);
  if (io.pressedSpan >= 0) {
    // A drag that selected text is not a click on the link it started on.
    const span = io.pressedSpan;
    io.pressedSpan = -1;
    io.pressedKey = "";
    const dragged = io.selecting && hasSelection(io);
    io.selecting = false;
    if (hit >= 0 && !dragged && spanUnder(t, t.node(hit), x, y) === span) {
      t.spanHandlers[t.node(hit).onSpanClick]!(span);
    }
    out.redraw = true;
    return;
  }
  const target = hit >= 0 ? clickableAncestor(t, hit) : -1;
  // A click only fires if press and release land on the same control, which is
  // what every desktop toolkit does and what users expect when they drag off.
  if (target >= 0 && t.node(target).key === io.pressedKey) {
    const h = t.node(target).onClick;
    if (h >= 0) { t.clickHandlers[h]!(); out.redraw = true; }
    const c = t.node(target).onCanvasClick;
    if (c >= 0) {
      // Where it was released, in the canvas's own coordinates.
      const at = screenOrigin(t, target);
      t.canvasClickHandlers[c]!(x - at.x, y - at.y);
      out.redraw = true;
    }
  }
  io.pressedKey = "";
  io.selecting = false;
  out.redraw = true;
}

export function mouseMove(t: Tree, io: Input, out: Dispatch, x: number, y: number): void {
  io.mouseX = x; io.mouseY = y;
  io.pointerOut = false;
  if (t.root < 0) return;
  if (refreshHover(t, io)) out.redraw = true;
  const hit = hitTop(t, x, y);
  trackCanvas(t, io, out, hit, x, y);

  if (io.selecting) {
    const focused = findByKey(t, io.focusKey);
    if (focused >= 0 && selectable(t, focused)) {
      const at = caretFromPoint(t, io, focused, x, y);
      if (at !== io.caret) { io.caret = at; out.redraw = true; }
      return;
    }
  }
  const target = hit >= 0 ? clickableAncestor(t, hit) : -1;
  let key = target >= 0 ? t.node(target).key : "";
  const span = hit >= 0 ? spanUnder(t, t.node(hit), x, y) : -1;
  if (span >= 0) key = t.node(hit).key + "#" + String(span);
  if (key !== io.hoverKey) {
    io.hoverKey = key;
    setCursor(key.length > 0 ? CURSOR_POINTER : CURSOR_DEFAULT);
    out.redraw = true;
  }
}

export function wheel(t: Tree, io: Input, out: Dispatch, dyX100: number): void {
  if (t.root < 0) return;
  const hit = hitTop(t, io.mouseX, io.mouseY);
  // Over the focused field, when it holds more lines than it shows, the wheel
  // moves through its lines and whatever scrolls around it stays put.
  if (hit >= 0) {
    const over = t.node(hit);
    if (over.tag === TAG_INPUT && over.key.length > 0 && over.key === io.focusKey &&
        over.lines.length > fieldRows(over)) {
      const before = fieldFirstLine(io, over);
      let step = Math.round(dyX100 * 3 / 100);
      if (step === 0) step = dyX100 > 0 ? 1 : -1;
      io.scrollLine = before - step;
      if (fieldFirstLine(io, over) !== before) out.redraw = true;
      return;
    }
  }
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
  if (next !== node.scrollY) {
    node.scrollY = next;
    out.redraw = true;
    // What scrolled under the pointer is under it now, as if it had moved.
    if (!io.pointerOut) trackCanvas(t, io, out, hitTop(t, io.mouseX, io.mouseY), io.mouseX, io.mouseY);
  }
}

export const KEY_TAB = 9;
export const KEY_RETURN = 13;
export const KEY_ESCAPE = 27;
export const KEY_BACKSPACE = 8;
export const KEY_DELETE = 0x7f;
export const KEY_HOME = 0x4000004a;
export const KEY_END = 0x4000004d;
export const KEY_RIGHT = 0x4000004f;
export const KEY_LEFT = 0x40000050;
export const KEY_DOWN = 0x40000051;
export const KEY_UP = 0x40000052;
export const KEY_A = 0x61;
export const KEY_C = 0x63;
export const KEY_V = 0x76;
export const KEY_X = 0x78;

export const MOD_SHIFT = 0x0003;
export const MOD_CTRL = 0x00c0;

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

/** Focusable keyed nodes inside popover `pop`, in document order. */
function popoverItems(t: Tree, pop: number): string[] {
  const order: string[] = [];
  for (let i = 0; i < t.nodes.length; i++) {
    const node = t.nodes[i]!;
    if (!node.focusable || node.key.length === 0) continue;
    if (popoverAncestor(t, i) === pop) order.push(node.key);
  }
  return order;
}

/** The nearest popover or modal `id` sits in, or -1. */
function floatOf(t: Tree, id: number): number {
  let cur = id;
  while (cur >= 0) {
    if (floats(t.node(cur).tag)) return cur;
    cur = t.node(cur).parent;
  }
  return -1;
}

/** Focusable keyed nodes of modal `modal` itself, in document order: not
 *  those in a popover opened inside it, which has its own order. */
function modalItems(t: Tree, modal: number): string[] {
  const order: string[] = [];
  for (let i = 0; i < t.nodes.length; i++) {
    const node = t.nodes[i]!;
    if (!node.focusable || node.key.length === 0) continue;
    if (floatOf(t, i) === modal) order.push(node.key);
  }
  return order;
}

/** Tab and the arrow keys stay inside an open menu and wrap around its ends. */
function focusWithin(t: Tree, io: Input, pop: number, backwards: boolean): void {
  cycleFocus(io, popoverItems(t, pop), backwards);
}

/** Move focus one step through `order`, wrapping at its ends; from outside
 *  it, forwards lands on the first and backwards on the last. */
function cycleFocus(io: Input, order: string[], backwards: boolean): void {
  if (order.length === 0) return;
  let idx = -1;
  for (let i = 0; i < order.length; i++) if (order[i] === io.focusKey) idx = i;
  if (backwards) idx = idx <= 0 ? order.length - 1 : idx - 1;
  else idx = idx < 0 || idx >= order.length - 1 ? 0 : idx + 1;
  io.focusKey = order[idx]!;
}

/** Runs once per frame, after layout. A popover that has just opened takes the
 *  keyboard for its first item; one that has just gone gives it back to its
 *  anchor, unless focus already moved somewhere that still exists; one whose
 *  anchor is gone or out of sight is closed through its handler. Returns
 *  whether the frame just laid out is already stale -- a handler ran, or
 *  focus moved after the app had rendered -- and needs painting again. */
export function settlePopovers(from: Tree, to: Tree, io: Input): boolean {
  const was = io.focusKey;
  let fired = false;
  // A modal that has just opened remembers what had the keyboard. If it is
  // now the top one it takes the keyboard for its first control, or leaves
  // nothing focused if it has none, so no key reaches the window behind it.
  let opened = false;
  for (let i = 0; i < to.nodes.length; i++) {
    const n = to.nodes[i]!;
    if (n.tag !== TAG_MODAL || n.dismissed || n.key.length === 0) continue;
    if (findByKey(from, n.key) >= 0) continue;
    forgetModal(io, n.key);
    io.modalKeys.push(n.key);
    io.modalReturns.push(was);
    opened = true;
  }
  const top = topModal(to);
  if (opened && top >= 0 && findByKey(from, to.nodes[top]!.key) < 0) {
    const items = modalItems(to, top);
    io.focusKey = items.length > 0 ? items[0]! : "";
  }
  for (let i = 0; i < to.nodes.length; i++) {
    const n = to.nodes[i]!;
    if (n.tag !== TAG_POPOVER || n.dismissed) continue;
    if (n.detached) {
      n.dismissed = true;
      if (n.onDismiss >= 0) { to.dismissHandlers[n.onDismiss]!(); fired = true; }
      continue;
    }
    if (n.key.length > 0 && findByKey(from, n.key) >= 0) continue;
    const items = popoverItems(to, i);
    if (items.length > 0) io.focusKey = items[0]!;
  }
  for (let i = 0; i < from.nodes.length; i++) {
    const n = from.nodes[i]!;
    if (n.tag !== TAG_POPOVER || n.key.length === 0) continue;
    if (findByKey(to, n.key) >= 0) continue;
    if (findByKey(to, io.focusKey) >= 0) continue;
    io.focusKey = findByKey(to, n.anchorKey) >= 0 ? n.anchorKey : "";
  }
  // A modal that has gone gives the keyboard back to what had it before it
  // opened, or to nothing if that is gone too -- unless focus has already
  // moved out of the modal to something that is still there.
  let closed = false;
  for (let i = 0; i < from.nodes.length; i++) {
    const n = from.nodes[i]!;
    if (n.tag !== TAG_MODAL || n.key.length === 0) continue;
    if (findByKey(to, n.key) >= 0) continue;
    closed = true;
    const back = forgetModal(io, n.key);
    const focused = findByKey(from, io.focusKey);
    const moved = focused >= 0 && modalOf(from, focused) !== i && findByKey(to, io.focusKey) >= 0;
    if (moved) continue;
    io.focusKey = findByKey(to, back) >= 0 ? back : "";
  }
  // With a modal still open the keyboard stays in the one on top: what had
  // focus before the closed one opened may be behind it.
  if (closed && top >= 0 && modalOf(to, findByKey(to, io.focusKey)) !== top) {
    const items = modalItems(to, top);
    io.focusKey = items.length > 0 ? items[0]! : "";
  }
  return fired || io.focusKey !== was;
}

/** Drop what was remembered for the modal keyed `key`, returning the key
 *  that had focus before it opened ("" if none was remembered). */
function forgetModal(io: Input, key: string): string {
  for (let i = 0; i < io.modalKeys.length; i++) {
    if (io.modalKeys[i] !== key) continue;
    const back = io.modalReturns[i]!;
    io.modalKeys.splice(i, 1);
    io.modalReturns.splice(i, 1);
    return back;
  }
  return "";
}

/** Clamp the caret and anchor into a value that may have changed under them --
 *  the app owns the text, so it can rewrite or truncate it between frames. */
export function clampCaret(io: Input, len: number): void {
  if (io.caret > len) io.caret = len;
  if (io.caret < 0) io.caret = 0;
  if (io.anchor > len) io.anchor = len;
  if (io.anchor < 0) io.anchor = 0;
}

/** Replace the current selection (or insert at the caret) and leave the caret
 *  after the inserted text, collapsed. This is the single mutation point for
 *  editing, so typing, paste and delete cannot drift apart. */
function replaceSelection(t: Tree, io: Input, out: Dispatch, node: Node, insert: string): void {
  if (node.onInput < 0) return;
  const v = node.value;
  clampCaret(io, v.length);
  const a = selStart(io);
  const b = selEnd(io);
  const next = v.substring(0, a) + insert + v.substring(b);
  io.caret = a + insert.length;
  io.anchor = io.caret;
  t.inputHandlers[node.onInput]!(next);
  // The tree is rebuilt only at the next frame, and keys typed faster than
  // that each arrive here first: the next one must start from this text, or
  // it would replace it. The frame then shows whatever the app made of it.
  node.value = next;
  out.redraw = true;
}

function moveCaret(io: Input, to: number, extend: boolean): void {
  io.caret = to < 0 ? 0 : to;
  if (!extend) io.anchor = io.caret;
}

export function keyDown(t: Tree, io: Input, out: Dispatch, key: number, mods: number): void {
  // Escape closes an open menu before it means anything else; inside one,
  // Tab and the arrows walk its items and Return picks the focused one, which
  // the ordinary path below already does.
  if (key === KEY_ESCAPE && dismissPopovers(t, out)) return;
  // With no menu open, Escape closes the modal on top.
  if (key === KEY_ESCAPE && dismissModal(t, out)) return;
  const modal = topModal(t);
  const within = popoverAncestor(t, findByKey(t, io.focusKey));
  if (within >= 0 && (modal < 0 || modalOf(t, within) === modal) &&
      (key === KEY_TAB || key === KEY_UP || key === KEY_DOWN)) {
    focusWithin(t, io, within, key === KEY_UP || (key === KEY_TAB && (mods & MOD_SHIFT) !== 0));
    out.redraw = true;
    return;
  }
  // A modal keeps the keyboard: Tab cycles its own controls, and no key
  // reaches a control outside it.
  if (modal >= 0 && key === KEY_TAB) {
    cycleFocus(io, modalItems(t, modal), (mods & MOD_SHIFT) !== 0);
    out.redraw = true;
    return;
  }
  if (modal >= 0 && modalOf(t, findByKey(t, io.focusKey)) !== modal) return;
  if (key === KEY_TAB) {
    focusNext(t, io, (mods & MOD_SHIFT) !== 0);   // shift held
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

  // In a field that shows several lines, Shift+Return starts a new one; plain
  // Return does too when the field has nothing to submit.
  if (key === KEY_RETURN && node.tag === TAG_INPUT && node.onInput >= 0 &&
      node.style.maxLines > 1 && ((mods & MOD_SHIFT) !== 0 || node.onSubmit < 0)) {
    replaceSelection(t, io, out, node, "\n");
    return;
  }
  if (key === KEY_RETURN && node.onSubmit >= 0) {
    t.submitHandlers[node.onSubmit]!();
    out.redraw = true;
    return;
  }
  if (key === KEY_RETURN && node.onClick >= 0) {
    t.clickHandlers[node.onClick]!();
    out.redraw = true;
    return;
  }

  const editable = node.onInput >= 0;
  const shift = (mods & MOD_SHIFT) !== 0;
  const ctrl = (mods & MOD_CTRL) !== 0;
  const v = caretText(node);
  clampCaret(io, v.length);

  // Selection and clipboard work on any focused node with text, not only
  // editable ones -- copying out of a read-only label is the common case.
  if (ctrl && key === KEY_A) {
    io.anchor = 0; io.caret = v.length;
    out.redraw = true;
    return;
  }
  if (ctrl && (key === KEY_C || key === KEY_X)) {
    if (hasSelection(io)) {
      clipboardSet(v.substring(selStart(io), selEnd(io)));
      if (key === KEY_X && editable) replaceSelection(t, io, out, node, "");
    }
    return;
  }
  if (ctrl && key === KEY_V && editable) {
    // The app may take the paste first: a picture or copied files.
    if (pasteHandler !== null && pasteHandler(node.key)) { out.redraw = true; return; }
    const pasted = clipboardGet();
    if (pasted.length > 0) replaceSelection(t, io, out, node, pasted);
    return;
  }

  if (key === KEY_LEFT) {
    moveCaret(io, hasSelection(io) && !shift ? selStart(io) : io.caret - 1, shift);
    out.redraw = true;
    return;
  }
  if (key === KEY_RIGHT) {
    const to = hasSelection(io) && !shift ? selEnd(io) : io.caret + 1;
    moveCaret(io, to > v.length ? v.length : to, shift);
    out.redraw = true;
    return;
  }
  // A field whose value runs over several lines: Up and Down move between
  // them, Home and End stop at the ends of the caret's line (Ctrl for all).
  const lined = node.tag === TAG_INPUT && node.lineStarts.length > 1 && v.length > 0;
  if (lined && (key === KEY_UP || key === KEY_DOWN)) {
    moveCaret(io, fieldLineMove(node, io.caret, key === KEY_DOWN), shift);
    out.redraw = true;
    return;
  }
  if (key === KEY_HOME) {
    const to = lined && !ctrl ? node.lineStarts[fieldLineOf(node, io.caret)]! : 0;
    moveCaret(io, to, shift);
    out.redraw = true;
    return;
  }
  if (key === KEY_END) {
    const to = lined && !ctrl ? fieldLineEnd(node, fieldLineOf(node, io.caret)) : v.length;
    moveCaret(io, to, shift);
    out.redraw = true;
    return;
  }

  if (!editable) return;

  if (key === KEY_BACKSPACE) {
    if (hasSelection(io)) { replaceSelection(t, io, out, node, ""); return; }
    if (io.caret > 0) {
      io.anchor = io.caret - 1;
      replaceSelection(t, io, out, node, "");
    }
    return;
  }
  if (key === KEY_DELETE) {
    if (hasSelection(io)) { replaceSelection(t, io, out, node, ""); return; }
    if (io.caret < v.length) {
      io.anchor = io.caret + 1;
      replaceSelection(t, io, out, node, "");
    }
    return;
  }
}

export function textInput(t: Tree, io: Input, out: Dispatch, s: string): void {
  const focused = findByKey(t, io.focusKey);
  if (focused < 0) return;
  const modal = topModal(t);
  if (modal >= 0 && modalOf(t, focused) !== modal) return;
  const node = t.node(focused);
  if (node.onInput < 0) return;
  replaceSelection(t, io, out, node, s);
}
