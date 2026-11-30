// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The single place ambient FFI declarations live. scriptc roots its program at
// the entry file and does not follow tsconfig `include` or triple-slash
// references, so ambients declared in a shared *global* file are invisible;
// declaring them in a module and exporting typed wrappers is the arrangement
// that actually resolves. The wrappers are one-liners that LLVM inlines away.

declare function muInit(): number;
declare function muQuit(): number;
declare function muSetAppId(id: string): number;
declare function muAppIdByte(i: number): number;

declare function muWindowCreate(w: number, h: number, title: string, resizable: number, transparent: number): number;
declare function muWindowDestroy(win: number): number;
declare function muWindowWidth(win: number): number;
declare function muWindowHeight(win: number): number;
declare function muWindowScaleX1000(win: number): number;
declare function muWindowSetTitle(win: number, title: string): number;
declare function muWindowSetMinSize(win: number, w: number, h: number): number;
declare function muWindowMinWidth(win: number): number;
declare function muWindowMinHeight(win: number): number;
declare function muWindowSetSize(win: number, w: number, h: number): number;
declare function muWindowRaise(win: number): number;
declare function muWindowHide(win: number): number;
declare function muWindowShow(win: number): number;
declare function muWindowVisible(win: number): number;
declare function muWindowFocused(win: number): number;
declare function muFocusPush(win: number, gained: number): number;
declare function muWindowClosePush(win: number): number;

declare function muTrayCreate(iconPath: string, tooltip: string): number;
declare function muTrayDestroy(tray: number): number;
declare function muTrayEntryAdd(tray: number, kind: number, label: string,
                                enabled: number, checked: number): number;
declare function muTrayEntryRemove(entry: number): number;
declare function muTrayEntrySetLabel(entry: number, label: string): number;
declare function muTrayEntrySetEnabled(entry: number, enabled: number): number;
declare function muTrayEntrySetChecked(entry: number, checked: number): number;
declare function muTrayEntryEnabled(entry: number): number;
declare function muTrayEntryChecked(entry: number): number;
declare function muTrayEntryKind(entry: number): number;
declare function muTrayEntryByte(entry: number, pos: number): number;
declare function muTrayCount(): number;
declare function muTrayEntryCount(tray: number): number;
declare function muTrayEntryNth(tray: number, nth: number): number;
declare function muTrayEntryClick(entry: number): number;

declare function muFontOpen(name: string, sizePt: number): number;
declare function muFontAddFallback(font: number, fallback: number): number;
declare function muFontAddFallbackPath(font: number, name: string, sizePt: number): number;
declare function muFontLineHeight(font: number): number;
declare function muFontAscent(font: number): number;
declare function muFontClose(font: number): number;
declare function muTextWidth(font: number, text: string): number;
declare function muTextFit(font: number, text: string, maxW: number): number;

declare function muClear(win: number, r: number, g: number, b: number, a: number): number;
declare function muFillRect(win: number, x: number, y: number, w: number, h: number,
                            r: number, g: number, b: number, a: number): number;
declare function muFillRoundRect(win: number, x: number, y: number, w: number, h: number, radius: number,
                                 r: number, g: number, b: number, a: number): number;
declare function muStrokeRect(win: number, x: number, y: number, w: number, h: number, thickness: number,
                              r: number, g: number, b: number, a: number): number;
declare function muStrokeRoundRect(win: number, x: number, y: number, w: number, h: number, radius: number,
                                   thickness: number, r: number, g: number, b: number, a: number): number;
declare function muDrawTriangles(win: number, data: Uint8Array, r: number, g: number, b: number, a: number): number;
declare function muClipSet(win: number, x: number, y: number, w: number, h: number): number;
declare function muClipClear(win: number): number;
declare function muDrawText(win: number, font: number, x: number, y: number, text: string,
                            r: number, g: number, b: number, a: number): number;
declare function muPresent(win: number): number;

declare function muPumpEvents(cb: (t: number, a: number, b: number, c: number, d: number, s: string) => void): number;
declare function muWaitEvents(timeoutMs: number,
                              cb: (t: number, a: number, b: number, c: number, d: number, s: string) => void): number;
declare function muWakerStart(wake: () => void): number;
declare function muWakerRelease(wake: () => void): void;
declare function muWakerArm(): void;
declare function muWakerStop(): number;
declare function muWake(): void;

declare function muTextInput(win: number, enabled: number): number;
declare function muSetCursor(shape: number): number;
declare function muCacheStats(which: number): number;
declare function muTicks(): number;
declare function muRssKb(): number;
declare function muMemKb(which: number): number;
declare function muCapture(win: number, path: string): number;

declare function muImageLoad(win: number, path: string): number;
declare function muImageDecode(win: number, bytes: Uint8Array): number;
declare function muImageWidth(img: number): number;
declare function muImageHeight(img: number): number;
declare function muImageLoadWithin(win: number, path: string, coverW: number, coverH: number): number;
declare function muImageSourceWidth(img: number): number;
declare function muImageSourceHeight(img: number): number;
declare function muImageBytes(img: number): number;
declare function muImageFrames(img: number): number;
declare function muImageAnimDue(win: number): number;
declare function muImageDraw(win: number, img: number, x: number, y: number, w: number, h: number,
                             sx: number, sy: number, sw: number, sh: number, alpha: number): number;
