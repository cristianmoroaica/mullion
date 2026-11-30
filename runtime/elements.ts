// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The surface that generated code calls into.
//
// TSX lowers to plain calls on these builders. The tree is implicit — set once
// per render pass — because threading it through every element would put it in
// the signature of every component, and the whole point of the dialect is that
// an app author writes markup, not plumbing.

import {
  ALIGN_CENTER, ALIGN_END, ALIGN_START, ALIGN_STRETCH,
  DIR_ROW, JUSTIFY_BETWEEN, JUSTIFY_CENTER, JUSTIFY_END, JUSTIFY_START,
  FIT_CONTAIN, FIT_COVER, FIT_FILL, OVERFLOW_CLIP, OVERFLOW_ELLIPSIS,
  POS_ABSOLUTE, POS_STATIC,
  Style, TAG_BOX, TAG_BUTTON, TAG_CANVAS, TAG_IMAGE, TAG_INPUT, TAG_MODAL, TAG_POPOVER, TAG_VIDEO, TAG_SCROLL, TAG_TEXT,
  TextSpan, Tree, hexColor
} from "./dom.js";
import {
  errorName, imageBytes, imageClose, imageFrames, imageHeight, imageSourceHeight, imageSourceWidth, imageTry,
  imageTryWithin, imageWidth, nowMs,
} from "./native.js";
import { fontScale } from "./fonts.js";
import { Player, loop as mediaLoopPlayer } from "./media.js";
import { Graphics } from "./graphics.js";

let current: Tree = new Tree();

/** Called by the loop before each render pass. */
export function begin(t: Tree): void { current = t; }

/** Builds a Style by running the compiler-generated assignments against a fresh
 *  instance. A thunk rather than an object literal because JSX can appear in any
 *  expression position, so the assignments cannot be hoisted to statements. */
export function styleOf(fn: (s: Style) => void): Style {
  const s = new Style();
  fn(s);
  return s;
}

export function emptyStyle(): Style { return new Style(); }

function attach(id: number, key: string, children: number[]): number {
  const t = current;
  if (key.length > 0) t.node(id).key = key;
  for (let i = 0; i < children.length; i++) t.append(id, children[i]!);
  return id;
}

export function box(style: Style, key: string, children: number[]): number {
  return attach(current.create(TAG_BOX, style), key, children);
}

/** A box that is also a click target. Dispatch keys off the handler rather than
 *  the tag, so this needs nothing from the event layer -- and it is what lets a
 *  row hold a title, a timestamp and a status dot yet still be one thing to
 *  press, which `<button>` cannot express because its child is a single string. */
export function pressable(style: Style, key: string, children: number[],
                          onClick: () => void): number {
  const t = current;
  const id = attach(t.create(TAG_BOX, style), key, children);
  t.onClick(id, onClick);
  return id;
}

export function scroll(style: Style, key: string, children: number[]): number {
  style.clip = true;
  return attach(current.create(TAG_SCROLL, style), key, children);
}

/** A menu or picker floated above everything else, next to the node whose key
 *  is `anchor`. It is out of flow -- the row that holds it keeps its height --
 *  and layout places it against the window rather than its parent, so a scroll
 *  view around it neither clips nor moves it. Whether it is open is the app's
 *  state: render it while open, and close it in `onDismiss`, which the runtime
 *  calls for a press outside it, Escape, or the anchor going away. */
export function popover(style: Style, key: string, anchor: string, place: string, edge: string,
                        children: number[], onDismiss: () => void): number {
  const t = current;
  style.position = POS_ABSOLUTE;
  const id = t.create(TAG_POPOVER, style);
  const n = t.node(id);
  n.anchorKey = anchor;
  n.place = place === "above" ? 1 : 0;
  n.edge = edge === "end" ? 1 : 0;
  attach(id, key, children);
  t.onDismiss(id, onDismiss);
  return id;
}

/** A question that needs an answer before anything else: floated in the
 *  middle of the window at its content size, above everything including
 *  popovers, with `scrim` (a "#rrggbbaa" colour) painted over the rest of
 *  the window. While it is open nothing outside it takes the pointer or the
 *  keyboard. Like a popover it is open while the app renders it, and
 *  `onDismiss` is called for Escape or a press on the scrim. */
