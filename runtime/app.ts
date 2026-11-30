// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The application loop.
//
// The loop sleeps when nothing is happening, so an idle window costs no CPU and
// no wakeups. That is deliberate: a native binary that spins a 60 Hz render
// loop over a static screen would give up most of the efficiency this project
// exists to demonstrate.
//
// It sleeps inside scriptc's event loop (`sleep` in sleep.ts), so node:
// callbacks (child processes, servers, file watches, setTimeout) run while a
// window is open. `run()` therefore returns before the first frame: code after
// it at top level runs first. When the last window closes, the process exits,
// even if a server is still listening.

import { Color, Node, TAG_SCROLL, Tree, rgb } from "./dom.js";
import {
  CARET_END,
  Dispatch,
  input,
  carryScroll,
  scrollKeyToEnd,
  SCROLL_END,
  findByKey,
  hitTop,
  keyDown,
  settlePopovers,
  mouseDown,
  mouseMove,
  mouseUp,
  pointerLeft,
  screenOrigin,
  contextPress,
  hovering,
  onPaste,
  refreshHover,
  textInput as dispatchTextInput,
  wheel
} from "./events.js";
import { closeAll, setScale } from "./fonts.js";
import { begin, flushImageErrors, imageFrameDone, loopFrameDone, useImageWindow } from "./elements.js";
import { count as mediaCount, tick as mediaTick, useMediaWindow } from "./media.js";
import {
  invokeForTest as notificationInvokeForTest,
  tick as notificationsTick,
} from "./notifications.js";
import {
  clickForTest as trayClickForTest,
  count as trayCount,
  dispatchClick as trayDispatchClick,
  disposeAll as trayDisposeAll,
} from "./tray.js";
import { busy as recordingBusy, tick as recordingTick } from "./recording.js";
import { layout, lineLeft, trimEnd, wrapStats } from "./layout.js";
import { lineHeight as fontLineHeight, width as textWidth } from "./fonts.js";
import {
  EV_DROP_BEGIN,
  EV_DROP_COMPLETE,
  EV_DROP_FILE,
  EV_FOCUS_IN,
  EV_FOCUS_OUT,
  EV_KEY_DOWN,
  EV_KEY_UP,
  EV_MOUSE_DOWN,
  EV_MOUSE_LEAVE,
  EV_MOUSE_MOVE,
  EV_MOUSE_UP,
  EV_PICK_DONE,
  EV_PICK_FILE,
  EV_QUIT,
  EV_RESIZE,
  EV_TEXT,
  EV_TRAY,
  EV_WHEEL,
  EV_WINDOW_CLOSE,
  appId,
  cacheHits,
  cacheMisses,
  init,
  quit,
  setAppId,
  anonKb as nativeAnonKb,
  capture,
  dropPush,
  focusPush,
  present,
  pumpEvents,
  privateKb as nativePrivateKb,
  heapKb as nativeHeapKb,
  pssKb as nativePssKb,
  rssKb as nativeRssKb,
  textInput,
  ticks,
  nowMs,
  imageAnimDue,
  windowCreate,
  windowDestroy,
  windowHeight,
  windowFocused as nativeWindowFocused,
  windowClosePush,
  clipboardSetFile,
  windowHide,
  windowMinHeight,
  windowMinWidth,
  windowRaise,
  windowScale,
  windowSetMinSize,
  windowSetSize,
  windowShow,
  windowVisible as nativeWindowVisible,
  windowWidth
} from "./native.js";
import { paint, takePaintedLoops } from "./paint.js";
import { clearAll as clearTimers, nextDelay, tick as timerTick } from "./timers.js";
import { busy as httpBusy, nextDeadline as httpDeadline, tick as httpTick } from "./http.js";
import { busy as wsBusy, closeAll as wsCloseAll, tick as wsTick } from "./ws.js";
import { kick, sleep, sleepFor, startWaking, stopWaking } from "./sleep.js";
import {
  dropBegin,
  dropComplete,
  dropFile,
  pickDone,
  pickFile,
  resolveForTest,
  setFrontWindow,
  tick as filesTick
} from "./files.js";

export class Config {
  title: string = "mullion";
  width: number = 900;
  height: number = 620;
  resizable: boolean = true;
  /** The smallest the user may make the window, in logical pixels; 0 for no
   *  limit on that axis. */
  minWidth: number = 0;
  minHeight: number = 0;
  /** The name the desktop knows the app by: the Wayland app_id and the X11
   *  WM_CLASS, which a .desktop file's StartupWMClass matches. Empty leaves it
   *  to SDL (SDL_APP_ID, or the executable's name). It is set once, before
   *  the first window opens; `openWindow` ignores it. */
  appId: string = "";
  /** The window's own colour under everything. With alpha below 255 the window
   *  opens see-through, and the desktop shows wherever the paint is translucent
   *  (blurred, or as glass, by a compositor that does that). */
  background: Color = rgb(246, 246, 248);
}

export class Stats {
  frames: number = 0;
  lastFrameMs: number = 0;
  rssKb: number = 0;
  pssKb: number = 0;
  privateKb: number = 0;
  heapKb: number = 0;
  anonKb: number = 0;
  cacheHits: number = 0;
  cacheMisses: number = 0;
}

export const stats = new Stats();

/** One open window: its native handle, the tree it last rendered, and the
 *  function that rebuilds that tree. Windows are independent -- each has its
 *  own size, background and render function -- but they share one input state,
 *  because only one window on a desktop holds the keyboard at a time. */
export class Win {
  handle: number = 0;
  title: string = "";
  background: Color;
  render: (t: Tree) => number;
  tree: Tree = new Tree();
  width: number = 0;
  height: number = 0;
  needsRedraw: boolean = true;
  open: boolean = true;
  visible: boolean = true;
  /** When an animated picture this window drew shows its next frame (nowMs
   *  clock); 0 when none is waiting. */
  animAt: number = 0;
  /** OS-window focus, distinct from the focused control in `input.focusKey`. */
  focused: boolean = false;
  /** Return true to close, or false after handling the request (for example by
   *  hiding to a persistent tray). */
  closeRequest: ((w: Win) => boolean) | null = null;
  constructor(background: Color, render: (t: Tree) => number) {
    this.background = background;
    this.render = render;
  }
}