declare function muImageClose(img: number): number;
declare function muImageCount(): number;

declare function muMediaOpen(win: number, path: string): number;
declare function muMediaProbe(win: number, path: string): number;
declare function muMediaPreview(win: number, path: string): number;
declare function muMediaLoop(win: number, path: string): number;
declare function muMediaListen(win: number, path: string): number;
declare function muMediaStill(m: number, maxSide: number): number;
declare function muMediaPoll(m: number): number;
declare function muMediaState(m: number): number;
declare function muMediaPlay(m: number): number;
declare function muMediaPause(m: number): number;
declare function muMediaRateX1000(m: number): number;
declare function muMediaSetRate(m: number, rateX1000: number): number;
declare function muMediaSeek(m: number, ms: number): number;
declare function muMediaDurationMs(m: number): number;
declare function muMediaTimeMs(m: number): number;
declare function muMediaWidth(m: number): number;
declare function muMediaHeight(m: number): number;
declare function muMediaFrames(m: number): number;
declare function muMediaSeeking(m: number): number;
declare function muMediaErrorByte(m: number, i: number): number;
declare function muMediaWaveformStart(m: number, bins: number): number;
declare function muMediaWaveformState(m: number): number;
declare function muMediaWaveformCount(m: number): number;
declare function muMediaWaveformPeakX1000(m: number, bin: number): number;
declare function muMediaWaveformErrorByte(m: number, i: number): number;
declare function muMediaDraw(win: number, m: number, x: number, y: number, w: number, h: number,
                             sx: number, sy: number, sw: number, sh: number, alpha: number): number;
declare function muMediaDrawRound(win: number, m: number, x: number, y: number, w: number, h: number,
                                  sx: number, sy: number, sw: number, sh: number, radius: number,
                                  alpha: number): number;
declare function muImageDrawRound(win: number, img: number, x: number, y: number, w: number, h: number,
                                  sx: number, sy: number, sw: number, sh: number, radius: number,
                                  alpha: number): number;
declare function muMediaClose(m: number): number;
declare function muMediaCount(): number;

declare function muRecordDeviceCount(): number;
declare function muRecordDeviceNameByte(device: number, pos: number): number;
declare function muRecordOpen(path: string, device: number): number;
declare function muRecordPoll(record: number): number;
declare function muRecordDurationMs(record: number): number;
declare function muRecordLevelX1000(record: number): number;
declare function muRecordStop(record: number): number;
declare function muRecordKeep(record: number): number;
declare function muRecordCancel(record: number): number;
declare function muRecordCount(): number;

declare function muClipboardSet(text: string): number;
declare function muClipboardPoll(): number;
declare function muClipboardByte(i: number): number;
declare function muClipboardSetFile(mime: string, path: string): number;
declare function muClipboardMediaPoll(): number;
declare function muClipboardMediaLength(): number;
declare function muClipboardMediaByte(i: number): number;
declare function muClipboardMediaSave(path: string): number;

declare function muNowMs(): number;

// Error codes mirrored from native/mullion.c.
export const ERR_INIT = -1;
export const ERR_HANDLE = -2;
export const ERR_FULL = -3;
export const ERR_PLATFORM = -4;
export const ERR_ARG = -5;
export const ERR_IO = -6;
export const ERR_DECODE = -7;
export const ERR_LIMIT = -8;
export const ERR_SIZE = -9;

export function errorName(code: number): string {
  if (code === ERR_INIT) return "not initialised";
  if (code === ERR_HANDLE) return "stale or invalid handle";
  if (code === ERR_FULL) return "handle table full";
  if (code === ERR_PLATFORM) return "platform call failed";
  if (code === ERR_ARG) return "bad argument";
  if (code === ERR_IO) return "file could not be read";
  if (code === ERR_DECODE) return "not an image this build decodes, or a damaged one";
  if (code === ERR_LIMIT) return "image too large to decode";
  if (code === ERR_SIZE) return "resource size limit reached";
  return "error " + String(code);
}

// Every fallible native call goes through this, so a failure surfaces as a thrown
// Error at the call site instead of a silently wrong handle used ten frames later.
export function check(code: number, what: string): number {
  if (code < 0) throw new Error("mullion: " + what + ": " + errorName(code));
  return code;
}

export const EV_QUIT = 1;
export const EV_MOUSE_DOWN = 2;
export const EV_MOUSE_UP = 3;
export const EV_MOUSE_MOVE = 4;
export const EV_WHEEL = 5;
export const EV_KEY_DOWN = 6;
export const EV_KEY_UP = 7;
export const EV_TEXT = 8;
export const EV_RESIZE = 9;
export const EV_WINDOW_CLOSE = 10;
export const EV_FOCUS_IN = 11;
export const EV_FOCUS_OUT = 12;
export const EV_MOUSE_LEAVE = 13;
export const EV_TRAY = 19;

export const CURSOR_DEFAULT = 0;
export const CURSOR_POINTER = 1;
export const CURSOR_TEXT = 2;
export const CURSOR_RESIZE_NS = 3;

/** Whether `win` holds keyboard focus right now, as the window system sees it. */
export function windowFocused(win: number): boolean {
  return check(muWindowFocused(win), "window focused") !== 0;
}

