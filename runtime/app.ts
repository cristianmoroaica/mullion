// The application loop.
//
// The loop blocks in `waitEvents` when nothing is happening, so an idle window
// costs no CPU and no wakeups. That is deliberate: a native binary that spins a
// 60 Hz render loop over a static screen would give up most of the efficiency
// this project exists to demonstrate.

import { Color, Tree, rgb } from "./dom.js";
import {
  Dispatch,
  Input,
  carryScroll,
  keyDown,
  mouseDown,
  mouseMove,
  mouseUp,
  textInput as dispatchTextInput,
  wheel
} from "./events.js";
import { closeAll, setScale } from "./fonts.js";
import { begin } from "./elements.js";
import { layout } from "./layout.js";
import {
  EV_FOCUS_OUT,
  EV_KEY_DOWN,
  EV_MOUSE_DOWN,
  EV_MOUSE_LEAVE,
  EV_MOUSE_MOVE,
  EV_MOUSE_UP,
  EV_QUIT,
  EV_RESIZE,
  EV_TEXT,
  EV_WHEEL,
  EV_WINDOW_CLOSE,
  cacheHits,
  cacheMisses,
  init,
  quit,
  anonKb as nativeAnonKb,
  capture,
  present,
  privateKb as nativePrivateKb,
  pssKb as nativePssKb,
  rssKb as nativeRssKb,
  textInput,
  ticks,
  waitEvents,
  windowCreate,
  windowDestroy,
  windowHeight,
  windowScale,
  windowWidth
} from "./native.js";
import { paint } from "./paint.js";

export class Config {
  title: string = "mullion";
  width: number = 900;
  height: number = 620;
  resizable: boolean = true;
  background: Color = rgb(246, 246, 248);
}

export class Stats {
  frames: number = 0;
  lastFrameMs: number = 0;
  rssKb: number = 0;
  pssKb: number = 0;
  privateKb: number = 0;
  anonKb: number = 0;
  cacheHits: number = 0;
  cacheMisses: number = 0;
}

export const stats = new Stats();

/** Set by `invalidate()`; the loop repaints on the next turn. */
let needsRedraw = true;
export function invalidate(): void { needsRedraw = true; }

/** Live pointer and focus state. The render function reads this to style hover,
 *  pressed and focused controls — the equivalent of :hover and :focus, resolved
 *  in the app rather than in a stylesheet. */
export const input = new Input();