export function modal(style: Style, key: string, scrim: string, children: number[],
                      onDismiss: () => void): number {
  const t = current;
  style.position = POS_ABSOLUTE;
  const id = t.create(TAG_MODAL, style);
  t.node(id).scrim = hexColor(scrim);
  attach(id, key, children);
  t.onDismiss(id, onDismiss);
  return id;
}

export function text(style: Style, key: string, value: string): number {
  const t = current;
  const id = t.create(TAG_TEXT, style);
  t.node(id).text = value;
  return attach(id, key, []);
}

/** The spans of a rich text given none. */
export function noSpans(): TextSpan[] { return []; }

/** A text that can be selected, carry coloured spans, report a click on a
 *  span, or answer the secondary button. Kept apart from `text` so a plain
 *  label keeps the cheaper wrap that may drop the spaces it breaks at. */
export function richText(style: Style, key: string, value: string, spans: TextSpan[],
                         selectable: boolean, onSpanClick: ((index: number) => void) | null,
                         onContext: (() => void) | null): number {
  const t = current;
  const id = t.create(TAG_TEXT, style);
  const n = t.node(id);
  n.text = value;
  n.rich = true;
  n.selectable = selectable;
  n.spans = spans;
  for (let i = 0; i < spans.length; i++) {
    n.spanColors.push(hexColor(spans[i]!.color));
    n.spanBackgrounds.push(hexColor(spans[i]!.background));
  }
  attach(id, key, []);
  if (onSpanClick !== null) t.onSpanClick(id, onSpanClick);
  if (onContext !== null) t.onContext(id, onContext);
  return id;
}

/** A box that answers the secondary button, and is a click target too when
 *  `onClick` is given. */
export function contextBox(style: Style, key: string, children: number[],
                           onClick: (() => void) | null, onContext: () => void): number {
  const t = current;
  const id = attach(t.create(TAG_BOX, style), key, children);
  if (onClick !== null) t.onClick(id, onClick);
  t.onContext(id, onContext);
  return id;
}

export function button(style: Style, key: string, label: string, onClick: () => void,
                       disabled: boolean = false): number {
  const t = current;
  const id = t.create(TAG_BUTTON, style);
  t.node(id).text = label;
  attach(id, key, []);
  // A disabled button has no handler at all, so neither a click nor Return
  // (even with focus left on it from before) can reach one, and it is no
  // Tab stop.
  if (disabled) t.node(id).disabled = true;
  else t.onClick(id, onClick);
  return id;
}

/** A box the app draws into: `draw` gets a Graphics in the canvas's own
 *  logical pixels each time it is painted, clipped to the box. `onPointer`
 *  hears the pointer moving over it, at canvas-local coordinates, and once
 *  more with `inside` false when it leaves; `onClick` hears a press and
 *  release on it, at where it was released. The key is what lets the runtime
 *  follow the pointer across renders, so a canvas needs one. */
export function canvas(style: Style, key: string, draw: (g: Graphics) => void,
                       onPointer: ((x: number, y: number, inside: boolean) => void) | null,
                       onClick: ((x: number, y: number) => void) | null): number {
  if (key.length === 0) throw new Error("mullion: <canvas> needs a key");
  const t = current;
  const id = attach(t.create(TAG_CANVAS, style), key, []);
  t.onDraw(id, draw);
  if (onPointer !== null) t.onPointer(id, onPointer);
  if (onClick !== null) t.onCanvasClick(id, onClick);
  return id;
}

export function input(style: Style, key: string, value: string, placeholder: string,
                      onInput: (value: string) => void): number {
  return inputSubmit(style, key, value, placeholder, onInput, null);
}

/** A field whose Return key calls `onSubmit`. Kept apart from `onClick`, which a
 *  mouse click also fires: clicking into the field must never submit it. */
export function inputSubmit(style: Style, key: string, value: string, placeholder: string,
                            onInput: (value: string) => void,
                            onSubmit: (() => void) | null): number {
  const t = current;
  const id = t.create(TAG_INPUT, style);
  // The node's `text` is what gets painted and what backspace edits, so an empty
  // field shows the placeholder while the handler still receives the real value.
  t.node(id).text = value.length === 0 ? placeholder : value;
  t.node(id).value = value;
  attach(id, key, []);
  t.onInput(id, onInput);
  if (onSubmit !== null) t.onSubmit(id, onSubmit);
  return id;
}

