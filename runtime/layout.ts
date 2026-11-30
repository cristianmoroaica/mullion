// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Two-pass layout: measure intrinsic sizes bottom-up, then arrange top-down.
// The model is a deliberate subset of flexbox — one axis per container, grow,
// gap, padding, and cross-axis alignment. Everything a real app needs, nothing
// whose edge cases would take a browser-sized implementation to get right.

import {
  ALIGN_CENTER,
  ALIGN_START,
  POS_ABSOLUTE,
  TAG_IMAGE,
  TAG_VIDEO,
  ALIGN_END,
  ALIGN_STRETCH,
  AUTO,
  DIR_ROW,
  JUSTIFY_BETWEEN,
  JUSTIFY_CENTER,
  JUSTIFY_END,
  OVERFLOW_ELLIPSIS,
  TAG_BUTTON,
  TAG_INPUT,
  TAG_MODAL,
  TAG_POPOVER,
  TAG_SCROLL,
  TAG_TEXT,
  Node,
  Tree,
  floats
} from "./dom.js";
import { ellipsisWidth, lineHeight, width } from "./fonts.js";

/** Split `text` into lines that each fit within `maxW`. Words are the break
 *  opportunity; a single word wider than the line is broken by character. */
let wrapCalls = 0;
let wrapChars = 0;
let wrapLines = 0;
let wrapMeasures = 0;

/** Counters for the wrap pass: calls, characters in, lines out, font measures.
 *  Wrapping dominates layout cost, and the numbers are not guessable. */
export function wrapStats(which: number): number {
  if (which === 0) return wrapCalls;
  if (which === 1) return wrapChars;
  if (which === 2) return wrapLines;
  return wrapMeasures;
}

export function wrap(text: string, size: number, bold: boolean, maxW: number): string[] {
  wrapCalls++;
  wrapChars += text.length;
  const out: string[] = [];
  if (text.length === 0) return out;
  if (maxW <= 0) { out.push(text); return out; }

  const paragraphs = text.split("\n");
  for (let p = 0; p < paragraphs.length; p++) {
    const words = paragraphs[p]!.split(" ");
    let line = "";
    for (let i = 0; i < words.length; i++) {
      const word = words[i]!;
      const candidate = line.length === 0 ? word : line + " " + word;
      wrapMeasures++;
      if (width(size, bold, candidate) <= maxW) {
        line = candidate;
        continue;
      }
      if (line.length > 0) { out.push(line); line = ""; }
      wrapMeasures++;
      if (width(size, bold, word) <= maxW) { line = word; continue; }
      // Word alone overflows: break it by character.
      let chunk = "";
      for (let c = 0; c < word.length; c++) {
        const next = chunk + word.charAt(c);
        wrapMeasures++;
        if (width(size, bold, next) > maxW && chunk.length > 0) {
          out.push(chunk);
          chunk = word.charAt(c);
        } else {
          chunk = next;
        }
      }
      line = chunk;
    }
    out.push(line);
  }
  wrapLines += out.length;
  return out;
}

/** Break a field's value into lines that fit `maxW`, losing no character:
 *  line i is `text` from `starts[i]` up to `starts[i + 1]`, less the newline
 *  that ended it. `wrap` cannot serve a field because it drops the space or
 *  newline it breaks at, and a caret has to be able to stand on either side of
 *  every character. A space a line breaks at stays on the end of that line,
 *  where it is not seen. `starts` is filled in step with the returned lines. */
export function wrapField(text: string, size: number, bold: boolean, maxW: number,
                          starts: number[]): string[] {
  wrapCalls++;
  wrapChars += text.length;
  const out: string[] = [];
  let pStart = 0;
  while (true) {
    const nl = text.indexOf("\n", pStart);
    const pEnd = nl < 0 ? text.length : nl;
    let ls = pStart;
    while (true) {
      wrapMeasures++;
      if (maxW <= 0 || width(size, bold, text.substring(ls, pEnd)) <= maxW) {
        starts.push(ls);
        out.push(text.substring(ls, pEnd));
        break;
      }
      // The furthest space the line can end at.
      let end = ls;
      let from = ls;
      while (true) {
        const sp = text.indexOf(" ", from);
        if (sp < 0 || sp >= pEnd) break;
        wrapMeasures++;
        if (width(size, bold, text.substring(ls, sp)) > maxW) break;
        end = sp + 1;
        from = sp + 1;
      }
      if (end === ls) {
        // The first word alone is too wide: break inside it.
        end = ls + 1;
        while (end < pEnd) {
          wrapMeasures++;
          if (width(size, bold, text.substring(ls, end + 1)) > maxW) break;
          end++;
        }
      }
      starts.push(ls);
      out.push(text.substring(ls, end));
      ls = end;
      // Only spaces were left over; they hang on the line just made.
      if (ls >= pEnd) break;
    }
    if (nl < 0) break;
    pStart = nl + 1;
  }
  wrapLines += out.length;
  return out;
}

/** How many lines a field shows: all of them up to its `maxLines`. */
export function fieldRows(n: Node): number {
  const max = n.style.maxLines > 1 ? n.style.maxLines : 1;
  return n.lines.length > max ? max : (n.lines.length === 0 ? 1 : n.lines.length);
}

/** A field is wrapped afresh every time: its text is short and changes with
 *  every key, and its lines carry offsets the reuse cache does not hold. */
