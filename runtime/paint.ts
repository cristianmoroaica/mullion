// Immediate-mode paint pass. Walks the laid-out tree once per frame and issues
// native draw calls. There is no retained scene graph and no display list: the
// text cache in the shim is what keeps this cheap, not a diff.

import {
  ALIGN_CENTER,
  ALIGN_END,
  Color,
  TAG_BUTTON,
  TAG_INPUT,
  TAG_SCROLL,
  TAG_TEXT,
  Tree
} from "./dom.js";
import { input } from "./events.js";
import { get, lineHeight, width } from "./fonts.js";
import {
  clear,
  clipClear,
  clipSet,
  drawText,
  fillRect,
  fillRoundRect,
  present,
  strokeRect
} from "./native.js";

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

function paintNode(t: Tree, win: number, id: number, offsetY: number, clip: ClipRect): void {
  const node = t.node(id);
  const s = node.style;
  const x = node.x;
  const y = node.y - offsetY;

  // Nothing in this subtree can be visible, so skip it entirely.
  if (y + node.h < clip.y || y > clip.y + clip.h) return;

  if (s.background.a > 0) {
    if (s.radius > 0) fillRoundRect(win, x, y, node.w, node.h, s.radius,
                                      s.background.r, s.background.g, s.background.b, s.background.a);
    else fillRect(win, x, y, node.w, node.h,
                    s.background.r, s.background.g, s.background.b, s.background.a);
  }
  if (s.borderWidth > 0 && s.borderColor.a > 0) {
    strokeRect(win, x, y, node.w, node.h, s.borderWidth,
                 s.borderColor.r, s.borderColor.g, s.borderColor.b, s.borderColor.a);
  }

  if (node.tag === TAG_TEXT || node.tag === TAG_BUTTON || node.tag === TAG_INPUT) {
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
      const line = node.lines[i]!;
      let tx = x + s.padLeft;
      if (s.align === ALIGN_CENTER) {
        tx += Math.floor((innerW - width(s.fontSize, s.bold, line)) / 2);
      } else if (s.align === ALIGN_END) {
        tx += innerW - width(s.fontSize, s.bold, line);
      }
      drawText(win, font, tx, ty, line, s.color.r, s.color.g, s.color.b, s.color.a);

      // Caret for the focused field, parked at the end of the last line. It does
      // not blink: blinking needs a timer, and a timer would wake the loop for a
      // screen that is otherwise not changing.
      if (node.tag === TAG_INPUT && node.key === input.focusKey && i === node.lines.length - 1) {
        const caretX = tx + width(s.fontSize, s.bold, node.value);
        fillRect(win, caretX + 1, ty + 1, 2, lh - 2, s.color.r, s.color.g, s.color.b, 220);
      }
      ty += lh;
    }
  }

  const kids = node.children;
  if (kids.length === 0) return;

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

  for (let i = 0; i < kids.length; i++) paintNode(t, win, kids[i]!, childOffset, childClip);

  if (clipping) {
    if (clip.w <= 0 || clip.h <= 0) clipClear(win);
    else clipSet(win, clip.x, clip.y, clip.w, clip.h);
  }
}

/** `swap` is false when the caller wants to read the framebuffer back first:
 *  after a present the back buffer contents are undefined, so a capture taken
 *  afterwards reads garbage. */
export function paint(t: Tree, win: number, w: number, h: number, bg: Color, swap: boolean): void {
  clear(win, bg.r, bg.g, bg.b);
  if (t.root >= 0) paintNode(t, win, t.root, 0, new ClipRect(0, 0, w, h));
  clipClear(win);
  if (swap) present(win);
}