/** Test hook: queue a window focus event through the real native event path. */
export function focusPush(win: number, gained: boolean): void {
  check(muFocusPush(win, gained ? 1 : 0), "focus push");
}
/** Test hook: queue a close request through the real native event path. */
export function windowClosePush(win: number): void {
  check(muWindowClosePush(win), "window close push");
}

export function init(): void { check(muInit(), "init"); }
/** The name the desktop knows the app by (Wayland app_id, X11 WM_CLASS).
 *  Only before `init`; a SDL_APP_ID in the environment wins over it. */
export function setAppId(id: string): void { check(muSetAppId(id), "set app id"); }
/** The app id SDL will give the desktop; empty when none was set. */
export function appId(): string {
  const bytes: number[] = [];
  for (let i = 0; ; i++) {
    const b = muAppIdByte(i);
    if (b < 0) break;
    bytes.push(b);
  }
  return decodeUtf8(bytes);
}
export function quit(): void { muQuit(); }

/** `transparent` opens a see-through window: wherever its paint is translucent
 *  the desktop shows through, blurred if the compositor blurs. */
export function windowCreate(w: number, h: number, title: string, resizable: boolean,
                             transparent: boolean = false): number {
  return check(muWindowCreate(w, h, title, resizable ? 1 : 0, transparent ? 1 : 0), "window create");
}
export function windowDestroy(win: number): void { check(muWindowDestroy(win), "window destroy"); }
export function windowWidth(win: number): number { return check(muWindowWidth(win), "window width"); }
export function windowHeight(win: number): number { return check(muWindowHeight(win), "window height"); }
export function windowScale(win: number): number { return check(muWindowScaleX1000(win), "window scale") / 1000; }
export function windowSetTitle(win: number, title: string): void { check(muWindowSetTitle(win, title), "set title"); }
/** The smallest the user may make the window, in logical pixels; 0 for none. */
export function windowSetMinSize(win: number, w: number, h: number): void {
  check(muWindowSetMinSize(win, w, h), "set minimum size");
}
export function windowMinWidth(win: number): number { return check(muWindowMinWidth(win), "window minimum width"); }
export function windowMinHeight(win: number): number { return check(muWindowMinHeight(win), "window minimum height"); }
/** Test hook: resize the window as a compositor would; SDL keeps it within
 *  the minimum, and the resize reaches the app as an event. */
export function windowSetSize(win: number, w: number, h: number): void {
  check(muWindowSetSize(win, w, h), "set window size");
}
/** Ask the desktop to raise and focus a window. Policy may refuse the request,
 *  so notification activation treats false as recoverable. */
export function windowRaise(win: number): boolean { return muWindowRaise(win) >= 0; }
export function windowHide(win: number): void { check(muWindowHide(win), "window hide"); }
export function windowShow(win: number): void { check(muWindowShow(win), "window show"); }
export function windowVisible(win: number): boolean {
  return check(muWindowVisible(win), "window visible") !== 0;
}

// --------------------------------------------------------------------- tray

/** Raw creation result: a handle, or a recoverable negative code when this
 *  desktop does not offer a system tray. */
export function trayCreate(iconPath: string, tooltip: string): number {
  return muTrayCreate(iconPath, tooltip);
}
export function trayDestroy(tray: number): void { check(muTrayDestroy(tray), "tray destroy"); }
export function trayEntryAdd(tray: number, kind: number, label: string,
                             enabled: boolean, checked: boolean): number {
  return muTrayEntryAdd(tray, kind, label, enabled ? 1 : 0, checked ? 1 : 0);
}
export function trayEntryRemove(entry: number): void {
  check(muTrayEntryRemove(entry), "tray entry remove");
}
export function trayEntrySetLabel(entry: number, label: string): void {
  check(muTrayEntrySetLabel(entry, label), "tray entry label");
}
export function trayEntrySetEnabled(entry: number, enabled: boolean): void {
  check(muTrayEntrySetEnabled(entry, enabled ? 1 : 0), "tray entry enabled");
}
export function trayEntrySetChecked(entry: number, checked: boolean): void {
  check(muTrayEntrySetChecked(entry, checked ? 1 : 0), "tray entry checked");
}
export function trayEntryEnabled(entry: number): boolean {
  return check(muTrayEntryEnabled(entry), "tray entry enabled") !== 0;
}
export function trayEntryChecked(entry: number): boolean {
  return check(muTrayEntryChecked(entry), "tray entry checked") !== 0;
}
export function trayEntryKind(entry: number): number {
  return check(muTrayEntryKind(entry), "tray entry kind");
}
export function trayEntryByte(entry: number, pos: number): number {
  return muTrayEntryByte(entry, pos);
}
export function trayCount(): number { return check(muTrayCount(), "tray count"); }
export function trayEntryCount(tray: number): number {
  return check(muTrayEntryCount(tray), "tray entry count");
}
export function trayEntryNth(tray: number, nth: number): number {
  return check(muTrayEntryNth(tray, nth), "tray entry nth");
}
export function trayEntryClick(entry: number): void {
  check(muTrayEntryClick(entry), "tray entry click");
}

export function fontOpen(name: string, sizePt: number): number {
  return check(muFontOpen(name, sizePt), "font open '" + name + "'");
}
/** Attach `fallback` and transfer its ownership to `font`; the fallback handle
 *  must not be used or closed after this succeeds. */