function measureField(n: Node, innerAvailW: number): void {
  const s = n.style;
  const starts: number[] = [];
  let lines: string[];
  if (n.value.length === 0) {
    // The placeholder is a hint, not content: it gets one line and never
    // makes the field taller.
    const hint = wrap(n.text, s.fontSize, s.bold, innerAvailW);
    lines = [hint.length === 0 ? "" : hint[0]!];
    starts.push(0);
  } else {
    lines = wrapField(n.value, s.fontSize, s.bold, innerAvailW, starts);
  }
  let widest = 0;
  for (let i = 0; i < lines.length; i++) {
    const w = width(s.fontSize, s.bold, lines[i]!);
    if (w > widest) widest = w;
  }
  n.wrapW = innerAvailW;
  n.lines = lines;
  n.lineStarts = starts;
  n.contentW = widest;
  n.contentH = lineHeight(s.fontSize, s.bold) * fieldRows(n);
}

// Wrapped text, kept across frames.
//
// Wrapping is by far the most expensive thing layout does: it measures a
// growing candidate string once per word, through the font. Almost none of the
// text in a window changes between frames -- a click on a sidebar row leaves
// every message exactly as it was -- so each wrap is kept, by its text, font
// and width, and a later frame that asks for the same takes it.
//
// It is keyed by width as well as text because one node is measured at several
// widths in a frame: a row measures its children against its whole width to
// find their basis, then again at the width each actually got, and rows nest.
// An earlier cache kept two widths per node, found by the node's place in the
// previous tree; a chat of 180 messages needed more than two, so nearly every
// text was wrapped again on every frame, about 30 ms of a 37 ms frame.
//
// Entries live in two generations. Every lookup moves its entry into the
// current one, and when that has grown past WRAP_CACHE at the start of a
// layout it becomes the previous one and the older is dropped, so what the
// window still shows is kept and what it no longer shows ages out.
class Wrapped {
  /** Where each line starts in the text; filled only for a rich text. */
  starts: number[] = [];
  constructor(public lines: string[], public width: number, public height: number) {}
}
const WRAP_CACHE = 8192;
let wrapsNow = new Map<string, Wrapped>();
let wrapsBefore = new Map<string, Wrapped>();
// The narrowest a text can be: its widest unbreakable run, up to LONG_RUN_EM
// font sizes. Asked only on the shrink path, but there for every bubble of a
// chat, word by word.
let narrowNow = new Map<string, number>();
let narrowBefore = new Map<string, number>();
// Where a line that does not wrap is cut for its ellipsis, by text, font and
// width: a binary search through the font, asked on every paint.
let cutsNow = new Map<string, number>();
let cutsBefore = new Map<string, number>();

function fontKey(size: number, bold: boolean): string {
  return String(size) + (bold ? "b" : "r");
}

function wrapped(text: string, size: number, bold: boolean, maxW: number): Wrapped {
  const key = fontKey(size, bold) + String(maxW) + "\u0001" + text;
  const now = wrapsNow.get(key);
  if (now !== undefined) return now;
  let found = wrapsBefore.get(key);
  if (found === undefined) {
    const lines = wrap(text, size, bold, maxW);
    let widest = 0;
    for (let i = 0; i < lines.length; i++) {
      const w = width(size, bold, lines[i]!);
      if (w > widest) widest = w;
    }
    found = new Wrapped(lines, widest, lineHeight(size, bold) * (lines.length === 0 ? 1 : lines.length));
  }
  wrapsNow.set(key, found);
  return found;
}

/** A rich text's wrap: every character kept, each line's start beside it.
 *  Cached like `wrapped`, under its own keys. A space a line breaks at hangs
 *  on the end of that line, so widths are of the line without it. */
function wrappedKeeping(text: string, size: number, bold: boolean, maxW: number): Wrapped {
  const key = fontKey(size, bold) + String(maxW) + "\u0002" + text;
  const now = wrapsNow.get(key);
  if (now !== undefined) return now;
  let found = wrapsBefore.get(key);
  if (found === undefined) {
    const starts: number[] = [];
    const lines = text.length === 0 ? [] : wrapField(text, size, bold, maxW, starts);
    let widest = 0;
    for (let i = 0; i < lines.length; i++) {
      const w = width(size, bold, trimEnd(lines[i]!));
      if (w > widest) widest = w;
    }
    found = new Wrapped(lines, widest, lineHeight(size, bold) * (lines.length === 0 ? 1 : lines.length));
    found.starts = starts;
  }
  wrapsNow.set(key, found);
  return found;
}

/** `line` without the spaces a wrap left hanging on its end. */
export function trimEnd(line: string): string {
  let end = line.length;
  while (end > 0 && line.charAt(end - 1) === " ") end--;
  return end === line.length ? line : line.substring(0, end);
}

/** Where line `i` of a text or a field starts, across its box: its `align`
 *  moves it right of the padding by what the line leaves free. */
export function lineLeft(n: Node, i: number): number {
  const s = n.style;
  const left = n.x + s.padLeft;
  if (n.tag === TAG_INPUT || s.align === ALIGN_START || s.align === ALIGN_STRETCH) return left;
  const line = n.rich ? trimEnd(n.lines[i]!) : n.lines[i]!;
  const free = n.w - s.padLeft - s.padRight - shownWidth(n, line);
  if (s.align === ALIGN_CENTER) return left + Math.floor(free / 2);
  if (s.align === ALIGN_END) return left + free;
  return left;
}

/** For a line of `n`: how many UTF-16 units of it are shown before an
 *  ellipsis, -1 when it is shown whole, -2 when not even the ellipsis fits
 *  and nothing is. Only a text that does not wrap and asks for an ellipsis
 *  is ever cut. */