// Decoded images are cached by path. An app that shows the same avatar in
// fifty rows decodes and uploads it once; without this an immediate-mode
// painter would re-decode it every single frame.
//
// A picture shown in a box of fixed width and height is kept only as large as
// it takes to cover that box at the window's pixel density: a photo in a small
// tile holds a tile's pixels, and the same photo opened full size is a second
// entry at that size. The cache holds at most a budget of texture bytes
// (MULLION_IMAGE_BUDGET_MB, 64 by default): after each frame, pictures that
// frame did not draw go, least recently drawn first, until it fits again. What
// a frame draws is never dropped, so the budget is a target, not a cap. A
// picture the app handed over with keepImage() cannot be loaded again from a
// path and is never dropped.
class CachedImage {
  src: string = "";
  coverW: number = 0;      // the box it was shrunk to cover, 0 for every pixel
  coverH: number = 0;
  handle: number = -1;
  w: number = 0;           // texture pixels
  h: number = 0;
  bytes: number = 0;
  frames: number = 1;      // more than one: an animation, which plays where drawn
  err: string = "";
  used: number = 0;        // the frame that last drew it
  kept: boolean = false;   // from keepImage: not reloadable, never dropped
}

const cached: CachedImage[] = [];
// The size each picture has, kept after its pixels are dropped so an app that
// lays out by imageStatus() does not see it change while it reloads.
const knownW = new Map<string, number>();
const knownH = new Map<string, number>();
const knownFrames = new Map<string, number>();
let imgWindow = 0;
let imageFrame = 1;
let imageBytesHeld = 0;
function readImageBudget(): number {
  const mb = parseFloat(process.env["MULLION_IMAGE_BUDGET_MB"] ?? "64");
  return (mb >= 0 ? mb : 64) * 1024 * 1024;
}
const imageBudget = readImageBudget();

/** Boxes are rounded up to 32 pixels, so a box a few pixels wider than last
 *  frame finds the picture it already has. */
function coverSide(logical: number): number {
  const px = Math.ceil(logical * fontScale());
  return Math.ceil(px / 32) * 32;
}

/** What became of a `src`: decoded with a size, or failed with a reason. A
 *  path not yet seen by any <image> is neither -- `ready` false and `error`
 *  empty. */
export class ImageStatus {
  ready: boolean = false;
  width: number = 0;
  height: number = 0;
  /** 1 for a still picture; more for one that moves. */
  frames: number = 1;
  error: string = "";
}

export function imageStatus(src: string): ImageStatus {
  const st = new ImageStatus();
  const w = knownW.get(src);
  const h = knownH.get(src);
  if (w !== undefined && h !== undefined) {
    st.ready = true;
    st.width = w;
    st.height = h;
    st.frames = knownFrames.get(src) ?? 1;
    return st;
  }
  for (let i = 0; i < cached.length; i++) {
    if (cached[i]!.src === src && cached[i]!.err.length > 0) st.error = cached[i]!.err;
  }
  return st;
}

/** Texture bytes the picture cache holds now. */
export function imageCacheBytes(): number { return imageBytesHeld; }

/** Pictures the cache holds now, including failed loads. */
export function imageCacheCount(): number { return cached.length; }

function remember(e: CachedImage): void {
  cached.push(e);
  imageBytesHeld += e.bytes;
}

/** After a frame: count it, and drop pictures it did not draw, least recently
 *  drawn first, until the cache is back within its budget. */
export function imageFrameDone(): void {
  const frame = imageFrame;
  imageFrame++;
  if (imageBytesHeld <= imageBudget) return;
  while (imageBytesHeld > imageBudget) {
    let oldest = -1;
    for (let i = 0; i < cached.length; i++) {
      const e = cached[i]!;
      if (e.kept || e.handle <= 0 || e.used >= frame) continue;
      if (oldest < 0 || e.used < cached[oldest]!.used) oldest = i;
    }
    if (oldest < 0) return;
    const e = cached[oldest]!;
    imageClose(e.handle);
    imageBytesHeld -= e.bytes;
    cached.splice(oldest, 1);
  }
}

class ImageError {
  fn: (reason: string) => void;
  reason: string;
  constructor(fn: (reason: string) => void, reason: string) { this.fn = fn; this.reason = reason; }
}

// Handlers fire after the render they were declared in, not during it: an
// onError that sets state is then a plain state change the next frame paints,
// rather than a mutation halfway through building the tree.
const imgErrors: ImageError[] = [];