const wins: Win[] = [];

/** Open another window. Its tree is rebuilt by its own render function, so two
 *  windows never share element identity or scroll state. */
export function openWindow(cfg: Config, render: (t: Tree) => number): Win {
  const w = new Win(cfg.background, render);
  w.handle = windowCreate(cfg.width, cfg.height, cfg.title, cfg.resizable, cfg.background.a < 255);
  if (cfg.minWidth > 0 || cfg.minHeight > 0) {
    windowSetMinSize(w.handle, cfg.minWidth > 0 ? cfg.minWidth : 0, cfg.minHeight > 0 ? cfg.minHeight : 0);
  }
  w.focused = nativeWindowFocused(w.handle);
  w.visible = nativeWindowVisible(w.handle);
  w.title = cfg.title;
  w.width = windowWidth(w.handle);
  w.height = windowHeight(w.handle);
  textInput(w.handle, true);
  wins.push(w);
  // A new window comes up focused; a chooser opened from it is modal for it.
  setFrontWindow(w.handle);
  // Opened from a node: callback, it is drawn now, not at the idle floor.
  kick();
  return w;
}

/** Close one window. The loop exits when the last one goes, which is what makes
 *  a multi-window app terminate on its own without a quit event. */
export function closeWindow(w: Win): void {
  if (!w.open) return;
  w.open = false;
  windowDestroy(w.handle);
  // The loop ends with the last window; it must notice now.
  kick();
}

/** Hide without destroying. Timers, sockets and tray callbacks remain live. */
export function hideWindow(w: Win): void {
  if (!w.open || !w.visible) return;
  windowHide(w.handle);
  w.visible = false;
  focusChanged(w, false);
  kick();
}

/** Show a previously hidden window and redraw its current application state. */
export function showWindow(w: Win): void {
  if (!w.open || w.visible) return;
  windowShow(w.handle);
  w.visible = true;
  w.needsRedraw = true;
  setFrontWindow(w.handle);
  kick();
}

export function windowVisible(w: Win): boolean { return w.open && w.visible; }

/** Override the window manager's close request. Returning false keeps the
 *  window object alive; returning true accepts the normal close. */
export function onWindowCloseRequest(w: Win, handler: ((w: Win) => boolean) | null): void {
  w.closeRequest = handler;
}

/** Whether `w` currently holds keyboard focus according to the window system. */
export function windowFocused(w: Win): boolean { return w.open && w.visible && w.focused; }

/** Whether any open window in this application currently holds OS focus. */
export function isFocused(): boolean {
  for (let i = 0; i < wins.length; i++) {
    if (wins[i]!.open && wins[i]!.visible && wins[i]!.focused) return true;
  }
  return false;
}

/** Ask the desktop to bring a Mullion window forward after an explicit user
 *  action such as activating a notification. Desktop focus policy may refuse. */
export function activateWindow(w?: Win): boolean {
  let target = w === undefined ? null : w;
  if (target === null) {
    for (let i = 0; i < wins.length; i++) {
      if (wins[i]!.open) { target = wins[i]!; break; }
    }
  }
  if (target === null || !target.open) return false;
  if (!target.visible) showWindow(target);
  return windowRaise(target.handle);
}

export type FocusListener = (w: Win, focused: boolean) => void;
const focusListeners: FocusListener[] = [];

/** Subscribe to OS-window focus changes. The returned function unsubscribes. */
export function onWindowFocusChanged(listener: FocusListener): () => void {
  focusListeners.push(listener);
  return () => {
    for (let i = 0; i < focusListeners.length; i++) {
      if (focusListeners[i] === listener) {
        focusListeners.splice(i, 1);
        return;
      }
    }
  };
}

function focusChanged(w: Win, focused: boolean): void {
  if (w.focused === focused) return;
  w.focused = focused;
  w.needsRedraw = true;
  kick();
  // A listener may unsubscribe itself, so dispatch over a stable snapshot.
  const listeners = focusListeners.slice(0, focusListeners.length);
  for (let i = 0; i < listeners.length; i++) listeners[i]!(w, focused);
}

export function windowCount(): number {
  let n = 0;
  for (let i = 0; i < wins.length; i++) if (wins[i]!.open) n++;
  return n;
}

function winOf(handle: number): Win | null {
  for (let i = 0; i < wins.length; i++) {
    const w = wins[i]!;
    if (w.open && w.handle === handle) return w;
  }
  return null;
}

/** Repaint every window on the next turn. */
export function invalidateAll(): void {
  kick();
  for (let i = 0; i < wins.length; i++) wins[i]!.needsRedraw = true;
}

/** Live pointer and focus state, re-exported so an app can style hover, pressed
 *  and focused controls — the equivalent of :hover and :focus, resolved in the
 *  app rather than in a stylesheet. */
export { input, hovering, onPaste };
export { unchanged } from "./quiet.js";

/** Give keyboard focus to the control with this key, as a click on it would,
 *  with the caret after the last character of its value. For an action that
 *  ends in a field: choosing Reply focuses the composer. A key no control has
 *  yet takes focus when a control with it appears. */
export function focusControl(key: string): void {
  input.focusKey = key;
  input.caret = CARET_END;
  input.anchor = CARET_END;
  input.selecting = false;
  invalidateAll();
}

/** Scroll views an action asked to see the end of, by key, not yet rendered. */
const pendingScrollEnd: string[] = [];

/** Scroll the <scroll> with this key to its end at the next render, wherever
 *  the user left it. For an action whose result is at the end: sending a
 *  message shows it. A key no scroll view has yet applies when one appears. */
export function scrollToEnd(key: string): void {
  if (pendingScrollEnd.indexOf(key) < 0) pendingScrollEnd.push(key);
  invalidateAll();
}

/** Children to bring into view, as [scroll key, child key] pairs. */
const pendingReveal: string[][] = [];

/** Scroll the <scroll> with key `scrollKey` so the keyed node inside it sits
 *  in the middle of the view, as far as the content allows. A child not in
 *  the tree yet (still loading) is looked for at every render until it is;
 *  a later call for the same view replaces an earlier one. */