export function shownCut(n: Node, line: string): number {
  const s = n.style;
  if (s.wrap || s.overflow !== OVERFLOW_ELLIPSIS || n.tag === TAG_INPUT) return -1;
  return ellipsisCut(line, s.fontSize, s.bold, n.w - s.padLeft - s.padRight);
}

/** How wide a line of `n` is drawn, its ellipsis included. */
export function shownWidth(n: Node, line: string): number {
  const s = n.style;
  const cut = shownCut(n, line);
  if (cut === -1) return width(s.fontSize, s.bold, line);
  if (cut === -2) return 0;
  return width(s.fontSize, s.bold, line.substring(0, cut)) + ellipsisWidth(s.fontSize, s.bold);
}

/** Whether a line may end before UTF-16 unit `i` of `text` without cutting a
 *  character in half. Graphemes are not tracked in full: this keeps a
 *  surrogate pair, a base letter and the combining marks after it, a variation
 *  selector, a skin tone and a zero width joiner's two sides together, which
 *  covers decomposed Romanian letters and the common emoji sequences. A flag
 *  (two regional indicators) can still be cut between its halves. */
function cutsCleanly(text: string, i: number): boolean {
  if (i <= 0 || i >= text.length) return true;
  const before = text.charCodeAt(i - 1);
  const after = text.charCodeAt(i);
  if (before >= 0xd800 && before <= 0xdbff) return false;
  if (before === 0x200d || after === 0x200d) return false;
  if ((after >= 0x0300 && after <= 0x036f) || (after >= 0x1ab0 && after <= 0x1aff) ||
      (after >= 0x1dc0 && after <= 0x1dff) || (after >= 0x20d0 && after <= 0x20ff) ||
      (after >= 0xfe00 && after <= 0xfe0f) || (after >= 0xfe20 && after <= 0xfe2f)) return false;
  // A skin tone modifier, U+1F3FB..U+1F3FF, is the pair D83C DFFB..DFFF.
  if (after === 0xd83c && i + 1 < text.length) {
    const low = text.charCodeAt(i + 1);
    if (low >= 0xdffb && low <= 0xdfff) return false;
  }
  return true;
}

/** How many UTF-16 units of `text` fit in `maxW` with an ellipsis after them:
 *  -1 when the whole text fits and needs none, -2 when not even the ellipsis
 *  fits. The cut is at a character boundary (see `cutsCleanly`), with any
 *  spaces before it dropped so the ellipsis follows the last word. */
export function ellipsisCut(text: string, size: number, bold: boolean, maxW: number): number {
  const key = fontKey(size, bold) + String(maxW) + "\u0004" + text;
  const now = cutsNow.get(key);
  if (now !== undefined) return now;
  let found = cutsBefore.get(key);
  if (found === undefined) {
    if (width(size, bold, text) <= maxW) {
      found = -1;
    } else {
      const room = maxW - ellipsisWidth(size, bold);
      if (room < 0) {
        found = -2;
      } else {
        // The boundaries a line may end at, then the furthest whose prefix fits.
        const ends: number[] = [];
        for (let i = 1; i < text.length; i++) {
          if (cutsCleanly(text, i)) ends.push(i);
        }
        let lo = -1;
        let hi = ends.length;
        while (hi - lo > 1) {
          const mid = Math.floor((lo + hi) / 2);
          if (width(size, bold, text.substring(0, ends[mid]!)) <= room) lo = mid;
          else hi = mid;
        }
        let cut = lo < 0 ? 0 : ends[lo]!;
        while (cut > 0 && text.charAt(cut - 1) === " ") cut--;
        found = cut;
      }
    }
  }
  cutsNow.set(key, found);
  return found;
}

/** `text` as one line: a line break shows as a space, so every offset into
 *  the text still names the same character. */
function oneLine(text: string): string {
  return text.indexOf("\n") < 0 ? text : text.split("\n").join(" ");
}

// A run longer than this many font sizes is not a word but a link, a hash or a
// code, and `wrap` breaks it inside anyway when its line is too narrow; held
// whole, one pasted link would make its message, and every row beside it,
// wider than the window. Real words stay under it, so they never break.
const LONG_RUN_EM = 16;

function narrowest(text: string, size: number, bold: boolean): number {
  const key = fontKey(size, bold) + "\u0001" + text;
  const now = narrowNow.get(key);
  if (now !== undefined) return now;
  let found = narrowBefore.get(key);
  if (found === undefined) {
    // The widest run with no break opportunity inside it. Scanning for the
    // runs directly avoids materialising a wrap at width 1, which would
    // allocate one string per word and keep them all alive at once.
    let widest = 0;
    let start = 0;
    for (let i = 0; i <= text.length; i++) {
      const c = i < text.length ? text.charAt(i) : " ";
      if (c !== " " && c !== "\n" && c !== "\t") continue;
      if (i > start) {
        const w = width(size, bold, text.substring(start, i));
        if (w > widest) widest = w;
      }
      start = i + 1;
    }
    found = Math.min(widest, LONG_RUN_EM * size);
  }
  narrowNow.set(key, found);
  return found;
}

/** Start a new generation once the current one has grown past its bound. */
function ageTextCaches(): void {
  if (wrapsNow.size > WRAP_CACHE) { wrapsBefore = wrapsNow; wrapsNow = new Map<string, Wrapped>(); }
  if (narrowNow.size > WRAP_CACHE) { narrowBefore = narrowNow; narrowNow = new Map<string, number>(); }
  if (cutsNow.size > WRAP_CACHE) { cutsBefore = cutsNow; cutsNow = new Map<string, number>(); }
}