/** Deliver failed-load handlers queued by this render. Returns whether any ran. */
export function flushImageErrors(): boolean {
  if (imgErrors.length === 0) return false;
  const batch = imgErrors.splice(0, imgErrors.length);
  for (let i = 0; i < batch.length; i++) batch[i]!.fn(batch[i]!.reason);
  return true;
}

/** Show a native image the app already holds, such as a player's `still()`,
 *  wherever `<image src={name}>` names it. The cache owns the image from here
 *  on; a second image under the same name replaces and closes the first. */
export function keepImage(name: string, handle: number): void {
  if (handle <= 0 || name.length === 0) return;
  for (let i = cached.length - 1; i >= 0; i--) {
    const e = cached[i]!;
    if (e.src !== name) continue;
    if (e.handle > 0) imageClose(e.handle);
    imageBytesHeld -= e.bytes;
    cached.splice(i, 1);
  }
  const e = new CachedImage();
  e.src = name;
  e.handle = handle;
  e.w = imageWidth(handle);
  e.h = imageHeight(handle);
  e.bytes = imageBytes(handle);
  e.used = imageFrame;
  e.kept = true;
  knownW.set(name, imageSourceWidth(handle));
  knownH.set(name, imageSourceHeight(handle));
  remember(e);
}

/** The window images are uploaded to. Textures belong to a renderer, so a
 *  second window has to re-upload; the cache is keyed to one window and reset
 *  when that changes rather than silently handing out foreign textures. */
export function useImageWindow(win: number): void {
  if (win === imgWindow) return;
  imgWindow = win;
  cached.splice(0, cached.length);
  imageBytesHeld = 0;
}

/** `src` is a filesystem path. A failed decode yields a box that lays out at
 *  its declared size and paints nothing, so one broken avatar cannot take the
 *  window down mid-frame; `imageStatus(src)` says why, and `<image onError>`
 *  hears about it once, after the render that first tried. */
export function image(style: Style, key: string, src: string): number {
  return imageOnError(style, key, src, null);
}

export function imageOnError(style: Style, key: string, src: string,
                             onError: ((reason: string) => void) | null): number {
  const t = current;
  const id = t.create(TAG_IMAGE, style);
  const n = t.node(id);
  n.text = src;

  // Only a box of fixed size says how many pixels are needed; any other box
  // takes its size from the picture, which then keeps all of them.
  const sized = style.width > 0 && style.height > 0;
  const coverW = sized ? coverSide(style.width) : 0;
  const coverH = sized ? coverSide(style.height) : 0;

  // The smallest picture already held that covers the box: one kept whole,
  // or one shrunk for a box at least this large. A failed load stays failed.
  let found = -1;
  for (let i = 0; i < cached.length; i++) {
    const e = cached[i]!;
    if (e.src !== src) continue;
    if (e.handle <= 0) { found = i; break; }
    const covers = e.coverW === 0 || (sized && e.coverW >= coverW && e.coverH >= coverH);
    if (covers && (found < 0 || e.bytes < cached[found]!.bytes)) found = i;
  }
  if (found < 0 && src.length > 0 && imgWindow > 0) {
    const e = new CachedImage();
    e.src = src;
    e.coverW = coverW;
    e.coverH = coverH;
    const handle = sized ? imageTryWithin(imgWindow, src, coverW, coverH) : imageTry(imgWindow, src);
    if (handle > 0) {
      e.handle = handle;
      e.w = imageWidth(handle);
      e.h = imageHeight(handle);
      e.bytes = imageBytes(handle);
      e.frames = imageFrames(handle);
      // A picture no larger than its box was kept whole and covers any box.
      if (e.w === imageSourceWidth(handle) && e.h === imageSourceHeight(handle)) {
        e.coverW = 0;
        e.coverH = 0;
      }
      knownW.set(src, imageSourceWidth(handle));
      knownH.set(src, imageSourceHeight(handle));
      knownFrames.set(src, e.frames);
    } else {
      e.err = errorName(handle);
      if (onError !== null) imgErrors.push(new ImageError(onError, e.err));
    }
    remember(e);
    found = cached.length - 1;
  }
  if (found >= 0) {
    const e = cached[found]!;
    e.used = imageFrame;
    n.image = e.handle;
    n.imgW = e.w;
    n.imgH = e.h;
  }
  return attach(id, key, []);
}

/** The picture of a `Player` (see media.ts). Sized like an image: with no
 *  width or height given the element takes the frame's own pixel size, and
 *  `fit` decides how a frame fills an imposed one. Before the first frame,
 *  and for audio, it paints only its own background. */