export function scrollToKey(scrollKey: string, childKey: string): void {
  for (let i = pendingReveal.length - 1; i >= 0; i--) {
    if (pendingReveal[i]![0] === scrollKey) pendingReveal.splice(i, 1);
  }
  pendingReveal.push([scrollKey, childKey]);
  invalidateAll();
}

// ------------------------------------------------- what the last layout measured

/** The tree last laid out: during a render, the frame before it. */
let laidOut: Tree | null = null;
let indexedTree: Tree | null = null;
const keyIndex = new Map<string, number>();

function laidOutNode(key: string): Node | null {
  const t = laidOut;
  if (t === null || key.length === 0) return null;
  if (indexedTree !== t) {
    keyIndex.clear();
    for (let i = 0; i < t.nodes.length; i++) {
      const k = t.nodes[i]!.key;
      if (k.length > 0 && !keyIndex.has(k)) keyIndex.set(k, i);
    }
    indexedTree = t;
  }
  const id = keyIndex.get(key);
  return id === undefined ? null : t.nodes[id]!;
}

/** Where a <scroll> stood when it was last laid out. */
export class ScrollInfo {
  /** False until a view with this key has been laid out. */
  known: boolean = false;
  /** How far the content is scrolled, from its top. */
  offset: number = 0;
  /** The height the view shows, inside its padding. */
  viewport: number = 0;
  /** The height of everything in it. */
  content: number = 0;
  /** Whether it shows the end of its content. */
  atEnd: boolean = false;
}

/** The keyed <scroll> as the last layout left it. During a render that is the
 *  frame before, which is what an app needs to decide which rows of a long
 *  list are near enough to the view to build. */
export function scrollInfo(key: string): ScrollInfo {
  const info = new ScrollInfo();
  const v = laidOutNode(key);
  if (v === null || v.tag !== TAG_SCROLL) return info;
  info.known = true;
  info.offset = v.scrollY;
  info.viewport = v.h - v.style.padTop - v.style.padBottom;
  info.content = v.contentH;
  info.atEnd = v.scrollY >= v.contentH - info.viewport - 1;
  return info;
}

/** The height the keyed node had in the last layout, or -1 when it had none. */
export function keyedHeight(key: string): number {
  const n = laidOutNode(key);
  return n === null ? -1 : n.h;
}

/** Scroll anchoring: in each <scroll> with keepAnchor, the first keyed child
 *  on screen last frame is found again and the offset moves by however far
 *  layout moved it, so a change above the view does not shift what is read.
 *  Views pinned to their end this frame are left there. */
function anchorScrolls(from: Tree, to: Tree, pinned: string[]): void {
  for (let i = 0; i < to.nodes.length; i++) {
    const v = to.nodes[i]!;
    if (v.tag !== TAG_SCROLL || !v.style.keepAnchor || v.key.length === 0) continue;
    if (pinned.indexOf(v.key) >= 0) continue;
    const was = findByKey(from, v.key);
    if (was < 0) continue;
    const pv = from.nodes[was]!;
    const top = pv.y + pv.style.padTop + pv.scrollY;
    let anchor = "";
    let before = 0;
    for (let c = 0; c < pv.children.length; c++) {
      const child = from.nodes[pv.children[c]!]!;
      if (child.key.length === 0 || child.y + child.h <= top) continue;
      anchor = child.key;
      before = child.y - pv.y;
      break;
    }
    if (anchor.length === 0) continue;
    for (let c = 0; c < v.children.length; c++) {
      const child = to.nodes[v.children[c]!]!;
      if (child.key !== anchor) continue;
      const moved = (child.y - v.y) - before;
      if (moved !== 0) {
        const inner = v.h - v.style.padTop - v.style.padBottom;
        const most = v.contentH - inner > 0 ? v.contentH - inner : 0;
        const y = Math.floor(pv.scrollY + moved);
        v.scrollY = y < 0 ? 0 : (y > most ? most : y);
      }
      break;
    }
  }
}

/** Set when layout moved a keepAnchor view after its render read the offset:
 *  that render built what was near the old offset, so one more frame builds
 *  what is near the new one. */
let scrollMovedLate = false;
// Frames in a row asked for that way; a list that never settles stops at 8.
let lateFrames = 0;

function movedAfterRender(from: Tree, to: Tree): boolean {
  for (let i = 0; i < to.nodes.length; i++) {
    const v = to.nodes[i]!;
    if (v.tag !== TAG_SCROLL || !v.style.keepAnchor || v.key.length === 0) continue;
    const was = findByKey(from, v.key);
    if (was < 0) return true;
    const d = v.scrollY - from.nodes[was]!.scrollY;
    if (d >= 1 || d <= -1) return true;
  }
  return false;
}

/** Applies a pending reveal once layout has placed the child. */
function revealPending(t: Tree): void {
  for (let i = pendingReveal.length - 1; i >= 0; i--) {
    const view = findByKey(t, pendingReveal[i]![0]!);
    const child = findByKey(t, pendingReveal[i]![1]!);
    if (view < 0 || child < 0) continue;
    const v = t.node(view);
    if (v.tag !== TAG_SCROLL) continue;
    const c = t.node(child);
    const inner = v.h - v.style.padTop - v.style.padBottom;
    const offset = c.y - (v.y + v.style.padTop) - (inner - c.h) / 2;
    v.scrollY = Math.max(0, Math.min(Math.floor(offset), v.contentH - inner));
    pendingReveal.splice(i, 1);
  }
}

/** Repaint on the next turn. Kept for single-window apps, where "the window"
 *  is unambiguous; multi-window apps mark the window they changed. */
export function invalidate(): void { invalidateAll(); }

export function run(cfg: Config, render: (t: Tree) => number,
                    ready?: (w: Win) => void): void {
  // SDL reads the app id as video starts, so it is set before init.
  if (cfg.appId.length > 0) setAppId(cfg.appId);
  init();
  const first = openWindow(cfg, render);
  setScale(windowScale(first.handle));
  if (ready !== undefined) ready(first);
  void runLoop();
}