/** The width a child asks of its parent before anything is shrunk or grown:
 *  its declared width, or its content and padding, and never less than its
 *  `minWidth`. The parent measures its children with this and places them
 *  with it too; when the two differed, a box held open by its minimum was
 *  placed at the minimum but counted at its content, and whatever came after
 *  its parent was drawn over it. */
function askedW(kn: Node): number {
  const ks = kn.style;
  const w = ks.width === AUTO ? kn.contentW + ks.padLeft + ks.padRight : ks.width;
  return w < ks.minWidth ? ks.minWidth : w;
}

/** The height a child asks of its parent; see `askedW`. */
function askedH(kn: Node): number {
  const ks = kn.style;
  const h = ks.height === AUTO ? kn.contentH + ks.padTop + ks.padBottom : ks.height;
  return h < ks.minHeight ? ks.minHeight : h;
}

/** Bottom-up pass. `availW` is the width the node may occupy, used for wrapping. */
export function measure(t: Tree, id: number, availW: number, availH: number,
                        given: boolean = false): void {
  const n = t.node(id);
  const s = n.style;
  // A declared width is what the box is measured at, unless its row already
  // knows the width it gets (`given`): `grow` can widen a box past its
  // declared width, and `width: 0, grow: 1` is the usual way to ask for
  // whatever is left. Measured at 0, the text in such a box wraps a word to a
  // line, and every height above it is wrong.
  const outerW = s.width === AUTO || given ? availW : s.width;
  const innerAvailW = outerW - s.padLeft - s.padRight;
  const innerAvailH = (s.height === AUTO ? availH : s.height) - s.padTop - s.padBottom;

  if (n.tag === TAG_INPUT) { measureField(n, innerAvailW); return; }
  // A subtree's measurement depends only on it and the room it is given, so
  // one measured last at this size already holds the answer. Rows measure
  // their children once to find their basis and again at the width they got,
  // and when the two agree this saves walking the whole subtree twice.
  if (n.measuredW === outerW && n.measuredH === availH) return;
  n.measuredW = outerW;
  n.measuredH = availH;
  if (n.tag === TAG_TEXT || n.tag === TAG_BUTTON) {
    // A text that does not wrap is one line at any width: wrapped at 0, which
    // breaks nowhere, it is measured at its whole length.
    const text = s.wrap ? n.text : oneLine(n.text);
    const wrapAt = s.wrap ? innerAvailW : 0;
    const found = n.rich ? wrappedKeeping(text, s.fontSize, s.bold, wrapAt)
                         : wrapped(text, s.fontSize, s.bold, wrapAt);
    n.wrapW = innerAvailW;
    n.lines = found.lines;
    n.lineStarts = found.starts;
    n.contentW = found.width;
    n.contentH = found.height;
    return;
  }

  if (n.tag === TAG_IMAGE || n.tag === TAG_VIDEO) {
    // An image's intrinsic size is its pixel size. A box with no width or
    // height given therefore takes the picture's own dimensions, and `fit`
    // only starts mattering once a size is imposed on it.
    n.contentW = n.imgW;
    n.contentH = n.imgH;
    return;
  }

  let mainSum = 0;
  let crossMax = 0;
  let inFlow = 0;
  const kids = n.children;
  for (let i = 0; i < kids.length; i++) {
    const kid = kids[i]!;
    measure(t, kid, innerAvailW, innerAvailH);
    const kn = t.node(kid);
    const ks = kn.style;
    // Out-of-flow children are measured -- they still need intrinsic sizes --
    // but they contribute nothing to their parent's content size.
    if (ks.position === POS_ABSOLUTE) continue;
    inFlow++;
    const kw = askedW(kn);
    const kh = askedH(kn);
    if (s.direction === DIR_ROW) {
      mainSum += kw;
      if (kh > crossMax) crossMax = kh;
    } else {
      mainSum += kh;
      if (kw > crossMax) crossMax = kw;
    }
  }
  if (inFlow > 1) mainSum += s.gap * (inFlow - 1);
  if (s.direction === DIR_ROW) {
    const resizedH = rowResizedHeight(t, n, innerAvailW, innerAvailH);
    if (resizedH >= 0) crossMax = resizedH;
  }

  if (s.direction === DIR_ROW) {
    n.contentW = mainSum; n.contentH = crossMax;
  } else {
    n.contentW = crossMax; n.contentH = mainSum;
  }
}

/** The row's height once every child the row resizes is measured again at the
 *  width the row will give it; -1 if it resizes none.
 *
 *  A row's children are first measured against the row's whole width, and a
 *  row's height comes from that. A child that ends up narrower -- a message's
 *  text beside its avatar, a field beside its buttons -- wraps to more lines
 *  than that first measure counted, and without this its last lines spill
 *  over whatever comes below the row. A child with a declared width that the
 *  row grows (or a clipping one it shrinks) is measured again too; it may get
 *  shorter, so the height is taken over all the children afterwards rather
 *  than only raised. The second measure is at the width the child is arranged
 *  at, so arrange finds it already done. */
