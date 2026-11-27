// Callbacks that leave the screen as it was.
//
// A timer, a completed request or a socket message is a reason to repaint,
// because the callback it ran may have changed what the window shows. Most
// periodic work changes nothing most of the time -- a poll that finds no news,
// a clock that has nothing to save -- and repainting for it keeps an idle
// window busy. Such a callback calls `unchanged()`, and the loop then does not
// repaint on its account. A call to `invalidate()` still repaints, so a
// callback that finds news after all needs no other step.

let quietCalls = 0;

/** The callback now running changed nothing the window shows: do not repaint
 *  for it. Has no effect outside a timer, request or socket callback. */
export function unchanged(): void { quietCalls++; }

/** A mark to take before running a callback. */
export function quietMark(): number { return quietCalls; }

/** Whether the callback run since `mark` may have changed the screen. */
export function spokeSince(mark: number): boolean { return quietCalls === mark; }
