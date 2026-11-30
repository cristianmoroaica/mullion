// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The element tree.
//
// Hard constraint: scriptc is reference counted, so any cycle in the object graph
// is a leak with no collector to clean it up. Children are therefore stored as
// integer ids into a flat node arena and a node never holds a reference to its
// parent — the arena owns every node exactly once, and `parent` is a number.
// This is also why we do not ship React's fiber tree: it is a cyclic pointer mesh.

import { Graphics } from "./graphics.js";

export const TAG_BOX = 0;
export const TAG_TEXT = 1;
export const TAG_BUTTON = 2;
export const TAG_INPUT = 3;
export const TAG_SCROLL = 4;
export const TAG_SPACER = 5;
export const TAG_IMAGE = 6;
export const TAG_VIDEO = 7;
export const TAG_CANVAS = 8;
export const TAG_POPOVER = 9;
export const TAG_MODAL = 10;

/** Popovers and modals are placed against the window, not where their parent
 *  would put them: hit testing, paint and focus treat each as a boundary, and
 *  no scroll view above one moves what is inside it. */
export function floats(tag: number): boolean { return tag === TAG_POPOVER || tag === TAG_MODAL; }

export const DIR_COLUMN = 0;
export const DIR_ROW = 1;

export const ALIGN_START = 0;
export const ALIGN_CENTER = 1;
export const ALIGN_END = 2;
export const ALIGN_STRETCH = 3;

export const JUSTIFY_START = 0;
export const JUSTIFY_CENTER = 1;
export const JUSTIFY_END = 2;
export const JUSTIFY_BETWEEN = 3;

/** -1 means "size to content"; any other value is a fixed logical pixel size. */
export const AUTO = -1;

/** Out of flow: positioned against the nearest positioned ancestor's padding
 *  box rather than taking a slot in its parent's row or column. */
export const POS_STATIC = 0;
export const POS_ABSOLUTE = 1;

/** What a text that does not wrap shows of a line too long for its box. */
export const OVERFLOW_CLIP = 0;       // as much as the box holds, cut at its edge
export const OVERFLOW_ELLIPSIS = 1;   // what fits with a "\u2026" after it

/** How an image fills the box it was given. */
export const FIT_FILL = 0;      // stretch to the box, ignoring aspect ratio
export const FIT_CONTAIN = 1;   // largest fit inside the box, aspect preserved
export const FIT_COVER = 2;     // smallest cover of the box, cropped, aspect preserved

export class Color {
  r: number; g: number; b: number; a: number;
  constructor(r: number, g: number, b: number, a: number) {
    this.r = r; this.g = g; this.b = b; this.a = a;
  }
}

export function rgb(r: number, g: number, b: number): Color { return new Color(r, g, b, 255); }
export function rgba(r: number, g: number, b: number, a: number): Color { return new Color(r, g, b, a); }
export const TRANSPARENT = new Color(0, 0, 0, 0);

function hexDigit(c: string): number {
  if (c >= "0" && c <= "9") return c.charCodeAt(0) - 48;
  if (c >= "a" && c <= "f") return c.charCodeAt(0) - 87;
  if (c >= "A" && c <= "F") return c.charCodeAt(0) - 55;
  return -1;
}

/** Runtime hex parsing, used only where a colour is computed rather than written
 *  as a literal; literals are folded to `rgb(...)` by the compiler. */
export function hexColor(text: string): Color {
  if (text.length < 4 || text.charAt(0) !== "#") return TRANSPARENT;
  const digits: number[] = [];
  for (let i = 1; i < text.length; i++) {
    const d = hexDigit(text.charAt(i));
    if (d < 0) return TRANSPARENT;
    digits.push(d);
  }
  if (digits.length === 3) {
    return new Color(digits[0]! * 17, digits[1]! * 17, digits[2]! * 17, 255);
  }
  if (digits.length === 6 || digits.length === 8) {
    const r = digits[0]! * 16 + digits[1]!;
    const g = digits[2]! * 16 + digits[3]!;
    const b = digits[4]! * 16 + digits[5]!;
    const a = digits.length === 8 ? digits[6]! * 16 + digits[7]! : 255;
    return new Color(r, g, b, a);
  }
  return TRANSPARENT;
}