function rowResizedHeight(t: Tree, n: Node, innerAvailW: number, innerAvailH: number): number {
  const all = n.children;
  const kids: number[] = [];
  for (let i = 0; i < all.length; i++) {
    if (t.node(all[i]!).style.position !== POS_ABSOLUTE) kids.push(all[i]!);
  }
  if (kids.length < 2 && (kids.length === 0 || t.node(kids[0]!).style.width === AUTO)) return -1;
  const sizes = mainSizes(t, n, kids, true, innerAvailW);
  let resized = false;
  for (let i = 0; i < kids.length; i++) {
    const kn = t.node(kids[i]!);
    const ks = kn.style;
    if (ks.width !== AUTO) {
      if (sizes[i]! === ks.width) continue;
      measure(t, kids[i]!, sizes[i]!, innerAvailH, true);
      resized = true;
      continue;
    }
    if (sizes[i]! >= innerAvailW) continue;
    // Content that already fits the narrower width wraps exactly as before.
    if (kn.contentW + ks.padLeft + ks.padRight <= sizes[i]!) continue;
    measure(t, kids[i]!, sizes[i]!, innerAvailH);
    resized = true;
  }
  if (!resized) return -1;
  let tallest = 0;
  for (let i = 0; i < kids.length; i++) {
    const kh = askedH(t.node(kids[i]!));
    if (kh > tallest) tallest = kh;
  }
  return tallest;
}

/** The narrowest this subtree can be without its text overflowing: CSS's
 *  min-content, and the floor a flex item may shrink to.
 *
 *  It is computed here rather than in `measure` because it is expensive and
 *  almost never needed. Finding it means measuring every unbreakable run in
 *  every string, and a thread of chat messages holds hundreds of thousands of
 *  them; doing that on every measure pass cost this window four seconds and
 *  half a gigabyte. Only the shrink path asks, and only when children actually
 *  overflow their row, which for a layout built from `grow` never happens. */
export function minContentW(t: Tree, id: number): number {
  const n = t.node(id);
  const s = n.style;

  if (n.tag === TAG_TEXT || n.tag === TAG_BUTTON || n.tag === TAG_INPUT) {
    // A text that does not wrap gives way entirely: what does not fit is
    // clipped or cut with an ellipsis, never pushed past its row.
    if (!s.wrap && n.tag !== TAG_INPUT) return 0;
    // The widest run with no break opportunity inside it. Scanning for the runs
    // directly avoids materialising a wrap at width 1, which would allocate one
    // string per word and keep them all alive at once.
    return narrowest(n.text, s.fontSize, s.bold);
  }

  if (n.tag === TAG_IMAGE || n.tag === TAG_VIDEO) return n.imgW;

  let minMain = 0;
  let minCross = 0;
  let inFlow = 0;
  const kids2 = n.children;
  for (let i = 0; i < kids2.length; i++) {
    const kn = t.node(kids2[i]!);
    const ks = kn.style;
    if (ks.position === POS_ABSOLUTE) continue;
    inFlow++;
    // A declared width is not shrinkable, so it is its own minimum; nor is
    // anything below `minWidth`.
    let kmin = ks.width === AUTO
      ? minContentW(t, kids2[i]!) + ks.padLeft + ks.padRight
      : ks.width;
    if (kmin < ks.minWidth) kmin = ks.minWidth;
    if (s.direction === DIR_ROW) minMain += kmin;
    else if (kmin > minCross) minCross = kmin;
  }
  if (s.direction === DIR_ROW) {
    if (inFlow > 1) minMain += s.gap * (inFlow - 1);
    return minMain;
  }
  return minCross;
}

/** The shortest this subtree can be without hiding anything that cannot scroll.
 *
 *  A clipping box counts as nothing: it is a viewport, and shrinking it is what
 *  gives it something to scroll. Everything else contributes what it measured,
 *  so a header and a toolbar keep their height while the list between them
 *  gives way. Like `minContentW`, this is only asked for on the shrink path. */
export function minContentH(t: Tree, id: number): number {
  const n = t.node(id);
  const s = n.style;
  if (n.tag === TAG_SCROLL || s.clip) return 0;
  if (s.height !== AUTO) return s.height;
  if (n.children.length === 0) return n.contentH;

  let sum = 0;
  let max = 0;
  let inFlow = 0;
  for (let i = 0; i < n.children.length; i++) {
    const kid = n.children[i]!;
    const ks = t.node(kid).style;
    if (ks.position === POS_ABSOLUTE) continue;
    inFlow++;
    let km = ks.height === AUTO
      ? minContentH(t, kid) + ks.padTop + ks.padBottom
      : ks.height;
    if (km < ks.minHeight) km = ks.minHeight;
    sum += km;
    if (km > max) max = km;
  }
  if (s.direction === DIR_ROW) return max;
  if (inFlow > 1) sum += s.gap * (inFlow - 1);
  return sum;
}

/** What `mainSizes` left over along the main axis: positive when the children
 *  do not fill it, which `justify` then places. */
let mainFree = 0;

/** The size each in-flow child gets along its container's main axis: its own
 *  size, shrunk if the children overflow, then grown by `grow` into what is
 *  left. Shared by `arrange`, which places children with it, and by `measure`,
 *  which needs a field's final width to know how tall the field will be. */