/** Render and lay out one window's tree, replacing the one it had. Returns the
 *  tree replaced, which layout and the popover pass compare against. */
/** MULLION_FRAME_LOG prints where each frame's time went, and where each
 *  busy turn of the loop went: a frame is only part of a turn, and a call that
 *  holds the thread outside it (a player opening, a render that waits) shows
 *  up in the turn line, not the frame line. */
const frameLog = process.env["MULLION_FRAME_LOG"] !== undefined;
let frameRenderMs = 0;
let frameLayoutMs = 0;
let framePaintMs = 0;
// What one turn of the loop spent handling events, which run inside the wait
// for them; the rest of that wait was sleep.
let turnEventsMs = 0;

/** The size of the window a render is building for: what a view that covers
 *  the whole window, such as a picture shown full size, makes itself. */
let renderingW = 0;
let renderingH = 0;
export function renderWidth(): number { return renderingW; }
export function renderHeight(): number { return renderingH; }

function buildTree(w: Win): Tree {
  const renderStarted = ticks();
  renderingW = w.width;
  renderingH = w.height;
  const next = new Tree();
  // Elements are built against an implicit tree so generated TSX never has
  // to thread it through every component signature.
  begin(next);
  useImageWindow(w.handle);
  useMediaWindow(w.handle);
  next.root = w.render(next);
  carryScroll(w.tree, next);
  for (let i = pendingScrollEnd.length - 1; i >= 0; i--) {
    if (scrollKeyToEnd(next, pendingScrollEnd[i]!)) pendingScrollEnd.splice(i, 1);
  }
  // Views sent to their end this frame stay there whatever moves above.
  const pinned: string[] = [];
  for (let i = 0; i < next.nodes.length; i++) {
    const v = next.nodes[i]!;
    if (v.tag === TAG_SCROLL && v.style.keepAnchor && v.scrollY === SCROLL_END) pinned.push(v.key);
  }
  const previous = w.tree;
  w.tree = next;
  const layoutStarted = ticks();
  frameRenderMs += layoutStarted - renderStarted;
  layout(w.tree, w.width, w.height, previous);
  anchorScrolls(previous, w.tree, pinned);
  if (pendingReveal.length > 0) revealPending(w.tree);
  laidOut = w.tree;
  if (movedAfterRender(previous, w.tree)) scrollMovedLate = true;
  frameLayoutMs += ticks() - layoutStarted;
  return previous;
}

/** Draw one window if it has asked to be redrawn. Returns whether it painted. */
function drawIfNeeded(w: Win, capturePath: string | undefined, capturingNow: boolean): boolean {
  if (!w.open || !w.visible || !w.needsRedraw) return false;
  const started = ticks();
  frameRenderMs = 0;
  frameLayoutMs = 0;
  let previous = buildTree(w);
  // A popover whose anchor went away tells its handler now, and one that has
  // just opened takes the keyboard. Either way the tree just built is behind
  // what the app now says, so it is built once more before anything is
  // painted: a capture of this frame shows the menu closed, or its first item
  // focused, not the state in between.
  if (settlePopovers(previous, w.tree, input)) {
    previous = buildTree(w);
    settlePopovers(previous, w.tree, input);
  }
  // A scroll or new content can put something else under a pointer that has
  // not moved; what is drawn for "hovered" follows it in this same frame.
  // It is built once more, and only once, so a hover style that moves the
  // layout cannot keep a frame rebuilding.
  if (refreshHover(w.tree, input)) previous = buildTree(w);
  if (process.env["MULLION_DUMP"] !== undefined) dumpOverflow(w.tree, w.width);
  const paintStarted = ticks();
  paint(w.tree, w.handle, w.width, w.height, w.background, !capturingNow);
  if (capturingNow && capturePath !== undefined) { capture(w.handle, capturePath); present(w.handle); }
  framePaintMs = ticks() - paintStarted;
  w.needsRedraw = false;
  // An animated picture drawn this frame says when its next frame is due.
  const due = imageAnimDue(w.handle);
  w.animAt = due >= 0 ? nowMs() + due : 0;
  // An image that failed to load this frame tells its handler now, and the
  // fallback that handler chooses is painted next frame.
  if (flushImageErrors()) w.needsRedraw = true;
  if (scrollMovedLate) {
    scrollMovedLate = false;
    if (lateFrames < 8) { lateFrames++; w.needsRedraw = true; }
  } else {
    lateFrames = 0;
  }
  // Pictures this frame did not draw may go, if the cache is over budget.
  imageFrameDone();
  // Looping clips newly on screen start decoding; those off it for a second stop.
  if (loopFrameDone(takePaintedLoops())) w.needsRedraw = true;
  stats.frames++;
  stats.lastFrameMs = ticks() - started;
  if (frameLog) {
    // "after" is what follows the paint: the picture cache, and loop players
    // opening for clips that came on screen and closing for those that left.
    console.log("mullion frame ms=" + String(stats.lastFrameMs) + " render=" + String(frameRenderMs) +
                " layout=" + String(frameLayoutMs) +
                " paint=" + String(framePaintMs) +
                " after=" + String(stats.lastFrameMs - frameRenderMs - frameLayoutMs - framePaintMs) +
                " nodes=" + String(w.tree.nodes.length));
  }
  stats.cacheHits = cacheHits();
  stats.cacheMisses = cacheMisses();
  return true;
}

/** The main loop, shared by single- and multi-window apps. */
/** A drive verb's point, x then y: "x,y", or "@key" for the centre of the
 *  keyed node where it is on screen now, so a test survives the layout
 *  moving around it. */
/** "@key" is the middle of the keyed node; "@key$" the last character of
 *  its text, for a link at the end of a sentence. */
function driveKey(arg: string): string {
  return arg.charAt(arg.length - 1) === "$" ? arg.substring(1, arg.length - 1) : arg.substring(1);
}