export function fontAddFallback(font: number, fallback: number): void {
  check(muFontAddFallback(font, fallback), "font fallback");
}
/** Open a fallback directly into `font`'s owned chain without allocating a
 *  public handle for the fallback face. */
export function fontAddFallbackPath(font: number, name: string, sizePt: number): void {
  check(muFontAddFallbackPath(font, name, sizePt), "font fallback '" + name + "'");
}
export function fontLineHeight(font: number): number { return check(muFontLineHeight(font), "line height"); }
export function fontAscent(font: number): number { return check(muFontAscent(font), "ascent"); }
export function fontClose(font: number): void { check(muFontClose(font), "font close"); }
export function textWidth(font: number, text: string): number { return check(muTextWidth(font, text), "measure"); }
export function textFit(font: number, text: string, maxW: number): number {
  return check(muTextFit(font, text, maxW), "fit");
}

export function clear(win: number, r: number, g: number, b: number, a: number = 255): void { check(muClear(win, r, g, b, a), "clear"); }
export function fillRect(win: number, x: number, y: number, w: number, h: number,
                         r: number, g: number, b: number, a: number): void {
  check(muFillRect(win, x, y, w, h, r, g, b, a), "fill rect");
}
export function fillRoundRect(win: number, x: number, y: number, w: number, h: number, radius: number,
                              r: number, g: number, b: number, a: number): void {
  check(muFillRoundRect(win, x, y, w, h, radius, r, g, b, a), "fill round rect");
}
export function strokeRect(win: number, x: number, y: number, w: number, h: number, thickness: number,
                           r: number, g: number, b: number, a: number): void {
  check(muStrokeRect(win, x, y, w, h, thickness, r, g, b, a), "stroke rect");
}
/** A border that follows a rounded rectangle's corners. */
export function strokeRoundRect(win: number, x: number, y: number, w: number, h: number, radius: number,
                                thickness: number, r: number, g: number, b: number, a: number): void {
  check(muStrokeRoundRect(win, x, y, w, h, radius, thickness, r, g, b, a), "stroke round rect");
}
/** Triangles in one colour: `data` is packed little-endian float32 (x, y,
 *  coverage) triples in window logical pixels, three vertices a triangle;
 *  each vertex is drawn at `a * coverage`. */
export function drawTriangles(win: number, data: Uint8Array, r: number, g: number, b: number, a: number): void {
  check(muDrawTriangles(win, data, r, g, b, a), "draw triangles");
}
export function clipSet(win: number, x: number, y: number, w: number, h: number): void {
  check(muClipSet(win, x, y, w, h), "clip");
}
export function clipClear(win: number): void { check(muClipClear(win), "clip clear"); }
export function drawText(win: number, font: number, x: number, y: number, text: string,
                         r: number, g: number, b: number, a: number): number {
  return check(muDrawText(win, font, x, y, text, r, g, b, a), "draw text");
}
export function present(win: number): void { check(muPresent(win), "present"); }

export function pumpEvents(cb: (t: number, a: number, b: number, c: number, d: number, s: string) => void): number {
  return check(muPumpEvents(cb), "pump");
}
export function waitEvents(timeoutMs: number,
                           cb: (t: number, a: number, b: number, c: number, d: number, s: string) => void): number {
  return check(muWaitEvents(timeoutMs, cb), "wait");
}

/** Start the waker thread, which calls `onWake` on scriptc's loop when SDL has
 *  something to deliver. Returns 1 when it watches the display connection, 0
 *  when it watches only its own eventfd (offscreen driver, or no window yet),
 *  negative on failure. The registration keeps the loop alive until
 *  `wakerRelease` is called with the same function. */
export function wakerStart(onWake: () => void): number { return muWakerStart(onWake); }
/** Drop the registration `wakerStart` made; pass the same function value.
 *  Stop the waker first. */
export function wakerRelease(onWake: () => void): void { muWakerRelease(onWake); }
/** Let the waker fire once more; call it before each sleep. */
export function wakerArm(): void { muWakerArm(); }
/** Stop and join the waker thread. Safe to call when it is not running. */
export function wakerStop(): void { muWakerStop(); }
/** Wake the loop's sleep as if SDL had an event to deliver. */
export function wake(): void { muWake(); }

export function textInput(win: number, enabled: boolean): void { check(muTextInput(win, enabled ? 1 : 0), "text input"); }
/** Best effort: a platform with no cursor concept (or a headless driver) is not
 *  a reason to bring the app down over a pointer shape. */
export function setCursor(shape: number): void { muSetCursor(shape); }
export function cacheHits(): number { return muCacheStats(0); }
export function cacheMisses(): number { return muCacheStats(1); }
export function cacheEvictions(): number { return muCacheStats(2); }
export function ticks(): number { return muTicks(); }
export function rssKb(): number { return muRssKb(); }
/** Fair share of every page this process touches, shared libraries included. */
export function pssKb(): number { return muMemKb(1); }
/** Pages this process alone dirtied — the honest cost of the app itself. */
export function privateKb(): number { return muMemKb(2); }
/** Anonymous (heap/stack) share: the runtime's own allocations. */
export function anonKb(): number { return muMemKb(3); }
/** Live heap: what the program holds from malloc, not what the OS has
 *  mapped. The number to watch for a leak. */