function mainSizes(t: Tree, n: Node, kids: number[], row: boolean, innerMain: number): number[] {
  const s = n.style;
  // Base sizes along the main axis, then distribute the slack by `grow`.
  const base: number[] = [];
  let used = 0;
  let growTotal = 0;
  for (let i = 0; i < kids.length; i++) {
    const kn = t.node(kids[i]!);
    const ks = kn.style;
    const b = row ? askedW(kn) : askedH(kn);
    base.push(b);
    used += b;
    growTotal += ks.grow;
  }
  const gaps = s.gap * (kids.length - 1);
  let free = innerMain - used - gaps;

  // A scroll container is the one place overflow is not a problem to solve: its
  // children keep their natural size along the scroll axis and the viewport
  // moves over them. Shrinking them instead is what made a list of ninety-nine
  // threads render as ninety-nine rows squeezed on top of each other.
  if (free < 0 && n.tag !== TAG_SCROLL) {
    // Children want more room than there is. Shrink them proportionally to their
    // base size, never below their declared minimum. Without this a container
    // whose content overflows is laid out at its content size, which silently
    // defeats clipping and makes a scroll container unscrollable: its height
    // equals its content height, so the overflow is always zero.
    let deficit = -free;
    // Two passes. In the first, a clipping box with a set size keeps it, so an
    // unsized list gives way before a strip of tiles 112 high under it: shrunk
    // in proportion, the strip lost nearly all of its height to a long chat.
    // Only what is still over is taken from such boxes in the second pass.
    for (let pass = 0; pass < 2 && deficit > 0; pass++) {
      const room: number[] = [];
      let shrinkable = 0;
      for (let i = 0; i < kids.length; i++) {
        const kn = t.node(kids[i]!);
        const ks = kn.style;
        const declared = row ? ks.minWidth : ks.minHeight;
        // CSS calls this `min-height: auto`: an item will not shrink below its own
        // content unless it is something that clips. Without it, squeezing a long
        // list flattens the header and the toolbar along with it, because every
        // sibling looks equally shrinkable.
        const clips = kn.tag === TAG_SCROLL || ks.clip;
        const fixed = row ? ks.width : ks.height;
        // Along a row the floor is min-content: text is allowed to re-wrap
        // narrower rather than force the row to overflow. Along a column the
        // floor is the height of the parts that cannot give way, which is not the
        // same as the whole content height: a pane holding a header, a scrolling
        // list and a composer must be able to shrink, because the list inside it
        // can. Using the content height instead is the mistake CSS makes people
        // fix by hand with `min-height: 0`, and here it pushed the composer off
        // the bottom of the window whenever a thread was long enough.
        const content = row ? minContentW(t, kids[i]!) + ks.padLeft + ks.padRight
                            : minContentH(t, kids[i]!) + ks.padTop + ks.padBottom;
        let min = declared;
        if (clips) {
          // A clipping box is allowed to shrink to nothing: that is what makes it
          // a viewport rather than a wrapper, and it is the only child that should
          // absorb an overflowing list. One with a set size only once those
          // without one have given all they can.
          if (pass === 0 && fixed !== AUTO) min = base[i]!;
        } else if (fixed !== AUTO) {
          // An explicit size is a promise. CSS would shrink it anyway and make you
          // write flex-shrink: 0; here `height: 40` simply means 40.
          min = base[i]!;
        } else if (content > min) {
          min = content;
        }
        if (min > base[i]!) min = base[i]!;
        const r = base[i]! - min;
        room.push(r > 0 ? r : 0);
        shrinkable += r > 0 ? r : 0;
      }
      if (shrinkable > 0) {
        const wanted = deficit < shrinkable ? deficit : shrinkable;
        let taken = 0;
        for (let i = 0; i < kids.length; i++) {
          if (room[i]! === 0) continue;
          let share = Math.floor(wanted * room[i]! / shrinkable);
          if (share > room[i]!) share = room[i]!;
          base[i] = base[i]! - share;
          room[i] = room[i]! - share;
          taken += share;
        }
        // Integer division leaves a few pixels behind; hand them to whoever still
        // has room rather than letting the row overflow by a rounding error.
        for (let i = 0; i < kids.length && taken < wanted; i++) {
          const extra = wanted - taken;
          const give = extra < room[i]! ? extra : room[i]!;
          base[i] = base[i]! - give;
          room[i] = room[i]! - give;
          taken += give;
        }
        deficit -= taken;
      }
    }
    free = -deficit;
  }

  if (growTotal > 0 && free > 0) {
    let handed = 0;
    for (let i = 0; i < kids.length; i++) {
      const g = t.node(kids[i]!).style.grow;
      if (g === 0) continue;
      // Last grower absorbs the rounding remainder so rows fill exactly.
      const share = i === kids.length - 1 ? free - handed : Math.floor(free * g / growTotal);
      base[i] = base[i]! + share;
      handed += share;
    }
    free = 0;
  }

  mainFree = free;
  return base;
}