function drivePointX(t: Tree, arg: string, verb: string): number {
  if (arg.charAt(0) !== "@") return parseInt(arg.substring(0, arg.indexOf(",")), 10);
  const id = findByKey(t, driveKey(arg));
  if (id < 0) {
    throw new Error("mullion: drive " + verb + " found no node with key '" + driveKey(arg) + "'");
  }
  const node = t.node(id);
  if (arg.charAt(arg.length - 1) === "$" && node.lines.length > 0) {
    const last = node.lines.length - 1;
    const s = node.style;
    return Math.floor(lineLeft(node, last) + textWidth(s.fontSize, s.bold, trimEnd(node.lines[last]!)) - 3);
  }
  return Math.floor(node.x + node.w / 2);
}

function drivePointY(t: Tree, arg: string): number {
  if (arg.charAt(0) !== "@") return parseInt(arg.substring(arg.indexOf(",") + 1), 10);
  const id = findByKey(t, driveKey(arg));
  const node = t.node(id);
  const top = screenOrigin(t, id).y;
  if (arg.charAt(arg.length - 1) === "$" && node.lines.length > 0) {
    const lh = fontLineHeight(node.style.fontSize, node.style.bold);
    return Math.floor(top + node.style.padTop + (node.lines.length - 0.5) * lh);
  }
  return Math.floor(top + node.h / 2);
}

/** How often the loop wakes while a key is held, so SDL, which generates key
 *  repeats while it pumps, repeats smoothly. */
export const KEY_REPEAT_POLL_MS = 16;

/** Whether SDL repeats this key while it is held, so the loop must wake at
 *  the repeat interval. A lone modifier (Shift, Ctrl, Alt, Super, AltGr)
 *  produces no repeats a handler acts on, and holding one, as a user does
 *  while reading or before a shortcut, must not keep the loop awake. */
export function keyRepeats(key: number): boolean {
  if (key >= 0x400000e0 && key <= 0x400000e7) return false;   // SDLK_LCTRL..SDLK_RGUI
  if (key === 0x40000101) return false;                        // SDLK_MODE (AltGr)
  return true;
}

/** How long the loop may sleep. `armed` is the next timer's (or request
 *  deadline's) delay (<0: none), `animLeftMs` the time until an animated
 *  picture's next frame (<0: none). Native workers (requests, sockets,
 *  recording) wake the sleep themselves when they have news, so they do not
 *  bound it. With nothing armed this is the 250 ms liveness floor and the
 *  process is genuinely idle. */
export function loopTimeout(armed: number, keyHeld: boolean, needsRedraw: boolean,
                            animLeftMs: number): number {
  let timeout = armed < 0 ? 250 : (armed > 250 ? 250 : armed);
  // SDL generates key repeats only while it pumps, and a repeat is no wake.
  if (keyHeld && timeout > KEY_REPEAT_POLL_MS) timeout = KEY_REPEAT_POLL_MS;
  // A frame that asked for another (a picture that failed, a list that moved
  // after it was built) gets it now, not at the next wake.
  if (needsRedraw) timeout = 0;
  // An animated picture on screen wakes the loop for its next frame.
  if (animLeftMs >= 0 && animLeftMs < timeout) timeout = animLeftMs;
  return timeout;
}

/** The earlier of two delays, where <0 means none. */
function soonest(a: number, b: number): number {
  if (a < 0) return b;
  if (b < 0) return a;
  return a < b ? a : b;
}

