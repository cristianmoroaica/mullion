// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Immediate-mode paint pass. Walks the laid-out tree once per frame and issues
// native draw calls. There is no retained scene graph and no display list: the
// text cache in the shim is what keeps this cheap, not a diff.

import {
  ALIGN_CENTER,
  ALIGN_END,
  Color,
  FIT_COVER,
  FIT_FILL,
  TAG_BUTTON,
  TAG_CANVAS,
  TAG_IMAGE,
  TAG_INPUT,
  TAG_MODAL,
  TAG_POPOVER,
  TAG_SCROLL,
  TAG_TEXT,
  TAG_VIDEO,
  Node,
  Tree,
  floats
} from "./dom.js";
import {
  caretText, fieldFirstLine, fieldLineOf, hasSelection, input, modalDepth, modalOf, selEnd, selStart
} from "./events.js";
import { fieldRows, lineLeft, shownCut, trimEnd } from "./layout.js";
import { ELLIPSIS, get, lineHeight, width } from "./fonts.js";
import { Graphics } from "./graphics.js";
import {
  clear,
  clipClear,
  clipSet,
  drawText,
  fillRect,
  fillRoundRect,
  imageDraw,
  imageDrawRound,
  mediaDraw,
  mediaDrawRound,
  present,
  strokeRect,
  strokeRoundRect
} from "./native.js";

// A picture and a video frame are fitted the same way; only who owns the
// texture differs.
function blit(win: number, tag: number, handle: number, x: number, y: number, w: number, h: number,
              sx: number, sy: number, sw: number, sh: number, radius: number, alpha: number): void {
  if (radius > 0) {
    if (tag === TAG_VIDEO) mediaDrawRound(win, handle, x, y, w, h, sx, sy, sw, sh, radius, alpha);
    else imageDrawRound(win, handle, x, y, w, h, sx, sy, sw, sh, radius, alpha);
  } else if (tag === TAG_VIDEO) mediaDraw(win, handle, x, y, w, h, sx, sy, sw, sh, alpha);
  else imageDraw(win, handle, x, y, w, h, sx, sy, sw, sh, alpha);
}

// The files of the `<video src>` clips this paint drew on screen, for the
// element bookkeeping to keep decoding and to start the ones newly shown.
let paintedLoops: string[] = [];
export function takePaintedLoops(): string[] {
  const out = paintedLoops;
  paintedLoops = [];
  return out;
}

class ClipRect {
  x: number; y: number; w: number; h: number;
  constructor(x: number, y: number, w: number, h: number) {
    this.x = x; this.y = y; this.w = w; this.h = h;
  }
}

function intersect(a: ClipRect, b: ClipRect): ClipRect {
  const x = a.x > b.x ? a.x : b.x;
  const y = a.y > b.y ? a.y : b.y;
  const r = (a.x + a.w) < (b.x + b.w) ? (a.x + a.w) : (b.x + b.w);
  const bt = (a.y + a.h) < (b.y + b.h) ? (a.y + a.h) : (b.y + b.h);
  return new ClipRect(x, y, r - x > 0 ? r - x : 0, bt - y > 0 ? bt - y : 0);
}

