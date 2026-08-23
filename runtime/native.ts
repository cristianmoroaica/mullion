// The single place ambient FFI declarations live. scriptc roots its program at
// the entry file and does not follow tsconfig `include` or triple-slash
// references, so ambients declared in a shared *global* file are invisible;
// declaring them in a module and exporting typed wrappers is the arrangement
// that actually resolves. The wrappers are one-liners that LLVM inlines away.

declare function muInit(): number;
declare function muQuit(): number;

declare function muWindowCreate(w: number, h: number, title: string, resizable: number): number;
declare function muWindowDestroy(win: number): number;
declare function muWindowWidth(win: number): number;
declare function muWindowHeight(win: number): number;
declare function muWindowScaleX1000(win: number): number;
declare function muWindowSetTitle(win: number, title: string): number;

declare function muFontOpen(name: string, sizePt: number): number;
declare function muFontAddFallback(font: number, fallback: number): number;
declare function muFontLineHeight(font: number): number;
declare function muFontAscent(font: number): number;
declare function muFontClose(font: number): number;
declare function muTextWidth(font: number, text: string): number;
declare function muTextFit(font: number, text: string, maxW: number): number;

declare function muClear(win: number, r: number, g: number, b: number): number;
declare function muFillRect(win: number, x: number, y: number, w: number, h: number,
                            r: number, g: number, b: number, a: number): number;
declare function muFillRoundRect(win: number, x: number, y: number, w: number, h: number, radius: number,
                                 r: number, g: number, b: number, a: number): number;
declare function muStrokeRect(win: number, x: number, y: number, w: number, h: number, thickness: number,
                              r: number, g: number, b: number, a: number): number;
declare function muClipSet(win: number, x: number, y: number, w: number, h: number): number;
declare function muClipClear(win: number): number;
declare function muDrawText(win: number, font: number, x: number, y: number, text: string,
                            r: number, g: number, b: number, a: number): number;
declare function muPresent(win: number): number;

declare function muPumpEvents(cb: (t: number, a: number, b: number, c: number, d: number, s: string) => void): number;
declare function muWaitEvents(timeoutMs: number,
                              cb: (t: number, a: number, b: number, c: number, d: number, s: string) => void): number;

declare function muTextInput(win: number, enabled: number): number;
declare function muSetCursor(shape: number): number;
declare function muCacheStats(which: number): number;
declare function muTicks(): number;
declare function muRssKb(): number;
declare function muMemKb(which: number): number;
declare function muCapture(win: number, path: string): number;

// Error codes mirrored from native/mullion.c.
export const ERR_INIT = -1;
export const ERR_HANDLE = -2;
export const ERR_FULL = -3;
export const ERR_PLATFORM = -4;
export const ERR_ARG = -5;

export function errorName(code: number): string {
  if (code === ERR_INIT) return "not initialised";
  if (code === ERR_HANDLE) return "stale or invalid handle";
  if (code === ERR_FULL) return "handle table full";
  if (code === ERR_PLATFORM) return "platform call failed";
  if (code === ERR_ARG) return "bad argument";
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

export const CURSOR_DEFAULT = 0;
export const CURSOR_POINTER = 1;
export const CURSOR_TEXT = 2;
export const CURSOR_RESIZE_NS = 3;

export function init(): void { check(muInit(), "init"); }
export function quit(): void { muQuit(); }

export function windowCreate(w: number, h: number, title: string, resizable: boolean): number {
  return check(muWindowCreate(w, h, title, resizable ? 1 : 0), "window create");
}
export function windowDestroy(win: number): void { check(muWindowDestroy(win), "window destroy"); }
export function windowWidth(win: number): number { return check(muWindowWidth(win), "window width"); }
export function windowHeight(win: number): number { return check(muWindowHeight(win), "window height"); }
export function windowScale(win: number): number { return check(muWindowScaleX1000(win), "window scale") / 1000; }
export function windowSetTitle(win: number, title: string): void { check(muWindowSetTitle(win, title), "set title"); }

export function fontOpen(name: string, sizePt: number): number {
  return check(muFontOpen(name, sizePt), "font open '" + name + "'");
}
export function fontAddFallback(font: number, fallback: number): void {
  check(muFontAddFallback(font, fallback), "font fallback");
}
export function fontLineHeight(font: number): number { return check(muFontLineHeight(font), "line height"); }
export function fontAscent(font: number): number { return check(muFontAscent(font), "ascent"); }
export function fontClose(font: number): void { check(muFontClose(font), "font close"); }
export function textWidth(font: number, text: string): number { return check(muTextWidth(font, text), "measure"); }
export function textFit(font: number, text: string, maxW: number): number {
  return check(muTextFit(font, text, maxW), "fit");
}

export function clear(win: number, r: number, g: number, b: number): void { check(muClear(win, r, g, b), "clear"); }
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
export function capture(win: number, path: string): void { check(muCapture(win, path), "capture"); }