export async function runLoop(): Promise<void> {
  // After the first window exists: the waker finds the display connection
  // through it. Anything pushed before this signalled nothing, which the first
  // turn's pump picks up before the loop first sleeps. Mode 1 watches the
  // display connection; 0 (offscreen, or no display fd) only Mullion's wakes.
  const wakeMode = startWaking();
  if (frameLog) console.log("mullion waker mode=" + String(wakeMode));
  const capturePath = process.env["MULLION_CAPTURE"];
  const exitAfterRaw = process.env["MULLION_EXIT_AFTER"];
  const exitAfter = exitAfterRaw === undefined ? 0 : parseInt(exitAfterRaw, 10);

  // A scripted input driver, for end-to-end tests. Actions run through the same
  // hit testing, focus and handler dispatch that real events do, so a test that
  // clicks a button exercises the path a user's click takes.
  //   MULLION_DRIVE="click:120,80|type:write the docs|click:640,84|shot:/tmp/a.bmp"
  // A click takes window coordinates or "@key", the centre of a keyed node.
  // "burst:abc" types each character as its own event before the next frame.
  // Under MULLION_DIALOG_TEST a chooser stays silent until the script answers
  // it: "pick:" with newline-separated paths (none to cancel), or "pickfail:"
  // with a reason. "drop:" delivers newline-separated paths as a file drop.
  const driveRaw = process.env["MULLION_DRIVE"];
  const drive: string[] = driveRaw === undefined || driveRaw.length === 0 ? [] : driveRaw.split("|");
  let driveAt = 0;
  // MULLION_DRIVE_TRACE logs each scripted click with the key it landed on.
  const driveTrace = process.env["MULLION_DRIVE_TRACE"] !== undefined;

  const io = input;
  let running = true;
  // A key is down with no key-up yet: SDL repeats it while it pumps.
  let keyHeld = false;

  while (running) {
    const capturingNow = exitAfter > 0 && stats.frames + 1 >= exitAfter &&
                         capturePath !== undefined && capturePath.length > 0;
    const turnStarted = ticks();
    for (let i = 0; i < wins.length; i++) drawIfNeeded(wins[i]!, capturePath, capturingNow);
    const drawMs = ticks() - turnStarted;

    if (exitAfter > 0 && stats.frames >= exitAfter) break;
    if (windowCount() === 0 && trayCount() === 0) break;

    // The first open window is the one a scripted test drives and the one that
    // keyboard input lands in when nothing else has focus.
    let active: Win | null = null;
    for (let i = 0; i < wins.length && active === null; i++) if (wins[i]!.open) active = wins[i]!;

    const out = new Dispatch();
    // One handler for real events and for the ones a script queues natively,
    // so a scripted drop takes exactly the path a compositor's drop takes.
    const handleEvent = (type: number, a: number, b: number, c: number, dd: number, sTxt: string): void => {
      if (type === EV_QUIT) { out.quit = true; return; }
      if (type === EV_KEY_DOWN) { if (keyRepeats(b)) keyHeld = true; }
      else if (type === EV_KEY_UP || type === EV_FOCUS_OUT) keyHeld = false;
      // Chooser answers name a request, not a window.
      if (type === EV_PICK_FILE) { pickFile(a, b, sTxt); return; }
      if (type === EV_PICK_DONE) { pickDone(a, b, c, sTxt); out.redraw = true; return; }
      if (type === EV_TRAY) { if (trayDispatchClick(a)) out.redraw = true; return; }
      const w = winOf(a);
      // An event for a window we have already closed is not an error: the
      // compositor may have queued it before the destroy landed.
      if (w === null) return;
      const t = w.tree;
      if (type === EV_WINDOW_CLOSE) {
        // scriptc currently requires an indirect function field to be copied
        // to a local before invocation (mullion#20).
        const closeRequest = w.closeRequest;
        if (closeRequest === null || closeRequest(w)) closeWindow(w);
        return;
      }
      if (type === EV_RESIZE) {
        w.width = b; w.height = c;
        w.needsRedraw = true;
        return;
      }
      // dd is the button: 1 primary, 2 middle, 3 secondary.
      if (type === EV_MOUSE_DOWN) {
        if (dd === 3) contextPress(t, io, out, b, c);
        else if (dd === 1) mouseDown(t, io, out, b, c);
      }
      else if (type === EV_MOUSE_UP) { if (dd === 1) mouseUp(t, io, out, b, c); }
      else if (type === EV_MOUSE_MOVE) { mouseMove(t, io, out, b, c); }
      else if (type === EV_WHEEL) { wheel(t, io, out, c); }
      else if (type === EV_KEY_DOWN) { keyDown(t, io, out, b, c); }
      else if (type === EV_TEXT) { dispatchTextInput(t, io, out, sTxt); }
      else if (type === EV_FOCUS_IN) { setFrontWindow(a); focusChanged(w, true); }
      else if (type === EV_DROP_BEGIN) { dropBegin(); }
      else if (type === EV_DROP_FILE) { dropFile(b, c, sTxt); }
      else if (type === EV_DROP_COMPLETE) { if (dropComplete()) out.redraw = true; }
      else if (type === EV_MOUSE_LEAVE || type === EV_FOCUS_OUT) {
        if (type === EV_FOCUS_OUT) focusChanged(w, false);
        if (io.hoverKey.length > 0) { io.hoverKey = ""; out.redraw = true; }
        if (type === EV_MOUSE_LEAVE) {
          io.pointerOut = true;
          pointerLeft(t, io, out);
          if (io.hoverTrail.length > 0) { io.hoverTrail = ""; out.redraw = true; }
        }
      }
      if (out.redraw) w.needsRedraw = true;
    };
    const handle = (type: number, a: number, b: number, c: number, dd: number, sTxt: string): void => {
      const started = ticks();
      handleEvent(type, a, b, c, dd, sTxt);
      turnEventsMs += ticks() - started;
    };

    // Drain the script before blocking for real input.
    if (driveAt < drive.length) {
      const action = drive[driveAt]!;
      driveAt++;
      const colon = action.indexOf(":");
      const verb = colon < 0 ? action : action.substring(0, colon);
      const arg = colon < 0 ? "" : action.substring(colon + 1);
      if (verb === "tray") {
        if (!trayClickForTest(arg)) throw new Error("mullion: no tray entry '" + arg + "'");
        pumpEvents(handle);
      } else {
        if (active === null) throw new Error("mullion: drive action '" + verb + "' needs an open window");
        const t = active.tree;
        if (verb === "close") {
          windowClosePush(active.handle);
          pumpEvents(handle);
        } else if (verb === "click") {
        const x = drivePointX(t, arg, "click");
        const y = drivePointY(t, arg);
        if (driveTrace) {
          // Names what a coordinate lands on: the nearest keyed node under it.
          let hit = hitTop(t, x, y);
          while (hit >= 0 && t.node(hit).key.length === 0) hit = t.node(hit).parent;
          console.log("drive:click:" + String(x) + "," + String(y) + ":" +
                      (hit >= 0 ? t.node(hit).key : ""));
        }
        mouseMove(t, io, out, x, y);
        mouseDown(t, io, out, x, y);
        mouseUp(t, io, out, x, y);
      } else if (verb === "down" || verb === "up") {
        // "down:x,y" or "down:@key" presses the primary button there and
        // "up:" releases it: the frames between show what a held press draws.
        const x = drivePointX(t, arg, verb);
        const y = drivePointY(t, arg);
        mouseMove(t, io, out, x, y);
        if (verb === "down") mouseDown(t, io, out, x, y);
        else mouseUp(t, io, out, x, y);
      } else if (verb === "rclick") {
        // "rclick:x,y" or "rclick:@key": the secondary button.
        const x = drivePointX(t, arg, "rclick");
        const y = drivePointY(t, arg);
        mouseMove(t, io, out, x, y);
        contextPress(t, io, out, x, y);
      } else if (verb === "type") {
        dispatchTextInput(t, io, out, arg);
      } else if (verb === "clipfile") {
        // "clipfile:mime,path": puts a file on the clipboard, as a picture
        // copied elsewhere would be, for a paste that follows.
        const comma = arg.indexOf(",");
        clipboardSetFile(arg.substring(0, comma), arg.substring(comma + 1));
      } else if (verb === "burst") {
        // Keys typed faster than frames are drawn: one text event per
        // character, all handled against the same frame's tree.
        for (let i = 0; i < arg.length; i++) dispatchTextInput(t, io, out, arg.charAt(i));
      } else if (verb === "key") {
        keyDown(t, io, out, parseInt(arg, 10), 0);
      } else if (verb === "keymod") {
        const comma = arg.indexOf(",");
        keyDown(t, io, out, parseInt(arg.substring(0, comma), 10),
                parseInt(arg.substring(comma + 1), 10));
      } else if (verb === "drag") {
        // x1,y1,x2,y2 — press, move, release: a selection drag.
        const p = arg.split(",");
        mouseDown(t, io, out, parseInt(p[0]!, 10), parseInt(p[1]!, 10));
        mouseMove(t, io, out, parseInt(p[2]!, 10), parseInt(p[3]!, 10));
        mouseUp(t, io, out, parseInt(p[2]!, 10), parseInt(p[3]!, 10));
      } else if (verb === "wheel") {
        wheel(t, io, out, parseInt(arg, 10));
      } else if (verb === "leave") {
        // The pointer goes out of the window, as the compositor reports it.
        handle(EV_MOUSE_LEAVE, active.handle, 0, 0, 0, "");
      } else if (verb === "move") {
        // "move:x,y" or "move:@key": the pointer goes there, as hovering does.
        mouseMove(t, io, out, drivePointX(t, arg, "move"), drivePointY(t, arg));
      } else if (verb === "resize") {
        // The logical size only, which is all a compositor's resize changes.
        const comma = arg.indexOf(",");
        active.width = parseInt(arg.substring(0, comma), 10);
        active.height = parseInt(arg.substring(comma + 1), 10);
        active.needsRedraw = true;
      } else if (verb === "wait") {
        // Let armed timers come due, so animation can be tested deterministically.
        // Requests have to be pumped here too: a scripted wait is exactly how a
        // test waits for one, and without this the loop is never reached and
        // the response never lands.
        // It sleeps in scriptc's loop, so node: callbacks run during it too.
        // The waker is not armed here (see sleepFor), so neither a worker's
        // wake nor a player's news ends this sleep; while one has work out,
        // the wait polls instead. A player opening takes several such steps
        // in a row, each a round trip to mpv. Scripted runs only.
        const until = nowMs() + parseFloat(arg);
        while (nowMs() < until) {
          let step = until - nowMs();
          let bound = loopTimeout(soonest(nextDelay(), httpDeadline()), false, false, -1);
          if ((httpBusy() || wsBusy() || mediaCount() > 0) && bound > 8) bound = 8;
          if (recordingBusy() && bound > 50) bound = 50;
          if (bound < step) step = bound;
          await sleepFor(step);
          if (timerTick()) active.needsRedraw = true;
          if (httpTick()) active.needsRedraw = true;
          if (wsTick()) active.needsRedraw = true;
          if (filesTick()) active.needsRedraw = true;
          if (mediaTick()) active.needsRedraw = true;
          if (recordingTick()) active.needsRedraw = true;
          if (notificationsTick()) active.needsRedraw = true;
        }
      } else if (verb === "drop") {
        const paths = arg.split("\n");
        dropPush(active.handle, 0, "");
        for (let i = 0; i < paths.length; i++) dropPush(active.handle, 1, paths[i]!);
        dropPush(active.handle, 2, "");
        pumpEvents(handle);
      } else if (verb === "pick") {
        resolveForTest(arg, 0);
        pumpEvents(handle);
      } else if (verb === "pickfail") {
        resolveForTest(arg, 1);
        pumpEvents(handle);
      } else if (verb === "focus" || verb === "blur") {
        // Pick an open window by 1-based opening order, or the active window
        // when no argument is supplied, then use the same native event path as
        // a compositor-provided focus change.
        let target = active;
        if (arg.length > 0) {
          const nth = parseInt(arg, 10);
          let seen = 0;
          for (let i = 0; i < wins.length; i++) {
            if (!wins[i]!.open) continue;
            seen++;
            if (seen === nth) target = wins[i]!;
          }
        }
        // Only one window holds focus, so gaining it takes it from the others
        // first, as the window system would.
        if (verb === "focus") {
          for (let i = 0; i < wins.length; i++) {
            if (wins[i] !== target && wins[i]!.open && wins[i]!.focused) focusPush(wins[i]!.handle, false);
          }
        }
        focusPush(target.handle, verb === "focus");
        pumpEvents(handle);
      } else if (verb === "notify") {
        const comma = arg.indexOf(",");
        const id = comma < 0 ? arg : arg.substring(0, comma);
        const target = comma < 0 ? "" : arg.substring(comma + 1);
        notificationInvokeForTest(id, "default", target);
        if (notificationsTick()) active.needsRedraw = true;
      } else if (verb === "winsize") {
        // "winsize:w,h": the window itself is resized, as a compositor's
        // resize does, and SDL keeps it within its minimum.
        const comma = arg.indexOf(",");
        windowSetSize(active.handle, parseInt(arg.substring(0, comma), 10),
                      parseInt(arg.substring(comma + 1), 10));
        pumpEvents(handle);
      } else if (verb === "winfo") {
        // What SDL holds for the window, and the size its tree is laid out at.
        console.log("window size=" + String(windowWidth(active.handle)) + "x" + String(windowHeight(active.handle)) +
                    " laid=" + String(active.width) + "x" + String(active.height) +
                    " min=" + String(windowMinWidth(active.handle)) + "x" + String(windowMinHeight(active.handle)) +
                    " app_id=" + appId());
      } else if (verb === "shot") {
        // Re-paint without swapping: after a present the back buffer holds
        // undefined pixels, so a capture taken then reads garbage.
        paint(t, active.handle, active.width, active.height, active.background, false);
        capture(active.handle, arg);
        present(active.handle);
      } else {
        throw new Error("mullion: unknown drive action '" + verb + "'");
      }
      }
      // A request refused before it left the process answers on the next
      // turn; a script that expects the error must see it before its next step.
      if (filesTick() && active !== null) active.needsRedraw = true;
      if (mediaTick() && active !== null) active.needsRedraw = true;
      if (recordingTick() && active !== null) active.needsRedraw = true;
      if (notificationsTick() && active !== null) active.needsRedraw = true;
      if (out.quit) running = false;
      if (active !== null) active.needsRedraw = true;
      continue;
    }

    let needsRedraw = false;
    let animLeft = -1;
    for (let i = 0; i < wins.length; i++) {
      const other = wins[i]!;
      if (other.open && other.visible && other.needsRedraw) needsRedraw = true;
      if (other.open && other.visible && other.animAt > 0) {
        let left = other.animAt - nowMs();
        if (left < 0) left = 0;
        if (animLeft < 0 || left < animLeft) animLeft = left;
      }
    }
    const timeout = loopTimeout(soonest(nextDelay(), httpDeadline()), keyHeld, needsRedraw, animLeft);

    turnEventsMs = 0;
    const waitStarted = ticks();
    await sleep(timeout);
    pumpEvents(handle);
    const waitMs = ticks() - waitStarted;
    const eventsMs = turnEventsMs;
    for (let i = 0; i < wins.length; i++) {
      const other = wins[i]!;
      if (other.open && other.visible && other.animAt > 0 && nowMs() >= other.animAt) {
        other.animAt = 0;
        other.needsRedraw = true;
      }
    }

    // Timers fire on the render thread, between event dispatch and paint, so a
    // callback that mutates state is guaranteed to be reflected in the next
    // frame rather than racing it.
    const timersStarted = ticks();
    if (timerTick()) invalidateAll();
    // Response callbacks run here, on the render thread, for the same reason
    // timers do: whatever state they mutate is painted in the next frame. A
    // completed request always redraws, so a callback need not ask.
    const netStarted = ticks();
    if (httpTick()) invalidateAll();
    if (wsTick()) invalidateAll();
    if (filesTick()) invalidateAll();
    // A player wakes the sleep above when it has a frame or news; serving it
    // here keeps the picture and the app's idea of the clock in the same frame.
    const mediaStarted = ticks();
    if (mediaTick()) invalidateAll();
    // Recording is drained on this same thread. While active its audio
    // deliveries wake the sleep above (every 50 ms at most); an idle app keeps
    // the normal 250 ms liveness floor.
    const otherStarted = ticks();
    if (recordingTick()) invalidateAll();
    // The portal's ActionInvoked signal is pulled without blocking and
    // delivered to application listeners on this same render thread.
    if (notificationsTick()) invalidateAll();
    if (frameLog) {
      const ended = ticks();
      // Everything but the sleep; a turn that only slept says nothing.
      const busy = ended - turnStarted - (waitMs - eventsMs);
      if (busy >= 2) {
        console.log("mullion turn busy=" + String(busy) + " draw=" + String(drawMs) +
                    " events=" + String(eventsMs) + " timers=" + String(netStarted - timersStarted) +
                    " net=" + String(mediaStarted - netStarted) + " media=" + String(otherStarted - mediaStarted) +
                    " other=" + String(ended - otherStarted) + " slept=" + String(waitMs - eventsMs));
      }
    }

    if (out.quit) running = false;
    if (out.redraw) invalidateAll();
    // Under a frame budget the loop must keep drawing even when nothing arrives;
    // otherwise a headless run blocks forever waiting for an event that a
    // compositor would have sent and an offscreen driver never will.
    if (exitAfter > 0) invalidateAll();
  }

  stats.rssKb = nativeRssKb();
  stats.pssKb = nativePssKb();
  stats.privateKb = nativePrivateKb();
  stats.anonKb = nativeAnonKb();
  stats.heapKb = nativeHeapKb();
  if (process.env["MULLION_STATS"] !== undefined) {
    console.log("mullion stats rss_kb=" + String(stats.rssKb) +
                " pss_kb=" + String(stats.pssKb) +
                " private_kb=" + String(stats.privateKb) +
                " anon_kb=" + String(stats.anonKb) +
                " heap_kb=" + String(stats.heapKb) +
                " frames=" + String(stats.frames) +
                " last_frame_ms=" + String(stats.lastFrameMs) +
                " text_cache_hits=" + String(stats.cacheHits) +
                " text_cache_misses=" + String(stats.cacheMisses) +
                " wrap_calls=" + String(wrapStats(0)) +
                " wrap_chars=" + String(wrapStats(1)) +
                " wrap_lines=" + String(wrapStats(2)) +
                " wrap_measures=" + String(wrapStats(3)));
  }
  // Joins the worker threads, so nothing is still touching a socket at exit.
  wsCloseAll();
  clearTimers();
  closeAll();
  trayDisposeAll();
  for (let i = 0; i < wins.length; i++) if (wins[i]!.open) closeWindow(wins[i]!);
  // quit() stops the waker natively before SDL_Quit frees the display;
  // stopWaking() then only releases the callback registration.
  quit();
  // The app is its UI: with the UI gone the process ends, even with a server
  // listening or a watch open. process.exit runs 'exit' listeners first.
  stopWaking();
  process.exit(0);
}