function paintNode(t: Tree, win: number, id: number, offsetY: number, clip: ClipRect,
                   alpha: number): void {
  const node = t.node(id);
  const s = node.style;
  const x = node.x;
  const y = node.y - offsetY;

  // Opacity multiplies down the subtree rather than compositing to an
  // offscreen layer. Overlapping children inside a faded box therefore blend
  // against each other, which a real layer would not do -- the tradeoff buys
  // fades and cross-dissolves with no render target and no extra memory.
  // A disabled button is drawn at half its colours, label and all.
  const a = alpha * (s.opacity < 0 ? 0 : (s.opacity > 1 ? 1 : s.opacity)) * (node.disabled ? 0.5 : 1);
  if (a <= 0.004) return;
  const fade = (v: number): number => Math.round(v * a);

  // Nothing in this subtree can be visible, so skip it entirely.
  if (y + node.h < clip.y || y > clip.y + clip.h) return;

  if (s.background.a > 0) {
    if (s.radius > 0) fillRoundRect(win, x, y, node.w, node.h, s.radius,
                                      s.background.r, s.background.g, s.background.b, fade(s.background.a));
    else fillRect(win, x, y, node.w, node.h,
                    s.background.r, s.background.g, s.background.b, fade(s.background.a));
  }
  if (s.borderWidth > 0 && s.borderColor.a > 0) {
    if (s.radius > 0) strokeRoundRect(win, x, y, node.w, node.h, s.radius, s.borderWidth,
                                      s.borderColor.r, s.borderColor.g, s.borderColor.b, fade(s.borderColor.a));
    else strokeRect(win, x, y, node.w, node.h, s.borderWidth,
                    s.borderColor.r, s.borderColor.g, s.borderColor.b, fade(s.borderColor.a));
  }

  if (node.tag === TAG_VIDEO && node.loopSrc.length > 0 &&
      y < clip.y + clip.h && y + node.h > clip.y && node.x < clip.x + clip.w && node.x + node.w > clip.x) {
    paintedLoops.push(node.loopSrc);
  }
  if ((node.tag === TAG_IMAGE || node.tag === TAG_VIDEO) && node.image >= 0) {
    const boxX = x + s.padLeft;
    const boxY = y + s.padTop;
    const boxW = node.w - s.padLeft - s.padRight;
    const boxH = node.h - s.padTop - s.padBottom;
    if (boxW > 0 && boxH > 0) {
      const iw = node.imgW > 0 ? node.imgW : boxW;
      const ih = node.imgH > 0 ? node.imgH : boxH;
      if (s.fit === FIT_FILL) {
        blit(win, node.tag, node.image, boxX, boxY, boxW, boxH, 0, 0, 0, 0, s.radius, fade(255));
      } else if (s.fit === FIT_COVER) {
        // Crop in source space so the box is filled exactly and nothing spills
        // outside it -- cheaper and more predictable than an extra clip.
        const scale = (boxW / iw) > (boxH / ih) ? (boxW / iw) : (boxH / ih);
        const sw = Math.round(boxW / scale);
        const sh = Math.round(boxH / scale);
        const sx = Math.round((iw - sw) / 2);
        const sy = Math.round((ih - sh) / 2);
        blit(win, node.tag, node.image, boxX, boxY, boxW, boxH, sx, sy, sw, sh, s.radius, fade(255));
      } else {
        const scale = (boxW / iw) < (boxH / ih) ? (boxW / iw) : (boxH / ih);
        const dw = Math.round(iw * scale);
        const dh = Math.round(ih * scale);
        blit(win, node.tag, node.image, boxX + Math.floor((boxW - dw) / 2),
             boxY + Math.floor((boxH - dh) / 2), dw, dh, 0, 0, 0, 0, s.radius, fade(255));
      }
    }
  }

  // A canvas draws itself, in its own coordinates from its top left, and
  // nothing it draws may reach past its box.
  if (node.tag === TAG_CANVAS && node.onDraw >= 0) {
    const box = intersect(clip, new ClipRect(x, y, node.w, node.h));
    if (box.w > 0 && box.h > 0) {
      clipSet(win, box.x, box.y, box.w, box.h);
      // A draw callback that throws still gives the clip back.
      try {
        t.drawHandlers[node.onDraw]!(new Graphics(win, x, y, a));
      } finally {
        restoreClip(win, clip);
      }
    }
  }

  // A clipping box clips its own label as well as its children. Establishing it
  // here rather than with the children is what lets a fixed-height button hold a
  // title too long for it: without this the extra lines paint over the rows
  // above and below, which look like neighbouring rows bleeding into each other.
  let childClip = clip;
  let childOffset = offsetY;
  const clipping = s.clip || node.tag === TAG_SCROLL;
  if (clipping) {
    const inner = new ClipRect(x + s.padLeft, y + s.padTop,
                               node.w - s.padLeft - s.padRight,
                               node.h - s.padTop - s.padBottom);
    childClip = intersect(clip, inner);
    if (childClip.w <= 0 || childClip.h <= 0) return;
    clipSet(win, childClip.x, childClip.y, childClip.w, childClip.h);
    if (node.tag === TAG_SCROLL) childOffset = offsetY + node.scrollY;
  }

  if (node.tag === TAG_INPUT) {
    // A field paints the lines it shows, with the selection and the caret on
    // whichever of them they fall in.
    const font = get(s.fontSize, s.bold);
    const lh = lineHeight(s.fontSize, s.bold);
    const rows = fieldRows(node);
    const focusedHere = node.key === input.focusKey && node.key.length > 0;
    const first = fieldFirstLine(input, node);
    const len = node.value.length;
    // An empty field paints its placeholder; draw it as a hint at reduced ink
    // so it cannot be mistaken for something already typed.
    const inkA = len === 0 ? Math.floor(s.color.a * 45 / 100) : s.color.a;
    const caret = input.caret > len ? len : input.caret;
    const a = selStart(input) > len ? len : selStart(input);
    const b = selEnd(input) > len ? len : selEnd(input);
    const caretLine = fieldLineOf(node, caret);
    const tx = x + s.padLeft;
    let ty = y + s.padTop;
    if (rows === 1) {
      const free = node.h - s.padTop - s.padBottom - lh;
      if (free > 0) ty += Math.floor(free / 2);
    }
    for (let i = first; i < first + rows && i < node.lines.length; i++) {
      const line = node.lines[i]!;
      if (line.length > 0) {
        drawText(win, font, tx, ty, line, s.color.r, s.color.g, s.color.b, fade(inkA));
      }
      if (focusedHere) {
        const from = node.lineStarts[i]!;
        const to = i + 1 < node.lineStarts.length ? node.lineStarts[i + 1]! : len;
        if (len > 0 && a < b && a < to && b > from) {
          const sa = (a > from ? a : from) - from;
          const sb = (b < to ? b : to) - from;
          const ax = tx + width(s.fontSize, s.bold, line.substring(0, sa));
          let bx = tx + width(s.fontSize, s.bold, line.substring(0, sb));
          // A selected line break has no glyph; give it a sliver to show in.
          if (sb > line.length) bx += Math.floor(s.fontSize / 3);
          fillRect(win, ax, ty, bx - ax, lh, 70, 110, 220, fade(90));
        }
        if (i === caretLine) {
          // The caret does not blink: blinking needs a timer, and a timer would
          // wake the loop for a screen that is otherwise not changing.
          const within = len === 0 ? "" : line.substring(0, caret - from);
          const caretX = tx + width(s.fontSize, s.bold, within);
          fillRect(win, caretX + 1, ty + 1, 2, lh - 2, s.color.r, s.color.g, s.color.b, fade(220));
        }
      }
      ty += lh;
    }
  } else if ((node.tag === TAG_TEXT || node.tag === TAG_BUTTON) && !s.wrap &&
             node.contentW > node.w - s.padLeft - s.padRight) {
    // A line that does not wrap and is too long for its box stops at the
    // box's content edge, whether it is clipped there or cut for an ellipsis
    // (a cut line fits already; the clip only guards a glyph's overhang).
    const box = intersect(childClip, new ClipRect(x + s.padLeft, y + s.padTop,
                                                  node.w - s.padLeft - s.padRight,
                                                  node.h - s.padTop - s.padBottom));
    if (box.w > 0 && box.h > 0) {
      clipSet(win, box.x, box.y, box.w, box.h);
      try {
        paintLabel(win, node, x, y, a);
      } finally {
        restoreClip(win, childClip);
      }
    }
  } else if (node.tag === TAG_TEXT || node.tag === TAG_BUTTON) {
    paintLabel(win, node, x, y, a);
  }

  const kids = node.children;
  if (kids.length === 0) {
    if (clipping) restoreClip(win, clip);
    return;
  }

  // Paint order is z-index, then document order. The sort has to be stable --
  // an unstable one would let equal-z siblings swap between frames and flicker.
  let order = kids;
  let needsSort = false;
  for (let i = 0; i < kids.length; i++) {
    if (t.node(kids[i]!).style.zIndex !== 0) { needsSort = true; break; }
  }
  if (needsSort) {
    const idx: number[] = [];
    for (let i = 0; i < kids.length; i++) idx.push(i);
    idx.sort((p: number, q: number) => {
      const d = t.node(kids[p]!).style.zIndex - t.node(kids[q]!).style.zIndex;
      return d !== 0 ? d : p - q;
    });
    const sorted: number[] = [];
    for (let i = 0; i < idx.length; i++) sorted.push(kids[idx[i]!]!);
    order = sorted;
  }
  for (let i = 0; i < order.length; i++) {
    // Popovers and modals are painted by paint() after the whole tree, above
    // everything and clear of any clip on the way down to them.
    if (floats(t.node(order[i]!).tag)) continue;
    paintNode(t, win, order[i]!, childOffset, childClip, a);
  }

  if (clipping) restoreClip(win, clip);
}