export class Style {
  direction: number = DIR_COLUMN;
  width: number = AUTO;
  height: number = AUTO;
  minWidth: number = 0;
  minHeight: number = 0;
  /** For a field: how many lines of its value it shows before it scrolls. A
   *  field with no height of its own grows with its text up to this many. */
  maxLines: number = 1;
  grow: number = 0;
  padTop: number = 0;
  padRight: number = 0;
  padBottom: number = 0;
  padLeft: number = 0;
  gap: number = 0;
  align: number = ALIGN_STRETCH;
  justify: number = JUSTIFY_START;
  background: Color = TRANSPARENT;
  color: Color = new Color(20, 20, 24, 255);
  radius: number = 0;
  borderWidth: number = 0;
  borderColor: Color = TRANSPARENT;
  fontSize: number = 15;
  bold: boolean = false;
  /** False keeps a text on one line: measured at the whole line, it may
   *  shrink to nothing, and what does not fit is clipped or cut with an
   *  ellipsis, as `overflow` says. */
  wrap: boolean = true;
  overflow: number = OVERFLOW_CLIP;
  clip: boolean = false;
  /** For a scroll view: start at the end and stay there as the content grows,
   *  until the user scrolls away from it. */
  followEnd: boolean = false;
  /** For a scroll view: keep the first keyed child on screen in place when
   *  content above it changes height. */
  keepAnchor: boolean = false;

  // --- out-of-flow placement
  position: number = POS_STATIC;
  /** AUTO means "not pinned on this edge". Pinning both edges of an axis sets
   *  the size from the difference, which is how a full-bleed overlay is
   *  written without knowing the container's dimensions. */
  left: number = AUTO;
  top: number = AUTO;
  right: number = AUTO;
  bottom: number = AUTO;
  /** Paint order within a parent. Ties keep document order, so a stable sort
   *  is required -- an unstable one would make sibling order flicker. */
  zIndex: number = 0;

  // --- compositing
  /** 0..1, multiplied into every colour the subtree paints. This is the one
   *  knob animation actually needs; a full transform stack is not. */
  opacity: number = 1;

  // --- images
  fit: number = FIT_CONTAIN;
}

/** A stretch of a text painted in its own colours: a link, an @mention.
 *  `start` and `end` are UTF-16 offsets into the text, `end` exclusive.
 *  `color` and `background` are "#rrggbb" (or "#rrggbbaa"); an empty
 *  `background` paints none. A `clickable` span takes the pointer cursor and
 *  is what the text's `onSpanClick` reports. */
export type TextSpan = {
  start: number;
  end: number;
  color: string;
  background: string;
  underline: boolean;
  clickable: boolean;
};

export class Node {
  tag: number;
  /** Stable identity across re-renders; drives reconciliation and focus. */
  key: string = "";
  text: string = "";
  /** For editable nodes, the real content. `text` is what gets painted, which
   *  for an empty field is the placeholder — editing must not append to that. */
  value: string = "";
  style: Style;
  children: number[] = [];
  /** Arena index of the parent, or -1 for the root. Never an object reference. */
  parent: number = -1;

  // Resolved by layout, consumed by paint and hit testing.
  x: number = 0;
  y: number = 0;
  w: number = 0;
  h: number = 0;
  contentW: number = 0;
  contentH: number = 0;
  scrollY: number = 0;
  /** Wrapped text lines, filled in during measurement so paint never re-wraps. */
  lines: string[] = [];
  /** For a field: the offset into `value` at which each of `lines` begins, so
   *  a caret offset can be placed on a line and a click on a line turned back
   *  into an offset. Empty for every other node. */
  lineStarts: number[] = [];
  /** The width `lines` was wrapped to, or -1 if this node has not been measured. */
  wrapW: number = -1;
  /** The room this node was last measured in this frame, so measuring it again
   *  in the same room is skipped. -1 until it is measured. */
  measuredW: number = -1;
  measuredH: number = -1;

  onClick: number = -1;      // index into Tree.clickHandlers, -1 for none
  /** For a text: wrapped keeping every character, with `lineStarts`, so a
   *  selection, a span and a click can be placed on its lines. Set when it
   *  can be selected or has spans. */
  rich: boolean = false;
  /** A text whose characters the pointer can select and Ctrl+C copy. */
  selectable: boolean = false;
  spans: TextSpan[] = [];
  /** The spans' colours, parsed once when the node is built. */
  spanColors: Color[] = [];
  spanBackgrounds: Color[] = [];
  onSpanClick: number = -1;  // index into Tree.spanHandlers
  onContext: number = -1;    // index into Tree.contextHandlers (secondary button)
  onInput: number = -1;      // index into Tree.inputHandlers
  onSubmit: number = -1;     // index into Tree.submitHandlers (Return in a field)
  onDraw: number = -1;       // index into Tree.drawHandlers (a canvas's drawing)
  onPointer: number = -1;    // index into Tree.pointerHandlers (the pointer over a canvas)
  onCanvasClick: number = -1; // index into Tree.canvasClickHandlers (a click on a canvas)
  focusable: boolean = false;
  /** A disabled button: drawn at half its colours, and a press, hover or
   *  Tab stop for nothing, so a click on it reaches no box around it. */
  disabled: boolean = false;