export function video(style: Style, key: string, player: Player): number {
  const t = current;
  const id = t.create(TAG_VIDEO, style);
  const n = t.node(id);
  n.image = player.handle;
  n.imgW = player.width();
  n.imgH = player.height();
  return attach(id, key, []);
}

/** A clip that plays by itself, silent and over and over, as a GIF does: a
 *  `<video src>`. Its player is opened once a paint has drawn it on screen,
 *  so a chat full of GIFs decodes only the ones in view, and shared by every
 *  element showing the same file. A clip off screen for a second has its
 *  player disposed; one no longer built for a second is forgotten. */
class LoopingClip {
  src: string;
  player: Player | null = null;
  builtAt: number = 0;
  shownAt: number = 0;
  constructor(src: string) { this.src = src; }
}
const loopingClips: LoopingClip[] = [];
const LOOP_IDLE_MS = 1000;

export function loopVideo(style: Style, key: string, src: string): number {
  let clip: LoopingClip | null = null;
  for (let i = 0; i < loopingClips.length; i++) {
    if (loopingClips[i]!.src === src) { clip = loopingClips[i]!; break; }
  }
  if (clip === null) {
    clip = new LoopingClip(src);
    loopingClips.push(clip);
  }
  clip.builtAt = nowMs();
  const t = current;
  const id = t.create(TAG_VIDEO, style);
  const n = t.node(id);
  const player = clip.player;
  if (player !== null) {
    n.image = player.handle;
    n.imgW = player.width();
    n.imgH = player.height();
  }
  n.loopSrc = src;
  return attach(id, key, []);
}

/** Clips `<video src>` is decoding now, for leak checks. */
export function loopingClipCount(): number {
  let n = 0;
  for (let i = 0; i < loopingClips.length; i++) {
    if (loopingClips[i]!.player !== null) n++;
  }
  return n;
}

/** After a paint, given the clips it drew on screen: start the ones newly in
 *  view, and let go of those off screen or gone for a while. Returns whether
 *  a player was opened, which the next frame has to show. */
export function loopFrameDone(painted: string[]): boolean {
  const now = nowMs();
  let opened = false;
  for (let i = loopingClips.length - 1; i >= 0; i--) {
    const clip = loopingClips[i]!;
    if (painted.indexOf(clip.src) >= 0) {
      clip.shownAt = now;
      if (clip.player === null) { clip.player = mediaLoopPlayer(clip.src); opened = true; }
    }
    const player = clip.player;
    if (player !== null && now - clip.shownAt >= LOOP_IDLE_MS) {
      player.dispose();
      clip.player = null;
    }
    if (clip.player === null && now - clip.builtAt >= LOOP_IDLE_MS) loopingClips.splice(i, 1);
  }
  return opened;
}

export function positionOf(name: string): number {
  if (name === "absolute") return POS_ABSOLUTE;
  return POS_STATIC;
}

export function overflowOf(name: string): number {
  if (name === "ellipsis") return OVERFLOW_ELLIPSIS;
  return OVERFLOW_CLIP;
}

export function fitOf(name: string): number {
  if (name === "fill") return FIT_FILL;
  if (name === "cover") return FIT_COVER;
  return FIT_CONTAIN;
}

export function spacer(grow: number): number {
  const s = new Style();
  s.grow = grow;
  return current.create(TAG_BOX, s);
}

// Alignment and direction keywords, resolved by the compiler from string
// literals in the dialect so an app never imports the numeric constants.
/** Flattens the compiler's per-child groups into one child list. Each group is
 *  either a single element wrapped by the compiler or a `.map()` result passed
 *  through untouched — which of the two is decided by the type checker. */
export function kids(groups: number[][]): number[] {
  const out: number[] = [];
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i]!;
    for (let j = 0; j < g.length; j++) out.push(g[j]!);
  }
  return out;
}

export function alignOf(name: string): number {
  if (name === "center") return ALIGN_CENTER;
  if (name === "end") return ALIGN_END;
  if (name === "start") return ALIGN_START;
  return ALIGN_STRETCH;
}

export function justifyOf(name: string): number {
  if (name === "center") return JUSTIFY_CENTER;
  if (name === "end") return JUSTIFY_END;
  if (name === "between") return JUSTIFY_BETWEEN;
  return JUSTIFY_START;
}

export function directionOf(row: boolean): number { return row ? DIR_ROW : 0; }
