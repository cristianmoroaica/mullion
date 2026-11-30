// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Timers and animation.
//
// The loop blocks in `waitEvents` when nothing is happening, so a timer cannot
// be a background thread that mutates state behind the renderer's back. Instead
// the scheduler owns a deadline: the loop asks how long it may sleep, wakes at
// the earliest due timer, and fires it on the same thread that renders. That
// keeps the idle-cost property -- with no timers armed the sleep is unbounded
// and the process is genuinely idle -- while making animation exact rather than
// dependent on how often events happen to arrive.

import { nowMs } from "./native.js";
import { quietMark, spokeSince } from "./quiet.js";
import { kick } from "./sleep.js";

const KIND_TIMEOUT = 0;
const KIND_INTERVAL = 1;
const KIND_FRAME = 2;

class Entry {
  id: number = 0;
  kind: number = KIND_TIMEOUT;
  due: number = 0;
  every: number = 0;
  fn: (t: number) => void;
  live: boolean = true;
  /** Set by cancel(), which a spent one-shot (already not live) can also get. */
  cancelled: boolean = false;
  constructor(fn: (t: number) => void) { this.fn = fn; }
}

const entries: Entry[] = [];
let nextId = 1;
/** The entry whose callback tick() is running, or null outside one. */
let running: Entry | null = null;

function add(kind: number, delayMs: number, every: number, fn: (t: number) => void): number {
  const e = new Entry(fn);
  e.id = nextId++;
  e.kind = kind;
  e.due = nowMs() + delayMs;
  e.every = every;
  entries.push(e);
  // Armed from a node: callback while the loop sleeps, it must not wait for
  // the idle floor; the loop recomputes its deadline. Inside a turn there is
  // no sleep pending and this is a null check.
  kick();
  return e.id;
}

/** Run `fn` once, at least `delayMs` from now. */
export function setTimer(delayMs: number, fn: () => void): number {
  return add(KIND_TIMEOUT, delayMs, 0, (_t: number) => fn());
}

/** Run `fn` every `everyMs`. Intervals are scheduled from the previous *due*
 *  time, not from when the callback actually ran, so a slow frame does not make
 *  a clock drift late for the rest of the session. */
export function setInterval(everyMs: number, fn: () => void): number {
  const ms = everyMs < 1 ? 1 : everyMs;
  return add(KIND_INTERVAL, ms, ms, (_t: number) => fn());
}

/** Run `fn` on the next frame, with the current clock. Re-arm from inside the
 *  callback to keep animating -- this is deliberately one-shot so an animation
 *  that stops asking is one the loop stops waking for. */
export function onFrame(fn: (nowMs: number) => void): number {
  return add(KIND_FRAME, 0, 0, fn);
}

export function cancel(id: number): void {
  for (let i = 0; i < entries.length; i++) {
    // No early return: inside a tick an animation's spent frame and its
    // re-armed next frame share one id until the spent one is swept.
    if (entries[i]!.id === id) { entries[i]!.live = false; entries[i]!.cancelled = true; }
  }
}

export function pending(): number {
  let n = 0;
  for (let i = 0; i < entries.length; i++) if (entries[i]!.live) n++;
  return n;
}

/** Milliseconds the loop may sleep: -1 when nothing is armed (block until an
 *  event arrives), 0 when something is already due. */
export function nextDelay(): number {
  let soonest = -1;
  const now = nowMs();
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    if (!e.live) continue;
    const d = e.due - now;
    const wait = d < 0 ? 0 : d;
    if (soonest < 0 || wait < soonest) soonest = wait;
  }
  return soonest < 0 ? -1 : Math.floor(soonest);
}

/** Fire everything due. Returns true if anything ran that did not call
 *  `unchanged()`, which the loop reads as "something may have changed,
 *  repaint". */
export function tick(): boolean {
  const now = nowMs();
  let ran = false;
  let spoke = false;

  // Snapshot first: a callback may arm or cancel timers, and mutating the array
  // mid-walk would either skip an entry or run a brand-new one in the same tick.
  const due: Entry[] = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    if (e.live && e.due <= now) due.push(e);
  }
  for (let i = 0; i < due.length; i++) {
    const e = due[i]!;
    if (!e.live) continue;                 // cancelled by an earlier callback
    if (e.kind === KIND_INTERVAL) e.due = e.due + e.every;
    else e.live = false;
    const mark = quietMark();
    running = e;
    e.fn(now);
    running = null;
    ran = true;
    if (spokeSince(mark)) spoke = true;
  }

  if (ran) {
    for (let i = entries.length - 1; i >= 0; i--) {
      if (!entries[i]!.live) entries.splice(i, 1);
    }
  }
  return spoke;
}

/** Drop everything. Used when the app tears down so a pending interval cannot
 *  keep the loop alive after the last window has gone. */
export function clearAll(): void { entries.splice(0, entries.length); }

// ---------------------------------------------------------------- animation

export const EASE_LINEAR = 0;
export const EASE_IN_OUT = 1;
export const EASE_OUT = 2;

function ease(kind: number, p: number): number {
  if (kind === EASE_OUT) return 1 - (1 - p) * (1 - p);
  if (kind === EASE_IN_OUT) return p < 0.5 ? 2 * p * p : 1 - 2 * (1 - p) * (1 - p);
  return p;
}

/** Drive `onUpdate` from `from` to `to` over `durationMs`.
 *
 *  The value is computed from the wall clock rather than accumulated per frame,
 *  so a dropped frame shortens the animation instead of slowing it down, and it
 *  always lands exactly on `to`. */
export function animate(from: number, to: number, durationMs: number, easing: number,
                        onUpdate: (v: number) => void, onDone: () => void): number {
  const started = nowMs();
  const span = durationMs <= 0 ? 1 : durationMs;
  // Every frame re-arms under the same id, so cancel() on the returned handle
  // stops the animation at any point, not only before its first frame.
  const handle = onFrame((t: number) => step(t));
  const step = (t: number): void => {
    let p = (t - started) / span;
    if (p < 0) p = 0;
    if (p >= 1) {
      // This frame's entry is spent, so only its flag shows a cancel(handle)
      // made inside the final onUpdate.
      const self = running;
      onUpdate(to);
      if (self !== null && self.cancelled) return;
      onDone();
      return;
    }
    // Re-arm before onUpdate, so a cancel(handle) from inside onUpdate sees it.
    rename(onFrame(step), handle);
    onUpdate(from + (to - from) * ease(easing, p));
  };
  return handle;
}

/** Give a freshly armed entry an existing id (an animation's stable handle). */
function rename(from: number, to: number): void {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i]!.id === from) { entries[i]!.id = to; return; }
  }
}
