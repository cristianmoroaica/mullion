// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Font registry. Faces are expensive to open and there are only a handful of
// distinct (size, weight) pairs in a real UI, so they are opened once and kept
// for the process lifetime rather than reference counted per node.

import {
  fontAddFallbackPath,
  fontAscent,
  fontClose,
  fontLineHeight,
  fontOpen,
  textFit,
  textWidth
} from "./native.js";

let regularFace = "LiberationSans-Regular.ttf";
let boldFace = "LiberationSans-Bold.ttf";

// Faces chained behind every size so glyphs the Latin font lacks still render.
//
// Opt-in, and deliberately empty by default: a TTF_Font is per-size, so every
// distinct (size, weight) in the UI opens its own instance of each fallback. The
// CJK collection alone is 19 MB on disk and measured at ~14 MB of private memory
// across a handful of sizes — too much to charge every Latin-only app for a
// script it will never draw.
let fallbacks: string[] = [];

/** Select the application's primary regular and emphasized faces. Paths may be
 *  absolute, while bare filenames are resolved through the native system-font
 *  search. Call this before the first measurement or render. */
export function useFaces(regular: string, bold: string): void {
  if (regular.length > 0) regularFace = regular;
  if (bold.length > 0) boldFace = bold;
}

/** Call before the first `get()`; faces already open are not retro-fitted. */
export function useFallbacks(paths: string[]): void { fallbacks = paths; }

/**
 * The system CJK, symbol and colour-emoji faces, for apps that actually need
 * them. The emoji face is a bitmap strike; native scales its runs to the
 * requested size and baseline, so it can sit at any size in this list.
 */
export const SYSTEM_FALLBACKS: string[] = [
  "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
  "/usr/share/fonts/noto/NotoSansSymbols2-Regular.ttf",
  "/usr/share/fonts/noto/NotoColorEmoji.ttf"
];

class Entry {
  size: number;
  bold: boolean;
  handle: number;
  lineHeight: number;
  ascent: number;
  /** Width of "\u2026" in this face, measured the first time it is asked. */
  ellipsisW: number = -1;
  constructor(size: number, bold: boolean, handle: number, lineHeight: number, ascent: number) {
    this.size = size; this.bold = bold; this.handle = handle;
    this.lineHeight = lineHeight; this.ascent = ascent;
  }
}

const entries: Entry[] = [];
let scale = 1.0;

/** Fonts are rasterised at physical pixel size so text stays sharp on HiDPI. */
export function setScale(s: number): void {
  if (s > 0) scale = s;
}

/** Physical pixels per logical one, as text and pictures are rasterised. */
export function fontScale(): number { return scale; }

function open(size: number, bold: boolean): Entry {
  const px = Math.round(size * scale);
  const handle = fontOpen(bold ? boldFace : regularFace, px);
  for (let i = 0; i < fallbacks.length; i++) {
    // A missing fallback is not fatal — it only means rarer glyphs come out as
    // tofu, which is better than refusing to start.
    try {
      // The face opens directly into the primary's native ownership chain and
      // never consumes an app-visible handle, even transiently.
      fontAddFallbackPath(handle, fallbacks[i]!, px);
    } catch (e) {
      // intentionally ignored; native closes a face if attaching it fails
    }
  }
  const e = new Entry(size, bold, handle, fontLineHeight(handle), fontAscent(handle));
  entries.push(e);
  return e;
}

export function get(size: number, bold: boolean): number {
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    if (e.size === size && e.bold === bold) return e.handle;
  }
  return open(size, bold).handle;
}

function entryOf(size: number, bold: boolean): Entry {
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    if (e.size === size && e.bold === bold) return e;
  }
  return open(size, bold);
}

export function lineHeight(size: number, bold: boolean): number { return entryOf(size, bold).lineHeight; }
export function ascent(size: number, bold: boolean): number { return entryOf(size, bold).ascent; }
export function width(size: number, bold: boolean, text: string): number {
  return textWidth(entryOf(size, bold).handle, text);
}
/** The ellipsis a text cut short ends with. */
export const ELLIPSIS = "\u2026";
/** Its width in the text's own face, kept per size and weight. */
export function ellipsisWidth(size: number, bold: boolean): number {
  const e = entryOf(size, bold);
  if (e.ellipsisW < 0) e.ellipsisW = textWidth(e.handle, ELLIPSIS);
  return e.ellipsisW;
}
/** Byte count of `text` that fits in `maxW` pixels. */
export function fit(size: number, bold: boolean, text: string, maxW: number): number {
  return textFit(entryOf(size, bold).handle, text, maxW);
}

export function closeAll(): void {
  for (let i = 0; i < entries.length; i++) fontClose(entries[i]!.handle);
  // `entries.length = 0` is not lowerable; splice is the supported truncation.
  entries.splice(0, entries.length);
}