/** Put back the clip that was in force before this node narrowed it. */
function restoreClip(win: number, clip: ClipRect): void {
  if (clip.w <= 0 || clip.h <= 0) clipClear(win);
  else clipSet(win, clip.x, clip.y, clip.w, clip.h);
}

/** `swap` is false when the caller wants to read the framebuffer back first:
 *  after a present the back buffer contents are undefined, so a capture taken
 *  afterwards reads garbage. */
export function paint(t: Tree, win: number, w: number, h: number, bg: Color, swap: boolean): void {
  clear(win, bg.r, bg.g, bg.b, bg.a);
  if (t.root >= 0) paintNode(t, win, t.root, 0, new ClipRect(0, 0, w, h), 1);
  clipClear(win);
  // The layers above the tree: popovers outside any modal, then each open
  // modal on its scrim with the popovers opened inside it. A modal opened
  // from inside another comes after it, so it and its scrim cover the one
  // it was opened from; modals at the same depth go in document order, the
  // arena's order for modals that do not hold one another.
  paintPopovers(t, win, w, h, -1);
  let deepest = -1;
  const depths: number[] = [];
  for (let i = 0; i < t.nodes.length; i++) {
    const n = t.nodes[i]!;
    const d = n.tag === TAG_MODAL && !n.dismissed ? modalDepth(t, i) : -1;
    depths.push(d);
    if (d > deepest) deepest = d;
  }
  for (let d = 0; d <= deepest; d++) {
    for (let i = 0; i < t.nodes.length; i++) {
      if (depths[i] !== d) continue;
      const c = t.nodes[i]!.scrim;
      if (c.a > 0) fillRect(win, 0, 0, w, h, c.r, c.g, c.b, c.a);
      paintNode(t, win, i, 0, new ClipRect(0, 0, w, h), 1);
      clipClear(win);
      paintPopovers(t, win, w, h, i);
    }
  }
  if (swap) present(win);
}