export function run(cfg: Config, render: (t: Tree) => number): void {
  init();
  const win = windowCreate(cfg.width, cfg.height, cfg.title, cfg.resizable);
  setScale(windowScale(win));
  textInput(win, true);

  // Test hooks. A UI toolkit that can only be checked by a human looking at it
  // is a toolkit with no regression tests, so the loop can be told to paint a
  // fixed number of frames, save the framebuffer, and exit.
  const capturePath = process.env["MULLION_CAPTURE"];
  const exitAfterRaw = process.env["MULLION_EXIT_AFTER"];
  const exitAfter = exitAfterRaw === undefined ? 0 : parseInt(exitAfterRaw, 10);

  // A scripted input driver, for end-to-end tests. Actions run through the same
  // hit testing, focus and handler dispatch that real events do, so a test that
  // clicks a button exercises the path a user's click takes.
  //   MULLION_DRIVE="click:120,80|type:write the docs|click:640,84|shot:/tmp/a.bmp"
  const driveRaw = process.env["MULLION_DRIVE"];
  const drive: string[] = driveRaw === undefined || driveRaw.length === 0 ? [] : driveRaw.split("|");
  let driveAt = 0;

  const io = input;
  let tree = new Tree();
  let width = windowWidth(win);
  let height = windowHeight(win);
  let running = true;
  needsRedraw = true;

  while (running) {
    if (needsRedraw) {
      const started = ticks();
      const next = new Tree();
      // Elements are built against an implicit tree so generated TSX never has
      // to thread it through every component signature.
      begin(next);
      next.root = render(next);
      carryScroll(tree, next);
      tree = next;
      layout(tree, width, height);
      const capturingNow = exitAfter > 0 && stats.frames + 1 >= exitAfter &&
                           capturePath !== undefined && capturePath.length > 0;
      paint(tree, win, width, height, cfg.background, !capturingNow);
      if (capturingNow) { capture(win, capturePath!); present(win); }
      needsRedraw = false;
      stats.frames++;
      stats.lastFrameMs = ticks() - started;
      stats.cacheHits = cacheHits();
      stats.cacheMisses = cacheMisses();

      if (exitAfter > 0 && stats.frames >= exitAfter) { running = false; break; }
    }

    // Drain the script before blocking for real input.
    if (driveAt < drive.length) {
      const out = new Dispatch();
      const action = drive[driveAt]!;
      driveAt++;
      const colon = action.indexOf(":");
      const verb = colon < 0 ? action : action.substring(0, colon);
      const arg = colon < 0 ? "" : action.substring(colon + 1);
      if (verb === "click") {
        const comma = arg.indexOf(",");
        const x = parseInt(arg.substring(0, comma), 10);
        const y = parseInt(arg.substring(comma + 1), 10);
        mouseMove(tree, io, out, x, y);
        mouseDown(tree, io, out, x, y);
        mouseUp(tree, io, out, x, y);
      } else if (verb === "type") {
        dispatchTextInput(tree, io, out, arg);
      } else if (verb === "key") {
        keyDown(tree, io, out, parseInt(arg, 10), 0);
      } else if (verb === "wheel") {
        wheel(tree, io, out, parseInt(arg, 10));
      } else if (verb === "shot") {
        // Re-paint without swapping: after a present the back buffer holds
        // undefined pixels, so a capture taken then reads garbage.
        paint(tree, win, width, height, cfg.background, false);
        capture(win, arg);
        present(win);
      } else {
        throw new Error("mullion: unknown drive action '" + verb + "'");
      }
      if (out.quit) running = false;
      needsRedraw = true;
      continue;
    }

    const out = new Dispatch();
    // 250 ms is a liveness floor, not a frame budget: it only bounds how long
    // the loop can sit blocked when nothing at all arrives.
    waitEvents(250, (type: number, a: number, b: number, c: number, dd: number, s: string) => {
      if (type === EV_QUIT || type === EV_WINDOW_CLOSE) { out.quit = true; return; }
      if (type === EV_RESIZE) {
        width = b; height = c;
        out.redraw = true;
        return;
      }
      if (type === EV_MOUSE_DOWN) { mouseDown(tree, io, out, b, c); return; }
      if (type === EV_MOUSE_UP) { mouseUp(tree, io, out, b, c); return; }
      if (type === EV_MOUSE_MOVE) { mouseMove(tree, io, out, b, c); return; }
      if (type === EV_WHEEL) { wheel(tree, io, out, c); return; }
      if (type === EV_KEY_DOWN) { keyDown(tree, io, out, b, c); return; }
      if (type === EV_TEXT) { dispatchTextInput(tree, io, out, s); return; }
      if (type === EV_MOUSE_LEAVE) {
        if (io.hoverKey.length > 0) { io.hoverKey = ""; out.redraw = true; }
        return;
      }
      if (type === EV_FOCUS_OUT) {
        if (io.hoverKey.length > 0) { io.hoverKey = ""; out.redraw = true; }
        return;
      }
    });

    if (out.quit) running = false;
    if (out.redraw) needsRedraw = true;
    // Under a frame budget the loop must keep drawing even when nothing arrives;
    // otherwise a headless run blocks forever waiting for an event that a
    // compositor would have sent and an offscreen driver never will.
    if (exitAfter > 0) needsRedraw = true;
  }

  stats.rssKb = nativeRssKb();
  stats.pssKb = nativePssKb();
  stats.privateKb = nativePrivateKb();
  stats.anonKb = nativeAnonKb();
  if (process.env["MULLION_STATS"] !== undefined) {
    console.log("mullion stats rss_kb=" + String(stats.rssKb) +
                " pss_kb=" + String(stats.pssKb) +
                " private_kb=" + String(stats.privateKb) +
                " anon_kb=" + String(stats.anonKb) +
                " frames=" + String(stats.frames) +
                " last_frame_ms=" + String(stats.lastFrameMs) +
                " text_cache_hits=" + String(stats.cacheHits) +
                " text_cache_misses=" + String(stats.cacheMisses));
  }
  closeAll();
  windowDestroy(win);
  quit();
}

/** Exposed so an app can report its own footprint; the benchmark reads it too. */
export function rssKb(): number { return nativeRssKb(); }
export function privateKb(): number { return nativePrivateKb(); }

