// Two-pass layout: measure intrinsic sizes bottom-up, then arrange top-down.
// The model is a deliberate subset of flexbox — one axis per container, grow,
// gap, padding, and cross-axis alignment. Everything a real app needs, nothing
// whose edge cases would take a browser-sized implementation to get right.

import {
  ALIGN_CENTER,
  POS_ABSOLUTE,
  TAG_IMAGE,
  ALIGN_END,
  ALIGN_STRETCH,
  AUTO,
  DIR_ROW,
  JUSTIFY_BETWEEN,
  JUSTIFY_CENTER,
  JUSTIFY_END,
  TAG_BUTTON,
  TAG_INPUT,
  TAG_SCROLL,
  TAG_TEXT,
  Node,
  Tree
} from "./dom.js";
import { lineHeight, width } from "./fonts.js";

/** Split `text` into lines that each fit within `maxW`. Words are the break
 *  opportunity; a single word wider than the line is broken by character. */
export function wrap(text: string, size: number, bold: boolean, maxW: number): string[] {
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
      if (width(size, bold, candidate) <= maxW) {
        line = candidate;
        continue;
      }
      if (line.length > 0) { out.push(line); line = ""; }
      if (width(size, bold, word) <= maxW) { line = word; continue; }
      // Word alone overflows: break it by character.
      let chunk = "";
      for (let c = 0; c < word.length; c++) {
        const next = chunk + word.charAt(c);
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
  return out;
}

/** Bottom-up pass. `availW` is the width the node may occupy, used for wrapping. */
export function measure(t: Tree, id: number, availW: number, availH: number): void {
  const n = t.node(id);
  const s = n.style;
  const innerAvailW = (s.width === AUTO ? availW : s.width) - s.padLeft - s.padRight;
  const innerAvailH = (s.height === AUTO ? availH : s.height) - s.padTop - s.padBottom;

  if (n.tag === TAG_TEXT || n.tag === TAG_BUTTON || n.tag === TAG_INPUT) {
    n.lines = wrap(n.text, s.fontSize, s.bold, innerAvailW);
    let widest = 0;
    for (let i = 0; i < n.lines.length; i++) {
      const w = width(s.fontSize, s.bold, n.lines[i]!);
      if (w > widest) widest = w;
    }
    // min-content: what the widest line would be if every break were taken.
    const tight = wrap(n.text, s.fontSize, s.bold, 1);
    let narrowest = 0;
    for (let i = 0; i < tight.length; i++) {
      const w = width(s.fontSize, s.bold, tight[i]!);
      if (w > narrowest) narrowest = w;
    }
    const lh = lineHeight(s.fontSize, s.bold);
    n.minContentW = narrowest;
    n.contentW = widest;
    n.contentH = lh * (n.lines.length === 0 ? 1 : n.lines.length);
    return;
  }

  if (n.tag === TAG_IMAGE) {
    // An image's intrinsic size is its pixel size. A box with no width or
    // height given therefore takes the picture's own dimensions, and `fit`
    // only starts mattering once a size is imposed on it.
    n.contentW = n.imgW;
    n.minContentW = n.imgW;
    n.contentH = n.imgH;
    return;
  }

  let mainSum = 0;
  let crossMax = 0;
  let minMain = 0;
  let minCross = 0;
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
    const kw = ks.width === AUTO ? kn.contentW + ks.padLeft + ks.padRight : ks.width;
    const kh = ks.height === AUTO ? kn.contentH + ks.padTop + ks.padBottom : ks.height;
    // A declared width is not shrinkable, so it is its own minimum.
    const kmin = ks.width === AUTO ? kn.minContentW + ks.padLeft + ks.padRight : ks.width;
    if (s.direction === DIR_ROW) {
      mainSum += kw;
      minMain += kmin;
      if (kh > crossMax) crossMax = kh;
    } else {
      mainSum += kh;
      if (kw > crossMax) crossMax = kw;
      if (kmin > minCross) minCross = kmin;
    }
  }
  if (inFlow > 1) {
    mainSum += s.gap * (inFlow - 1);
    if (s.direction === DIR_ROW) minMain += s.gap * (inFlow - 1);
  }

  if (s.direction === DIR_ROW) {
    n.contentW = mainSum; n.contentH = crossMax; n.minContentW = minMain;
  } else {
    n.contentW = crossMax; n.contentH = mainSum; n.minContentW = minCross;
  }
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

  // Base sizes along the main axis, then distribute the slack by `grow`.
  const base: number[] = [];
  let used = 0;
  let growTotal = 0;
  for (let i = 0; i < kids.length; i++) {
    const kn = t.node(kids[i]!);
    const ks = kn.style;
    let b: number;
    if (row) b = ks.width === AUTO ? kn.contentW + ks.padLeft + ks.padRight : ks.width;
    else b = ks.height === AUTO ? kn.contentH + ks.padTop + ks.padBottom : ks.height;
    const min = row ? ks.minWidth : ks.minHeight;
    if (b < min) b = min;
    base.push(b);
    used += b;
    growTotal += ks.grow;
  }
  const gaps = s.gap * (kids.length - 1);
  let free = innerMain - used - gaps;

  if (free < 0) {
    // Children want more room than there is. Shrink them proportionally to their
    // base size, never below their declared minimum. Without this a container
    // whose content overflows is laid out at its content size, which silently
    // defeats clipping and makes a scroll container unscrollable: its height
    // equals its content height, so the overflow is always zero.
    let deficit = -free;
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
      // narrower rather than force the row to overflow. Along a column there is
      // no equivalent -- height is already the consequence of a chosen width.
      const content = row ? kn.minContentW + ks.padLeft + ks.padRight
                          : kn.contentH + ks.padTop + ks.padBottom;
      let min = declared;
      if (clips) {
        // A clipping box is allowed to shrink to nothing: that is what makes it
        // a viewport rather than a wrapper, and it is the only child that should
        // absorb an overflowing list.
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

  if (row) {
    // Children were measured against the container's whole inner width, because
    // `grow` is not resolved until here. A text run that wrapped at that width
    // and then landed in a narrower column would be cut off at the column edge,
    // so re-measure every auto-width child against the width it actually got.
    // Columns need no equivalent: a stretched column child is already as wide as
    // the width it was measured with.
    for (let i = 0; i < kids.length; i++) {
      const kn = t.node(kids[i]!);
      if (kn.style.width !== AUTO) continue;   // measured at its declared width
      measure(t, kids[i]!, base[i]!, innerCross);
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

export function layout(t: Tree, w: number, h: number): void {
  if (t.root < 0) return;
  measure(t, t.root, w, h);
  arrange(t, t.root, 0, 0, w, h);
}