/** The open popovers whose nearest modal is `modal`; -1 for those in none. */
function paintPopovers(t: Tree, win: number, w: number, h: number, modal: number): void {
  for (let i = 0; i < t.nodes.length; i++) {
    const n = t.nodes[i]!;
    if (n.tag !== TAG_POPOVER || n.dismissed) continue;
    if (modalOf(t, i) !== modal) continue;
    paintNode(t, win, i, 0, new ClipRect(0, 0, w, h), 1);
    clipClear(win);
  }
}

/** A text's or a button's string, line by line; a line that does not wrap is
 *  cut for its ellipsis here when its style asks for one. */
function paintLabel(win: number, node: Node, x: number, y: number, a: number): void {
  if (node.tag === TAG_TEXT && node.rich) { paintRichText(win, node, x, y, a); return; }
  const s = node.style;
  const fade = (v: number): number => Math.round(v * a);
  const font = get(s.fontSize, s.bold);
  const lh = lineHeight(s.fontSize, s.bold);
  const innerW = node.w - s.padLeft - s.padRight;
  let ty = y + s.padTop;
  // Vertically centre single-line labels in a taller box; this is what makes
  // buttons look right without the caller computing padding by hand.
  if (node.lines.length === 1) {
    const free = node.h - s.padTop - s.padBottom - lh;
    if (free > 0) ty += Math.floor(free / 2);
  }
  for (let i = 0; i < node.lines.length; i++) {
    const cut = shownCut(node, node.lines[i]!);
    // Not even the ellipsis fits: nothing is drawn.
    if (cut === -2) { ty += lh; continue; }
    const line = cut >= 0 ? node.lines[i]!.substring(0, cut) + ELLIPSIS : node.lines[i]!;
    let tx = x + s.padLeft;
    if (s.align === ALIGN_CENTER) {
      tx += Math.floor((innerW - width(s.fontSize, s.bold, line)) / 2);
    } else if (s.align === ALIGN_END) {
      tx += innerW - width(s.fontSize, s.bold, line);
    }
    drawText(win, font, tx, ty, line, s.color.r, s.color.g, s.color.b, fade(s.color.a));

    // Selection highlight for a focused label, on its last line.
    const focusedHere = node.key === input.focusKey && node.key.length > 0;
    if (focusedHere && i === node.lines.length - 1) {
      const content = caretText(node);
      if (hasSelection(input)) {
        const sa = selStart(input);
        const sb = selEnd(input);
        const ax = tx + width(s.fontSize, s.bold, content.substring(0, sa));
        const bx = tx + width(s.fontSize, s.bold, content.substring(0, sb));
        fillRect(win, ax, ty, bx - ax, lh, 70, 110, 220, fade(90));
      }
    }
    ty += lh;
  }
}