export function heapKb(): number { return muMemKb(4); }
export function capture(win: number, path: string): void { check(muCapture(win, path), "capture"); }


// ------------------------------------------------------------------ images

/** Decode a PNG or JPEG off disk and upload it to `win`. Textures belong to a
 *  renderer, so an image drawn into a second window must be loaded again. */
export function imageLoad(win: number, path: string): number {
  return check(muImageLoad(win, path), "image load '" + path + "'");
}
/** The same load without the throw: a handle, or the negative code saying
 *  why not (ERR_IO unreadable, ERR_DECODE undecodable, ERR_LIMIT too large).
 *  For callers that want to fall back in place rather than abort. */
export function imageTry(win: number, path: string): number { return muImageLoad(win, path); }
/** imageTry for a picture shown in a box of `coverW` x `coverH` physical
 *  pixels: one larger than that both ways keeps only the pixels it takes to
 *  cover the box. 0 for either side keeps them all. */
export function imageTryWithin(win: number, path: string, coverW: number, coverH: number): number {
  return muImageLoadWithin(win, path, coverW, coverH);
}
/** The picture's own size, which a shrunk image no longer has. */
export function imageSourceWidth(img: number): number { return check(muImageSourceWidth(img), "image source width"); }
export function imageSourceHeight(img: number): number { return check(muImageSourceHeight(img), "image source height"); }
/** Bytes the image holds: its texture, and an animation's frames. */
export function imageBytes(img: number): number { return check(muImageBytes(img), "image bytes"); }
/** Frames the image has: 1 for a still picture, more for a GIF, APNG or
 *  WebP that moves. An animation plays by itself wherever it is drawn. */
export function imageFrames(img: number): number { return check(muImageFrames(img), "image frames"); }
/** Milliseconds until an animation drawn into `win` since the last ask shows
 *  its next frame; 0 when due now, negative when none was drawn. */
export function imageAnimDue(win: number): number { return muImageAnimDue(win); }
export function imageDecode(win: number, bytes: Uint8Array): number {
  return check(muImageDecode(win, bytes), "image decode");
}
export function imageWidth(img: number): number { return check(muImageWidth(img), "image width"); }
export function imageHeight(img: number): number { return check(muImageHeight(img), "image height"); }
export function imageDraw(win: number, img: number, x: number, y: number, w: number, h: number,
                          sx: number, sy: number, sw: number, sh: number, alpha: number): void {
  check(muImageDraw(win, img, x, y, w, h, sx, sy, sw, sh, alpha), "image draw");
}
/** imageDraw with the corners rounded to `radius`, the rim smoothed. */
export function imageDrawRound(win: number, img: number, x: number, y: number, w: number, h: number,
                               sx: number, sy: number, sw: number, sh: number, radius: number,
                               alpha: number): void {
  check(muImageDrawRound(win, img, x, y, w, h, sx, sy, sw, sh, radius, alpha), "image draw");
}
export function imageClose(img: number): void { check(muImageClose(img), "image close"); }
export function imageCount(): number { return muImageCount(); }

// ------------------------------------------------------------------- media

export const MEDIA_LOADING = 0;
export const MEDIA_PAUSED = 1;
export const MEDIA_PLAYING = 2;
export const MEDIA_ENDED = 3;
export const MEDIA_FAILED = -1;

/** Open a local audio or video file for playback into `win`, paused. The
 *  handle, or the negative code saying why not (ERR_FULL: every player slot
 *  is taken). What the file turns out to be arrives through `mediaPoll`. */
export function mediaOpen(win: number, path: string): number { return muMediaOpen(win, path); }
/** Open a file only to measure it: length and waveform, with no sound device
 *  and no picture. The handle is otherwise a player's. */
export function mediaProbe(win: number, path: string): number { return muMediaProbe(win, path); }
/** Opens with a picture but no sound; the handle or a negative MU_ERR_* code. */
export function mediaPreview(win: number, path: string): number { return muMediaPreview(win, path); }
/** Open a clip silent and playing, starting over at its end, like a GIF. */
export function mediaLoop(win: number, path: string): number { return muMediaLoop(win, path); }
export function mediaListen(win: number, path: string): number { return muMediaListen(win, path); }
/** A new image of the frame showing, at most `maxSide` on its longer side;
 *  negative before the first frame. The caller closes it. */
export function mediaStill(m: number, maxSide: number): number { return muMediaStill(m, maxSide); }
/** Serve the player's pending work: stream info, frames, the end, a failure.
 *  Returns whether anything visible changed. */