/** Top-down pass. Assigns the final rect of every node in the subtree. */
export function arrange(t: Tree, id: number, x: number, y: number, w: number, h: number): void {
  const n = t.node(id);
  const s = n.style;
  n.x = x; n.y = y; n.w = w; n.h = h;

  const all = n.children;
  const kids: number[] = [];
  let hasAbsolute = false;
  for (let i = 0; i < all.length; i++) {
    if (t.node(all[i]!).style.position === POS_ABSOLUTE) { hasAbsolute = true; continue; }
    kids.push(all[i]!);
  }
  if (kids.length === 0 && !hasAbsolute) return;

  const innerX = x + s.padLeft;
  const innerY = y + s.padTop;
  const innerW = w - s.padLeft - s.padRight;
  const innerH = h - s.padTop - s.padBottom;
  const row = s.direction === DIR_ROW;
  const innerMain = row ? innerW : innerH;
  const innerCross = row ? innerH : innerW;

  const base = mainSizes(t, n, kids, row, innerMain);
  const free = mainFree;

  if (row) {
    // Children were measured against the container's whole inner width, because
    // `grow` is not resolved until here. A text run that wrapped at that width
    // and then landed in a narrower column would be cut off at the column edge,
    // so re-measure every auto-width child against the width it actually got.
    // Columns need no equivalent: a stretched column child is already as wide as
    // the width it was measured with.
    // A child with a declared width is measured again only when the row gave
    // it another one (grown, or a clipping box shrunk).
    for (let i = 0; i < kids.length; i++) {
      const kn = t.node(kids[i]!);
      if (kn.style.width === AUTO) measure(t, kids[i]!, base[i]!, innerCross);
      else if (base[i]! !== kn.style.width) measure(t, kids[i]!, base[i]!, innerCross, true);
    }
  }

  let cursor = row ? innerX : innerY;
  let between = 0;
  if (kids.length === 0) { placeAbsolute(t, n, innerX, innerY, innerW, innerH); return; }
  if (free > 0) {
    if (s.justify === JUSTIFY_CENTER) cursor += Math.floor(free / 2);
    else if (s.justify === JUSTIFY_END) cursor += free;
    else if (s.justify === JUSTIFY_BETWEEN && kids.length > 1) between = Math.floor(free / (kids.length - 1));
  }

  for (let i = 0; i < kids.length; i++) {
    const kid = kids[i]!;
    const kn = t.node(kid);
    const ks = kn.style;
    const mainSize = base[i]!;

    let crossSize: number;
    const fixedCross = row ? ks.height : ks.width;
    if (fixedCross !== AUTO) crossSize = fixedCross;
    else if (s.align === ALIGN_STRETCH) crossSize = innerCross;
    else crossSize = row ? kn.contentH + ks.padTop + ks.padBottom
                         : kn.contentW + ks.padLeft + ks.padRight;
    // A minimum holds across the axis too, as the parent was measured with it.
    const minCross = row ? ks.minHeight : ks.minWidth;
    if (crossSize < minCross) crossSize = minCross;
    if (crossSize > innerCross) crossSize = innerCross;

    let crossPos = row ? innerY : innerX;
    if (s.align === ALIGN_CENTER) crossPos += Math.floor((innerCross - crossSize) / 2);
    else if (s.align === ALIGN_END) crossPos += innerCross - crossSize;

    if (row) arrange(t, kid, cursor, crossPos, mainSize, crossSize);
    else arrange(t, kid, crossPos, cursor, crossSize, mainSize);

    cursor += mainSize + s.gap + between;
  }

  if (hasAbsolute) placeAbsolute(t, n, innerX, innerY, innerW, innerH);

  // A scroll container remembers how far its content overflows so the wheel
  // handler can clamp without a second layout pass.
  if (n.tag === TAG_SCROLL) {
    const overflow = (row ? n.contentW : n.contentH) - innerMain;
    if (n.scrollY > overflow) n.scrollY = overflow > 0 ? overflow : 0;
    if (n.scrollY < 0) n.scrollY = 0;
  }
}

/** Resolve every absolutely-positioned child of `n` against its padding box.
 *
 *  Pinning one edge places the box; pinning both edges of an axis *sizes* it
 *  from the gap between them, which is how an overlay spans its container
 *  without being told the container's dimensions. An explicit width or height
 *  always wins over a second pin, matching the flow layout's rule that a
 *  declared size is honoured. */
function placeAbsolute(t: Tree, n: Node, innerX: number, innerY: number,
                       innerW: number, innerH: number): void {
  const all = n.children;
  for (let i = 0; i < all.length; i++) {
    const kid = all[i]!;
    const kn = t.node(kid);
    const ks = kn.style;
    if (ks.position !== POS_ABSOLUTE) continue;
    // Popovers and modals are placed against the window by placeModals and
    // placePopovers. Arranging one here would move a modal already centred
    // back into its parent's corner whenever the parent is placed after it.
    if (floats(kn.tag)) continue;

    let w: number;
    if (ks.width !== AUTO) w = ks.width;
    else if (ks.left !== AUTO && ks.right !== AUTO) w = innerW - ks.left - ks.right;
    else w = kn.contentW + ks.padLeft + ks.padRight;
    if (w < ks.minWidth) w = ks.minWidth;

    let h: number;
    if (ks.height !== AUTO) h = ks.height;
    else if (ks.top !== AUTO && ks.bottom !== AUTO) h = innerH - ks.top - ks.bottom;
    else h = kn.contentH + ks.padTop + ks.padBottom;
    if (h < ks.minHeight) h = ks.minHeight;

    let x: number;
    if (ks.left !== AUTO) x = innerX + ks.left;
    else if (ks.right !== AUTO) x = innerX + innerW - ks.right - w;
    else x = innerX;

    let y: number;
    if (ks.top !== AUTO) y = innerY + ks.top;
    else if (ks.bottom !== AUTO) y = innerY + innerH - ks.bottom - h;
    else y = innerY;

    // Re-measure against the width it actually got: text inside an overlay
    // wraps to the overlay, not to whatever was available when the parent
    // measured its subtree.
    measure(t, kid, w - ks.padLeft - ks.padRight, h - ks.padTop - ks.padBottom);
    arrange(t, kid, x, y, w, h);
  }
}

/** Place every popover against the window, after the rest of the tree is
 *  settled: next to the on-screen box of the node whose key it names, whatever
 *  scroll views lie between that node and the root. The preferred side is used
 *  when it has room, the other side when only that one has, otherwise the
 *  roomier side clamped to the window; the preferred edge is lined up and
 *  then shifted to keep the whole box inside. A popover whose anchor is
 *  missing, or scrolled out of sight, is marked detached for the event layer
 *  to dismiss -- layout runs no app code. */