/** A text with spans and a selection: per line, the spans' backgrounds, then
 *  the selection, then the characters in runs of one colour. */
function paintRichText(win: number, node: Node, x: number, y: number, a: number): void {
  const s = node.style;
  const fade = (v: number): number => Math.round(v * a);
  const font = get(s.fontSize, s.bold);
  const lh = lineHeight(s.fontSize, s.bold);
  let ty = y + s.padTop;
  const selected = node.key.length > 0 && node.key === input.focusKey && hasSelection(input);
  const selA = selected ? selStart(input) : 0;
  const selB = selected ? selEnd(input) : 0;
  const spans = node.spans;
  for (let i = 0; i < node.lines.length; i++) {
    const line = node.lines[i]!;
    const ls = node.lineStarts[i]!;
    const cut = shownCut(node, trimEnd(line));
    // Not even the ellipsis fits: nothing is drawn.
    if (cut === -2) { ty += lh; continue; }
    const le = ls + (cut >= 0 ? cut : trimEnd(line).length);
    const left = lineLeft(node, i);
    const at = (offset: number): number => left + width(s.fontSize, s.bold, line.substring(0, offset - ls));

    for (let k = 0; k < spans.length; k++) {
      const bg = node.spanBackgrounds[k]!;
      if (bg.a === 0) continue;
      const p = spans[k]!.start > ls ? spans[k]!.start : ls;
      const q = spans[k]!.end < le ? spans[k]!.end : le;
      if (q <= p) continue;
      const bx = at(p) - 2;
      fillRoundRect(win, bx, ty, at(q) + 2 - bx, lh, 4, bg.r, bg.g, bg.b, fade(bg.a));
    }
    if (selected) {
      const p = selA > ls ? selA : ls;
      // A selection running on to the next line takes the hanging space too.
      const end = selB > le && i < node.lines.length - 1 ? ls + line.length : le;
      const q = selB < end ? selB : end;
      if (q > p) fillRect(win, at(p), ty, at(q) - at(p), lh, 70, 110, 220, fade(110));
    }

    // Runs of one colour, cut wherever a span starts or ends on this line.
    let p = ls;
    while (p < le) {
      let q = le;
      let span = -1;
      for (let k = 0; k < spans.length; k++) {
        const sp = spans[k]!;
        if (sp.start <= p && sp.end > p) span = k;
        if (sp.start > p && sp.start < q) q = sp.start;
        if (sp.end > p && sp.end < q) q = sp.end;
      }
      const c = span >= 0 ? node.spanColors[span]! : s.color;
      const tx = at(p);
      drawText(win, font, tx, ty, line.substring(p - ls, q - ls), c.r, c.g, c.b, fade(c.a));
      if (span >= 0 && spans[span]!.underline) {
        fillRect(win, tx, ty + lh - 2, at(q) - tx, 1, c.r, c.g, c.b, fade(c.a));
      }
      p = q;
    }
    if (cut >= 0) {
      drawText(win, font, at(le), ty, ELLIPSIS, s.color.r, s.color.g, s.color.b, fade(s.color.a));
    }
    ty += lh;
  }
}