export function mediaPoll(m: number): boolean { return check(muMediaPoll(m), "media poll") !== 0; }
/** One of the MEDIA_* states, or a negative error code for a stale handle. */
export function mediaState(m: number): number { return muMediaState(m); }
export function mediaPlay(m: number): number { return muMediaPlay(m); }
export function mediaPause(m: number): number { return muMediaPause(m); }
/** Playback rate as a fixed-point scalar; 1000 is normal speed. */
export function mediaRateX1000(m: number): number {
  return check(muMediaRateX1000(m), "media rate");
}
/** Set playback rate from 250 (0.25x) through 4000 (4x). */
export function mediaSetRate(m: number, rateX1000: number): number {
  return muMediaSetRate(m, rateX1000);
}
/** Absolute, frame-exact; ERR_ARG before the file's streams are known. */
export function mediaSeek(m: number, ms: number): number { return muMediaSeek(m, ms); }
export function mediaDurationMs(m: number): number { return check(muMediaDurationMs(m), "media duration"); }
export function mediaTimeMs(m: number): number { return check(muMediaTimeMs(m), "media time"); }
/** Frame size; 0 by 0 for audio, and until the streams are known. */
export function mediaWidth(m: number): number { return check(muMediaWidth(m), "media width"); }
export function mediaHeight(m: number): number { return check(muMediaHeight(m), "media height"); }
/** Frames uploaded so far: a way to know the picture has changed. */
export function mediaFrames(m: number): number { return check(muMediaFrames(m), "media frames"); }
/** Whether a seek is still landing: the clock may already read the target
 *  while the picture still shows where playback was. */
export function mediaSeeking(m: number): boolean { return check(muMediaSeeking(m), "media seeking") !== 0; }
/** Why the player failed; empty while it has not. */
export function mediaError(m: number): string {
  const bytes: number[] = [];
  for (let i = 0; ; i++) {
    const b = muMediaErrorByte(m, i);
    if (b < 0) break;
    bytes.push(b);
  }
  return decodeUtf8(bytes);
}
/** Start one asynchronous, player-owned waveform analysis. Eight through 256
 *  peak bins are supported; repeating the same request is harmless. */
export function mediaWaveformStart(m: number, bins: number): number {
  return muMediaWaveformStart(m, bins);
}
/** 0 not requested, 1 analyzing, 2 ready, -1 failed. */
export function mediaWaveformState(m: number): number { return muMediaWaveformState(m); }
export function mediaWaveformCount(m: number): number {
  return check(muMediaWaveformCount(m), "media waveform count");
}
/** One normalized peak, from 0 through 1000. */
export function mediaWaveformPeakX1000(m: number, bin: number): number {
  return check(muMediaWaveformPeakX1000(m, bin), "media waveform peak");
}
export function mediaWaveformError(m: number): string {
  const bytes: number[] = [];
  for (let i = 0; ; i++) {
    const b = muMediaWaveformErrorByte(m, i);
    if (b < 0) break;
    bytes.push(b);
  }
  return decodeUtf8(bytes);
}
/** Same contract as `imageDraw`; draws nothing before the first frame. */
export function mediaDraw(win: number, m: number, x: number, y: number, w: number, h: number,
                          sx: number, sy: number, sw: number, sh: number, alpha: number): number {
  return muMediaDraw(win, m, x, y, w, h, sx, sy, sw, sh, alpha);
}
export function mediaDrawRound(win: number, m: number, x: number, y: number, w: number, h: number,
                               sx: number, sy: number, sw: number, sh: number, radius: number,
                               alpha: number): number {
  return muMediaDrawRound(win, m, x, y, w, h, sx, sy, sw, sh, radius, alpha);
}
export function mediaClose(m: number): number { return muMediaClose(m); }
export function mediaCount(): number { return muMediaCount(); }

// --------------------------------------------------------------- recording

/** Refresh and return the current recording-device snapshot. */
export function recordDeviceCount(): number {
  return check(muRecordDeviceCount(), "recording devices");
}
/** UTF-8 byte access for one device name; -1 marks the end. */
export function recordDeviceNameByte(device: number, pos: number): number {
  return muRecordDeviceNameByte(device, pos);
}
/** Begin 48 kHz mono PCM recording to a new WAV path. `device` is -1 for the
 *  default or an index in the most recent device snapshot. */
export function recordOpen(path: string, device: number): number { return muRecordOpen(path, device); }
/** Drain captured samples into the file. */
export function recordPoll(record: number): number { return muRecordPoll(record); }
export function recordDurationMs(record: number): number {
  return check(muRecordDurationMs(record), "recording duration");
}
/** Most recently drained peak, from 0 through 1000. */
export function recordLevelX1000(record: number): number {
  return check(muRecordLevelX1000(record), "recording level");
}
/** Finalize the WAV and release the device. */
export function recordStop(record: number): number { return muRecordStop(record); }
/** Transfer a finalized WAV out of recorder ownership. */
export function recordKeep(record: number): number { return muRecordKeep(record); }
/** Release the device and remove the partial file. */
export function recordCancel(record: number): number { return muRecordCancel(record); }
export function recordCount(): number { return muRecordCount(); }

// --------------------------------------------------------------- clipboard

export function clipboardSet(text: string): void { check(muClipboardSet(text), "clipboard set"); }

/** Two-step by necessity: the FFI returns scalars only, so the text is staged
 *  natively and copied out a byte at a time. Callers should treat this as a
 *  syscall, not a property -- read it on paste, not every frame. */
export function clipboardGet(): string {
  const n = muClipboardPoll();
  if (n <= 0) return "";
  const bytes: number[] = [];
  for (let i = 0; i < n; i++) bytes.push(muClipboardByte(i));
  return decodeUtf8(bytes);
}

/** Puts a file's bytes on the clipboard as `mime`, for example a picture as
 *  "image/png". */
export function clipboardSetFile(mime: string, path: string): void {
  check(muClipboardSetFile(mime, path), "clipboard set file");
}

