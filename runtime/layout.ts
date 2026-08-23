// Two-pass layout: measure intrinsic sizes bottom-up, then arrange top-down.
// The model is a deliberate subset of flexbox — one axis per container, grow,
// gap, padding, and cross-axis alignment. Everything a real app needs, nothing
// whose edge cases would take a browser-sized implementation to get right.

import {
  ALIGN_CENTER,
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
    const lh = lineHeight(s.fontSize, s.bold);
    n.contentW = widest;
    n.contentH = lh * (n.lines.length === 0 ? 1 : n.lines.length);
    return;
  }

  let mainSum = 0;
  let crossMax = 0;
  const kids = n.children;
  for (let i = 0; i < kids.length; i++) {
    const kid = kids[i]!;
    measure(t, kid, innerAvailW, innerAvailH);
    const kn = t.node(kid);
    const ks = kn.style;
    const kw = ks.width === AUTO ? kn.contentW + ks.padLeft + ks.padRight : ks.width;
    const kh = ks.height === AUTO ? kn.contentH + ks.padTop + ks.padBottom : ks.height;
    if (s.direction === DIR_ROW) {
      mainSum += kw;
      if (kh > crossMax) crossMax = kh;
    } else {
      mainSum += kh;
      if (kw > crossMax) crossMax = kw;
    }
  }
  if (kids.length > 1) mainSum += s.gap * (kids.length - 1);

  if (s.direction === DIR_ROW) { n.contentW = mainSum; n.contentH = crossMax; }
  else { n.contentW = crossMax; n.contentH = mainSum; }
}

/** Top-down pass. Assigns the final rect of every node in the subtree. */
export function arrange(t: Tree, id: number, x: number, y: number, w: number, h: number): void {
  const n = t.node(id);
  const s = n.style;
  n.x = x; n.y = y; n.w = w; n.h = h;

  const kids = n.children;
  if (kids.length === 0) return;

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
      const content = row ? kn.contentW + ks.padLeft + ks.padRight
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

  let cursor = row ? innerX : innerY;
  let between = 0;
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

  // A scroll container remembers how far its content overflows so the wheel
  // handler can clamp without a second layout pass.
  if (n.tag === TAG_SCROLL) {
    const overflow = (row ? n.contentW : n.contentH) - innerMain;
    if (n.scrollY > overflow) n.scrollY = overflow > 0 ? overflow : 0;
    if (n.scrollY < 0) n.scrollY = 0;
  }
}

export function layout(t: Tree, w: number, h: number): void {
  if (t.root < 0) return;
  measure(t, t.root, w, h);
  arrange(t, t.root, 0, 0, w, h);
}
