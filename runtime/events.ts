// Hit testing, hover, focus and dispatch.
//
// Focus is tracked by the node's `key`, not by arena index, because the arena is
// rebuilt from scratch on every render — an index would point at a different
// node one frame later.

import { Node, TAG_INPUT, TAG_POPOVER, TAG_SCROLL, TAG_TEXT, Tree } from "./dom.js";
import { CURSOR_DEFAULT, CURSOR_POINTER, clipboardGet, clipboardSet, setCursor } from "./native.js";
import { width } from "./fonts.js";

export class Input {
  mouseX: number = 0;
  mouseY: number = 0;
  hoverKey: string = "";
  focusKey: string = "";
  pressedKey: string = "";

  // --- text selection, in UTF-16 offsets into the focused node's value.
  /** Where the caret sits. */
  caret: number = 0;
  /** Where the selection was started. Equal to `caret` means no selection, so
   *  the two-field form covers "no selection", "selecting forwards" and
   *  "selecting backwards" without a separate direction flag. */
  anchor: number = 0;
  /** True while a drag is extending the selection. */
  selecting: boolean = false;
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

/** Deepest node containing the point, respecting scroll offsets and clipping. */
export function hitTest(t: Tree, id: number, px: number, py: number, offsetY: number): number {
  const node = t.node(id);
  const y = node.y - offsetY;
  if (px < node.x || px >= node.x + node.w || py < y || py >= y + node.h) return -1;

  const childOffset = node.tag === TAG_SCROLL ? offsetY + node.scrollY : offsetY;
  const kids = node.children;
  // Later siblings paint on top, so search back to front.
  for (let i = kids.length - 1; i >= 0; i--) {
    // A popover is not where its parent put it; hitTop tests it on its own.
    if (t.node(kids[i]!).tag === TAG_POPOVER) continue;
    const hit = hitTest(t, kids[i]!, px, py, childOffset);
    if (hit >= 0) return hit;
  }
  return id;
}

/** Hit test the whole window: open popovers first, the most recent on top,
 *  then the tree beneath them. Nothing under a popover can be reached through
 *  it, which is what makes an open menu safe to click around. */
export function hitTop(t: Tree, px: number, py: number): number {
  if (t.root < 0) return -1;
  for (let i = t.nodes.length - 1; i >= 0; i--) {
    const n = t.nodes[i]!;
    if (n.tag !== TAG_POPOVER || n.dismissed) continue;
    const hit = hitTest(t, i, px, py, 0);
    if (hit >= 0) return hit;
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
    if (t.node(cur).onClick >= 0) return cur;
    // A popover is a boundary: a press inside it never reaches the row it
    // was declared in.
    if (t.node(cur).tag === TAG_POPOVER) return -1;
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
    if (node.tag === TAG_POPOVER) return -1;
    cur = node.parent;
  }
  return -1;
}

function scrollableAncestor(t: Tree, id: number): number {
  let cur = id;
  while (cur >= 0) {
    if (t.node(cur).tag === TAG_SCROLL) return cur;
    if (t.node(cur).tag === TAG_POPOVER) return -1;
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
  const focusTarget = hit >= 0 ? focusableAncestor(t, hit) : -1;
  if (focusTarget < 0) {
    if (io.focusKey.length > 0) { io.focusKey = ""; out.redraw = true; }
    io.pressedKey = "";
    return;
  }
  io.focusKey = t.node(focusTarget).key;

  // Place the caret where the click landed and start a possible drag. Without
  // this the caret could only ever sit at the end of the value, which is what
  // made editing feel append-only.
  if (selectable(t, focusTarget)) {
    const at = caretFromX(t.node(focusTarget), x);
    io.caret = at;
    io.anchor = at;
    io.selecting = true;
  } else {
    io.selecting = false;
  }

  // Press tracking is separate: only click targets can be "held".
  const clickTarget = clickableAncestor(t, hit);
  io.pressedKey = clickTarget >= 0 ? t.node(clickTarget).key : "";
  out.redraw = true;
}

export function mouseUp(t: Tree, io: Input, out: Dispatch, x: number, y: number): void {
  if (t.root < 0 || io.pressedKey.length === 0) { io.pressedKey = ""; return; }
  const hit = hitTop(t, x, y);
  const target = hit >= 0 ? clickableAncestor(t, hit) : -1;
  // A click only fires if press and release land on the same control, which is
  // what every desktop toolkit does and what users expect when they drag off.
  if (target >= 0 && t.node(target).key === io.pressedKey) {
    const h = t.node(target).onClick;
    if (h >= 0) { t.clickHandlers[h]!(); out.redraw = true; }
  }
  io.pressedKey = "";
  io.selecting = false;
  out.redraw = true;
}

export function mouseMove(t: Tree, io: Input, out: Dispatch, x: number, y: number): void {
  io.mouseX = x; io.mouseY = y;
  if (t.root < 0) return;

  if (io.selecting) {
    const focused = findByKey(t, io.focusKey);
    if (focused >= 0 && selectable(t, focused)) {
      const at = caretFromX(t.node(focused), x);
      if (at !== io.caret) { io.caret = at; out.redraw = true; }
      return;
    }
  }
  const hit = hitTop(t, x, y);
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
  const hit = hitTop(t, io.mouseX, io.mouseY);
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

/** Tab and the arrow keys stay inside an open menu and wrap around its ends. */
function focusWithin(t: Tree, io: Input, pop: number, backwards: boolean): void {
  const order = popoverItems(t, pop);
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
  return fired || io.focusKey !== was;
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
  const within = popoverAncestor(t, findByKey(t, io.focusKey));
  if (within >= 0 && (key === KEY_TAB || key === KEY_UP || key === KEY_DOWN)) {
    focusWithin(t, io, within, key === KEY_UP || (key === KEY_TAB && (mods & MOD_SHIFT) !== 0));
    out.redraw = true;
    return;
  }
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
  const v = node.value;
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
  if (key === KEY_HOME) { moveCaret(io, 0, shift); out.redraw = true; return; }
  if (key === KEY_END) { moveCaret(io, v.length, shift); out.redraw = true; return; }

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
  const node = t.node(focused);
  if (node.onInput < 0) return;
  replaceSelection(t, io, out, node, s);
}