/** Exposed so an app can report its own footprint; the benchmark reads it too. */
export function rssKb(): number { return nativeRssKb(); }
export function privateKb(): number { return nativePrivateKb(); }
export function heapKb(): number { return nativeHeapKb(); }


/** Print every node whose right edge is past the window, innermost first. Used
 *  to localise an overflow to the node that actually causes it: a synthetic
 *  reproduction kept laying out correctly, so the numbers had to come from the
 *  real tree under real data. */
function dumpOverflow(t: Tree, width: number): void {
  console.log("dump: window width " + String(width));
  let shown = false;
  for (let i = 0; i < t.nodes.length; i++) {
    const n = t.nodes[i]!;
    const right = n.x + n.w;
    if (right <= width) continue;
    let label = n.text;
    if (label.length > 40) label = label.substring(0, 40);
    if (shown) continue;
    shown = true;
    let up = i;
    while (up >= 0) {
      const a = t.nodes[up]!;
      let al = a.text;
      if (al.length > 30) al = al.substring(0, 30);
      console.log("  ^#" + String(up) + " tag=" + String(a.tag)
                  + " x=" + String(Math.round(a.x)) + " w=" + String(Math.round(a.w))
                  + " grow=" + String(a.style.grow)
                  + " basisW=" + String(Math.round(a.contentW))
                  + " text=" + JSON.stringify(al));
      up = a.parent;
    }
    console.log("  #" + String(i) + " tag=" + String(n.tag)
                + " parent=" + String(n.parent)
                + " x=" + String(Math.round(n.x)) + " w=" + String(Math.round(n.w))
                + " right=" + String(Math.round(right))
                + " grow=" + String(n.style.grow)
                + " text=" + JSON.stringify(label));
  }
}