  /** Native image handle for TAG_IMAGE, -1 before it has been resolved. */
  image: number = -1;
  /** Where the image was drawn after `fit` was applied, so hit testing and
   *  cropping agree with what is on screen. */
  imgX: number = 0;
  imgY: number = 0;
  imgW: number = 0;
  imgH: number = 0;
  /** For a TAG_VIDEO that plays by itself (`<video src>`): its file. Paint
   *  notes it when it is on screen, and only then is its clip decoded. */
  loopSrc: string = "";

  /** For TAG_POPOVER: the key of the node it floats next to, the side and
   *  edge it prefers, and the handler that closes it. `detached` is set by
   *  layout when the anchor is gone or scrolled out of sight; `dismissed`
   *  once the handler has run, so a stale tree cannot fire it twice. */
  anchorKey: string = "";
  place: number = 0;        // 0 below, 1 above
  edge: number = 0;         // 0 start, 1 end
  onDismiss: number = -1;   // index into Tree.dismissHandlers
  detached: boolean = false;
  dismissed: boolean = false;
  /** For TAG_MODAL: what is painted over the whole window beneath it. It
   *  shares `onDismiss` and `dismissed` with the popover. */
  scrim: Color = TRANSPARENT;

  constructor(tag: number, style: Style) {
    this.tag = tag;
    this.style = style;
  }
}

export class Tree {
  nodes: Node[] = [];
  clickHandlers: (() => void)[] = [];
  inputHandlers: ((value: string) => void)[] = [];
  dismissHandlers: (() => void)[] = [];
  submitHandlers: (() => void)[] = [];
  spanHandlers: ((index: number) => void)[] = [];
  contextHandlers: (() => void)[] = [];
  drawHandlers: ((g: Graphics) => void)[] = [];
  pointerHandlers: ((x: number, y: number, inside: boolean) => void)[] = [];
  canvasClickHandlers: ((x: number, y: number) => void)[] = [];
  root: number = -1;

  create(tag: number, style: Style): number {
    const n = new Node(tag, style);
    this.nodes.push(n);
    return this.nodes.length - 1;
  }

  node(id: number): Node {
    const n = this.nodes[id];
    if (n === undefined) throw new Error("mullion: node " + String(id) + " out of range");
    return n;
  }

  append(parent: number, child: number): void {
    this.node(parent).children.push(child);
    this.node(child).parent = parent;
  }

  onClick(id: number, fn: () => void): void {
    this.clickHandlers.push(fn);
    this.node(id).onClick = this.clickHandlers.length - 1;
    this.node(id).focusable = true;
  }

  onInput(id: number, fn: (value: string) => void): void {
    this.inputHandlers.push(fn);
    this.node(id).onInput = this.inputHandlers.length - 1;
    this.node(id).focusable = true;
  }

  onSubmit(id: number, fn: () => void): void {
    this.submitHandlers.push(fn);
    this.node(id).onSubmit = this.submitHandlers.length - 1;
  }

  onSpanClick(id: number, fn: (index: number) => void): void {
    this.spanHandlers.push(fn);
    this.node(id).onSpanClick = this.spanHandlers.length - 1;
  }

  onContext(id: number, fn: () => void): void {
    this.contextHandlers.push(fn);
    this.node(id).onContext = this.contextHandlers.length - 1;
  }

  onDraw(id: number, fn: (g: Graphics) => void): void {
    this.drawHandlers.push(fn);
    this.node(id).onDraw = this.drawHandlers.length - 1;
  }

  onPointer(id: number, fn: (x: number, y: number, inside: boolean) => void): void {
    this.pointerHandlers.push(fn);
    this.node(id).onPointer = this.pointerHandlers.length - 1;
  }

  /** A click on a canvas, at where it landed in the canvas. It makes the
   *  canvas a click target but not a Tab stop. */
  onCanvasClick(id: number, fn: (x: number, y: number) => void): void {
    this.canvasClickHandlers.push(fn);
    this.node(id).onCanvasClick = this.canvasClickHandlers.length - 1;
  }

  onDismiss(id: number, fn: () => void): void {
    this.dismissHandlers.push(fn);
    this.node(id).onDismiss = this.dismissHandlers.length - 1;
  }

  /** Drops every node and handler. The arena is rebuilt from scratch each render
   *  pass, which keeps the whole structure acyclic and makes teardown a no-op. */
  reset(): void {
    this.nodes = [];
    this.clickHandlers = [];
    this.inputHandlers = [];
    this.dismissHandlers = [];
    this.submitHandlers = [];
    this.spanHandlers = [];
    this.contextHandlers = [];
    this.drawHandlers = [];
    this.pointerHandlers = [];
    this.canvasClickHandlers = [];
    this.root = -1;
  }
}
