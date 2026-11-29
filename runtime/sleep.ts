// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The loop's sleep. The loop waits inside scriptc's event loop, so timers,
// sockets, child processes and file watches are serviced while it sleeps. The
// sleep ends when its time is up, when the waker thread reports that SDL has
// something to deliver, or when script code asks for a repaint (`kick`).
//
// At most one sleep is pending: the loop is the only caller, and it awaits
// each before it starts the next. A wake that arrives with no sleep pending is
// dropped; the loop pumps SDL after every sleep, so what caused it is not lost.

import { wakerArm, wakerRelease, wakerStart, wakerStop } from "./native.js";

let pending: (() => void) | null = null;
let started = false;

function settle(): void {
  const resolve = pending;
  if (resolve !== null) {
    pending = null;
    resolve();
  }
}

function onWake(): void { settle(); }

/** Start the waker. Call it once the first window exists: the display
 *  connection is found through it. Returns 1 when the display connection is
 *  watched, 0 when only Mullion's own wakes are, below 0 on failure. */
export function startWaking(): number {
  const mode = wakerStart(onWake);
  started = mode >= 0;
  return mode;
}

/** Stop the waker and drop its registration, so scriptc's loop can end. */
export function stopWaking(): void {
  if (!started) return;
  started = false;
  wakerStop();
  wakerRelease(onWake);
}

/** End the pending sleep now, if there is one. Same thread, no native call. */
export function kick(): void { settle(); }

/** Resolve after `ms`, or earlier on a wake or a `kick`. `ms <= 0` yields one
 *  turn of scriptc's loop. */
export function sleep(ms: number): Promise<void> { return sleepArmed(ms, true); }

/** `sleep` without arming the waker: only the timeout or a `kick` (or a wake
 *  armed earlier) ends it. For a scripted wait, which must not return each
 *  time the display has input queued: the script, not SDL, drives it, and on
 *  a real display with input waiting every arm would fire at once. */
export function sleepFor(ms: number): Promise<void> { return sleepArmed(ms, false); }

function sleepArmed(ms: number, arm: boolean): Promise<void> {
  settle();
  return new Promise<void>((resolve) => {
    if (ms <= 0) {
      setImmediate(() => { resolve(); });
      return;
    }
    if (arm) wakerArm();
    const timer = setTimeout(() => {
      pending = null;
      resolve();
    }, ms);
    pending = () => {
      clearTimeout(timer);
      resolve();
    };
  });
}