function placePopovers(t: Tree, w: number, h: number): void {
  // Outermost first: a popover anchored inside another popover is placed
  // against where the outer one has just been put. Children are created
  // before their parents, so node order alone would place it first.
  let deepest = 0;
  for (let id = 0; id < t.nodes.length; id++) {
    if (t.nodes[id]!.tag !== TAG_POPOVER) continue;
    const d = floatDepth(t, id);
    if (d > deepest) deepest = d;
  }
  for (let depth = 0; depth <= deepest; depth++) placePopoversAt(t, w, h, depth);
}

/** How many popovers and modals enclose node `id`. */
function floatDepth(t: Tree, id: number): number {
  let d = 0;
  let cur = t.nodes[id]!.parent;
  while (cur >= 0) {
    const p = t.nodes[cur]!;
    if (floats(p.tag)) d++;
    cur = p.parent;
  }
  return d;
}

function placePopoversAt(t: Tree, w: number, h: number, depth: number): void {
  for (let id = 0; id < t.nodes.length; id++) {
    const n = t.nodes[id]!;
    if (n.tag !== TAG_POPOVER) continue;
    if (floatDepth(t, id) !== depth) continue;
    const s = n.style;
    let anchor = -1;
    if (n.anchorKey.length > 0) {
      for (let i = 0; i < t.nodes.length; i++) {
        if (t.nodes[i]!.key === n.anchorKey) { anchor = i; break; }
      }
    }
    if (anchor < 0) { n.detached = true; continue; }
    const a = t.nodes[anchor]!;

    // The anchor's box on screen: its layout position less every scroll
    // offset above it. Each scroll (or clipping) view on the way clips what
    // remains visible of it.
    let total = 0;
    let cur = a.parent;
    while (cur >= 0) {
      const p = t.nodes[cur]!;
      if (floats(p.tag)) break;
      if (p.tag === TAG_SCROLL) total += p.scrollY;
      cur = p.parent;
    }
    const ax = a.x;
    const ay = a.y - total;
    let visL = ax > 0 ? ax : 0;
    let visT = ay > 0 ? ay : 0;
    let visR = ax + a.w < w ? ax + a.w : w;
    let visB = ay + a.h < h ? ay + a.h : h;
    let below = 0;
    cur = a.parent;
    while (cur >= 0) {
      const p = t.nodes[cur]!;
      if (floats(p.tag)) break;
      const ps = p.style;
      if (p.tag === TAG_SCROLL) below += p.scrollY;
      if (p.tag === TAG_SCROLL || ps.clip) {
        const py = p.y - (total - below);
        const l = p.x + ps.padLeft;
        const tp = py + ps.padTop;
        const r = p.x + p.w - ps.padRight;
        const b = py + p.h - ps.padBottom;
        if (l > visL) visL = l;
        if (tp > visT) visT = tp;
        if (r < visR) visR = r;
        if (b < visB) visB = b;
      }
      cur = p.parent;
    }
    if (visR <= visL || visB <= visT) { n.detached = true; continue; }

    let pw = s.width !== AUTO ? s.width : n.contentW + s.padLeft + s.padRight;
    if (pw < s.minWidth) pw = s.minWidth;
    if (pw > w) pw = w;
    // Re-measure at the width it actually gets, so text inside wraps to the
    // popover and not to whatever its parent had available.
    measure(t, id, pw, h, true);
    let ph = s.height !== AUTO ? s.height : n.contentH + s.padTop + s.padBottom;
    if (ph < s.minHeight) ph = s.minHeight;
    if (ph > h) ph = h;

    let x = n.edge === 1 ? ax + a.w - pw : ax;
    if (x + pw > w) x = w - pw;
    if (x < 0) x = 0;

    const roomAbove = ay;
    const roomBelow = h - (ay + a.h);
    const fitsAbove = ph <= roomAbove;
    const fitsBelow = ph <= roomBelow;
    let above: boolean;
    if (n.place === 1) above = fitsAbove || (!fitsBelow && roomAbove >= roomBelow);
    else above = !fitsBelow && (fitsAbove || roomAbove > roomBelow);
    let y = above ? ay - ph : ay + a.h;
    if (y + ph > h) y = h - ph;
    if (y < 0) y = 0;
    arrange(t, id, x, y, pw, ph);
  }
}

/** Centre every modal in the window at its content size, no larger than the
 *  window. Runs before the popovers are placed, so a menu opened from a
 *  button in a modal is placed against where the modal really is. */
function placeModals(t: Tree, w: number, h: number): void {
  for (let id = 0; id < t.nodes.length; id++) {
    const n = t.nodes[id]!;
    if (n.tag !== TAG_MODAL) continue;
    const s = n.style;
    let mw = s.width !== AUTO ? s.width : n.contentW + s.padLeft + s.padRight;
    if (mw < s.minWidth) mw = s.minWidth;
    if (mw > w) mw = w;
    measure(t, id, mw, h, true);
    let mh = s.height !== AUTO ? s.height : n.contentH + s.padTop + s.padBottom;
    if (mh < s.minHeight) mh = s.minHeight;
    if (mh > h) mh = h;
    arrange(t, id, Math.floor((w - mw) / 2), Math.floor((h - mh) / 2), mw, mh);
  }
}

/** `previous` is accepted for callers written when wraps were carried over
 *  from the last frame's tree; the text cache above has replaced that. */
export function layout(t: Tree, w: number, h: number, previous: Tree | null = null): void {
  if (t.root < 0) return;
  ageTextCaches();
  measure(t, t.root, w, h);
  arrange(t, t.root, 0, 0, w, h);
  placeModals(t, w, h);
  placePopovers(t, w, h);
}