/** What the clipboard holds besides text. */
export class ClipboardMedia {
  /** "image" for a picture, "files" for files copied in a file manager, ""
   *  for neither. */
  kind: string = "";
  /** For a picture, the file extension its format takes: png, jpg, webp, gif. */
  extension: string = "";
  /** For copied files, their paths. */
  files: string[] = [];
}

const MEDIA_EXTENSIONS = ["", "png", "jpg", "webp", "gif"];

/** Looks for a picture or copied files on the clipboard. A picture stays
 *  staged until the next look, to be written with `clipboardMediaSave`. Like
 *  `clipboardGet`, read it on paste, not every frame. */
export function clipboardMedia(): ClipboardMedia {
  const out = new ClipboardMedia();
  const kind = muClipboardMediaPoll();
  if (kind >= 1 && kind <= 4) {
    out.kind = "image";
    out.extension = MEDIA_EXTENSIONS[kind]!;
  } else if (kind === 5) {
    const n = muClipboardMediaLength();
    let line = "";
    for (let i = 0; i <= n; i++) {
      const c = i < n ? muClipboardMediaByte(i) : 10;
      if (c === 10 || c === 13) {
        const path = fileUriPath(line);
        if (path.length > 0) out.files.push(path);
        line = "";
      } else {
        line += String.fromCharCode(c);
      }
    }
    if (out.files.length > 0) out.kind = "files";
  }
  return out;
}

/** Writes the staged picture to `path`, which must not exist yet. Returns
 *  whether it was written. */
export function clipboardMediaSave(path: string): boolean { return muClipboardMediaSave(path) === 0; }

/** The local path a file:// URI names, percent-escapes decoded; "" for any
 *  other line of a uri-list (a comment, another scheme, another host). */
export function fileUriPath(uri: string): string {
  let rest = "";
  if (uri.startsWith("file:///")) rest = uri.substring(7);
  else if (uri.startsWith("file://localhost/")) rest = uri.substring(16);
  else return "";
  const bytes: number[] = [];
  let i = 0;
  while (i < rest.length) {
    const c = rest.charCodeAt(i);
    if (c === 37 && i + 2 < rest.length) {
      const v = parseInt(rest.substring(i + 1, i + 3), 16);
      if (!isNaN(v)) { bytes.push(v); i += 3; continue; }
    }
    bytes.push(c & 0xff);
    i++;
  }
  return decodeUtf8(bytes);
}

/** The clipboard hands back UTF-8; strings here are UTF-16, so multi-byte
 *  sequences have to be folded rather than copied byte-for-byte. */
export function decodeUtf8(b: number[]): string {
  let out = "";
  let i = 0;
  while (i < b.length) {
    const c = b[i]!;
    let cp = 0;
    let extra = 0;
    if (c < 0x80) { cp = c; extra = 0; }
    else if ((c & 0xe0) === 0xc0) { cp = c & 0x1f; extra = 1; }
    else if ((c & 0xf0) === 0xe0) { cp = c & 0x0f; extra = 2; }
    else if ((c & 0xf8) === 0xf0) { cp = c & 0x07; extra = 3; }
    else { i++; continue; }                       // stray continuation byte
    if (i + extra >= b.length) break;
    for (let k = 1; k <= extra; k++) cp = (cp << 6) | (b[i + k]! & 0x3f);
    i += extra + 1;
    if (cp > 0xffff) {
      cp -= 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    } else {
      out += String.fromCharCode(cp);
    }
  }
  return out;
}

// ------------------------------------------------------------------ timing

/** Monotonic milliseconds since init. A double rather than the int32 `ticks()`
 *  returns, so animation clocks stay exact past the 24 days that would wrap. */
export function nowMs(): number { return muNowMs(); }

// ---------------------------------------------------------------- networking

declare function muHttpBegin(method: string, url: string, headers: string,
                             body: string, outPath: string): number;
declare function muHttpPoll(handle: number): number;
declare function muHttpClose(handle: number): number;
declare function muHttpActive(): number;

/** Start a request. Returns a handle, or a negative code if it could not be
 *  started at all. `headers` is a raw block with each line CRLF-terminated;
 *  the response body is written to `outPath`. */
export function httpBegin(method: string, url: string, headers: string,
                          body: string, outPath: string): number {
  return muHttpBegin(method, url, headers, body, outPath);
}

/** 0 while in flight, the HTTP status once complete, negative on failure. */
export function httpPoll(handle: number): number { return muHttpPoll(handle); }
export function httpClose(handle: number): number { return muHttpClose(handle); }
export function httpActive(): number { return muHttpActive(); }

declare function muWsOpen(url: string, headers: string): number;
declare function muWsState(handle: number): number;
declare function muWsSend(handle: number, text: string): number;
declare function muWsDropped(handle: number): number;
declare function muWsPending(handle: number): number;
declare function muWsTake(handle: number, path: string): number;
declare function muWsClose(handle: number): number;
declare function muWsActive(): number;

/** Open a WebSocket. Returns a handle, or a negative code. `headers` is a raw
 *  block with each line CRLF-terminated. */
export function wsOpen(url: string, headers: string): number { return muWsOpen(url, headers); }
/** 0 connecting, 1 open, 2 closed, negative on failure. */
export function wsState(handle: number): number { return muWsState(handle); }
export function wsSend(handle: number, text: string): number { return muWsSend(handle, text); }
/** Byte length of the next queued message, 0 if none. */
/** Cumulative count of messages this socket refused for exceeding the size
 *  ceiling. A reply that never arrives is otherwise indistinguishable from one
 *  that is merely slow. */
export function wsDropped(handle: number): number { return muWsDropped(handle); }
export function wsPending(handle: number): number { return muWsPending(handle); }
/** Write the next message to `path` and pop it; returns its byte length. */
export function wsTake(handle: number, path: string): number { return muWsTake(handle, path); }
export function wsClose(handle: number): number { return muWsClose(handle); }
export function wsActive(): number { return muWsActive(); }


// ------------------------------------------------------------------ files

// A drop is a begin, one file per path in the order dropped, then a complete.
export const EV_DROP_BEGIN = 14;
export const EV_DROP_FILE = 15;
export const EV_DROP_COMPLETE = 16;
// A chooser request answers with one file per chosen path, then done. Done's
// count is zero on cancel; its status is negative when the platform failed,
// with the reason in the text.
export const EV_PICK_FILE = 17;
export const EV_PICK_DONE = 18;

declare function muDialogOpen(win: number, mode: number, allowMany: number, filters: string, location: string): number;
declare function muDialogResolve(req: number, list: string, status: number): number;
declare function muDropPush(win: number, kind: number, path: string): number;
declare function muOpenPath(win: number, reveal: number, path: string): number;
declare function muOpenUrl(win: number, url: string): number;
declare function muNotificationPost(id: string, title: string, body: string,
                                    target: string, priority: number): number;
declare function muNotificationPostIcon(id: string, title: string, body: string,
                                        target: string, priority: number, icon: string): number;
declare function muNotificationRemove(id: string): number;
declare function muNotificationPoll(): number;
declare function muNotificationActionByte(which: number, pos: number): number;
declare function muNotificationActionTake(): number;
declare function muNotificationTestCount(): number;
declare function muNotificationTestByte(index: number, which: number, pos: number): number;
declare function muNotificationTestInvoke(id: string, action: string, target: string): number;

export const DIALOG_OPEN = 0;
export const DIALOG_SAVE = 1;
export const DIALOG_FOLDER = 2;

/** Ask the desktop for a path: existing files, a place to save one, or
 *  folders. Returns a request handle, or a negative code the caller reports
 *  through its own error path -- a chooser that cannot open is the app's
 *  business, not a reason to abort. */
export function dialogOpen(win: number, mode: number, allowMany: boolean, filters: string,
                           location: string): number {
  return muDialogOpen(win, mode, allowMany ? 1 : 0, filters, location);
}
/** Test hook: answer an outstanding request. Only reaches a request when the
 *  process runs under MULLION_DIALOG_TEST; otherwise the platform answers. */
export function dialogResolve(req: number, list: string, status: number): number {
  return muDialogResolve(req, list, status);
}
/** Open a local file with its default application, or reveal it in the file
 *  manager. Answers as a request: done with count 1 on success, 0 when the
 *  user backed out, failed with a reason. Negative codes are the caller's to
 *  report -- ARG when the path is not an absolute, openable local file. */
export function openPath(win: number, reveal: boolean, path: string): number {
  return muOpenPath(win, reveal ? 1 : 0, path);
}

/** Hand an http or https link to the desktop's browser; anything else is
 *  refused (-5). A request handle like openPath's, answered the same way. */
export function openUrl(win: number, url: string): number {
  return muOpenUrl(win, url);
}
/** Test hook: queue a drop as the compositor would. kind 0 begin, 1 file, 2 complete. */
export function dropPush(win: number, kind: number, path: string): void {
  check(muDropPush(win, kind, path), "drop");
}


// --------------------------------------------------------- notifications

/** Post/replace and remove return raw codes because a desktop with no session
 *  bus is a recoverable application condition, not a runtime abort. */
export function notificationPost(id: string, title: string, body: string,
                                 target: string, priority: number): number {
  return muNotificationPost(id, title, body, target, priority);
}
/** As notificationPost, with a PNG or JPEG file shown beside the text. A file
 *  that cannot be read, or over 2 MiB, is left out; the rest is still posted. */
export function notificationPostIcon(id: string, title: string, body: string,
                                     target: string, priority: number, icon: string): number {
  return muNotificationPostIcon(id, title, body, target, priority, icon);
}
export function notificationRemove(id: string): number { return muNotificationRemove(id); }
/** 1 has one action ready, 0 has none, negative means the bus was lost. */
export function notificationPoll(): number { return muNotificationPoll(); }
export function notificationActionByte(which: number, pos: number): number {
  return muNotificationActionByte(which, pos);
}
export function notificationActionTake(): number { return muNotificationActionTake(); }

/** Deterministic hooks available only with MULLION_NOTIFICATION_TEST. */
export function notificationTestCount(): number { return muNotificationTestCount(); }
export function notificationTestByte(index: number, which: number, pos: number): number {
  return muNotificationTestByte(index, which, pos);
}
export function notificationTestInvoke(id: string, action: string, target: string): number {
  return muNotificationTestInvoke(id, action, target);
}
