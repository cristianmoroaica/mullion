# Mullion capabilities for the MiBudget port

Date: 2026-11-29. Status: design, awaiting approval.

## Intent

Cristian is porting his own desktop apps to Mullion to save memory and
processes (the Mullion task bench uses 36 MiB private against Electron's
137 MiB). The first is MiBudget, an Electron 31 budget app
(`~/Projects/MiBudget`). The point of the port is not only MiBudget: each real
app shows what Mullion is missing, and Mullion should gain those capabilities
properly so the next apps (two Tauri apps, two PySide6 apps) can be built on
it too. Moving MiBudget's logic into a sidecar Node process is explicitly not
the goal.

This document covers the Mullion side only: what Mullion must be able to do
before MiBudget can be ported in full. The port itself is a later piece of
work with its own design.

## What MiBudget needs, and where each need lands

| MiBudget does | Where it lives today | How Mullion covers it |
|---|---|---|
| runs `claude` to auto-tag transactions | `src/auto_tag.js`, `child_process` | scriptc's `node:child_process`, once the loop lets it run (part 1) |
| listens on a loopback port for the Enable Banking OAuth callback | `src/bank_sync.js`, `http.createServer` | scriptc's `node:http`, same |
| signs a JWT with RSA-SHA256 | `bank_sync.js`, `crypto.sign` | scriptc's `node:crypto`; verified working in 0.4.17 |
| notices when its MCP server rewrites `mibudget.json` | `fs.watch` | scriptc's `node:fs` watch, part 1 |
| HTTPS calls to `api.enablebanking.com` | `fetch` | Mullion's `runtime/http.ts` already, or scriptc's own client |
| donut and ring charts with hover | `<canvas>` 2D in `renderer.js` | a new `canvas` element (part 2) |
| two `window.confirm` prompts | `renderer.js` | a new `modal` element (part 3) |
| Romanian numbers, currency and dates | `Intl.NumberFormat("ro-RO")`, `toLocaleString("ro-RO")` | a new `runtime/format.ts` (part 4) |

Measured on 2026-11-29 with scriptc 0.4.17:

- `crypto.sign("RSA-SHA256", …)` produces a 256-byte signature that
  `crypto.verify` accepts.
- `child_process.spawn`, `http.createServer`, `fs.watch` and `setTimeout` all
  compile and work inside a Mullion binary, **but only once Mullion's loop
  stops blocking** (see part 1).
- `Intl.NumberFormat("ro-RO")` and `toLocaleString("ro-RO")` are refused at
  compile time: scriptc supports only the default locale, `en-US` and `en`.

## Goals

- A Mullion app can use scriptc's Node-compatible async APIs (child processes,
  servers, file watching, timers, promises) and their callbacks arrive on time
  while windows are open.
- Mullion keeps its idle cost: no CPU while nothing happens, no polling floor
  added by this work.
- An app can draw simple vector graphics (arcs, wedges, rings, lines, filled
  shapes, text) and know where the pointer is over them.
- An app can ask a yes/no question in a modal dialog.
- An app can format numbers, currency amounts and dates in Romanian, matching
  what Node's `Intl` prints.

## Non-goals

- Full HTML canvas compatibility (shadows, compositing modes, gradients,
  images, transforms beyond what the charts need).
- Native OS message boxes.
- A general Intl implementation, locale negotiation, or every CLDR locale.
- New Mullion wrappers around child processes, sockets or watching: apps use
  scriptc's `node:` modules directly.
- Porting MiBudget itself.

## Anti-goals (a failure even if it works)

- An idle Mullion app that wakes up more often than it does today because of
  scriptc: no new polling to check on scriptc's work.
- Callbacks that are correct but arrive a frame-wait or 250 ms late.
- A canvas whose edges look jagged next to Mullion's antialiased text and
  rounded rects.
- Breaking any existing app (in this repo or the three messaging apps
  outside it) or test, or the `MULLION_DRIVE` scripted-input tests'
  determinism.

## Constraints

- scriptc 0.4.17 (pinned, npm). FFI returns scalars only; parameters may be
  scalars, strings or byte spans (format 3+); format 5 adds callbacks that a
  native thread can post to the script thread ("foreign" callbacks), which
  wake scriptc's event loop.
- SDL3 events must be pumped on the main thread.
- Every FFI binding must be declared in `runtime/native.ts`: a program that
  uses `runtime/ffi.json` without importing `app.ts` fails to build otherwise
  (SC5002). Unused imports are build errors.
- One branch (`master`), one commit per feature, each commit with the
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` trailer. Codex may
  share the worktree.
- A new system library goes into `tests/toolchain/probe-ffi.json` too.
- **The apps outside this repo must keep working on every commit** (Cristian,
  2026-11-29: "They have to work on the latest mullion iteration, always").
  `~/Projects/mullion-messenger`, `mullion-whatsapp` and `mullion-instagram`
  import `../../mullion/runtime/*` directly and lean on the tray, recording,
  media, notifications and timers. After every commit that touches the
  runtime or native code: build all three (`scripts/build.sh` in each), then
  restart the running copies (`scripts/run.sh`; Cristian allows restarting
  them) and check them by hand: window up, chats load, a message arrives,
  tray and notifications respond. Where one needs adapting, the fix is
  committed in that app's repo in the same step, so no commit on Mullion's
  `master` leaves an app broken.

## Approaches considered for the event loop

Today `runLoop()` in `runtime/app.ts` is a `while` loop that sleeps in
`SDL_WaitEventTimeout` (up to 250 ms when idle) and polls each native module
after every wake. scriptc's own event loop only runs after `run()` returns, so
every scriptc callback is starved until the window closes.

**A. Mullion-native modules.** Write C workers for processes, a listener and
file watching, in the style of `http.c`/`ws.c`, each with a TS wrapper and a
test double. Fits the current loop and needs no loop change, but duplicates
what scriptc already ships, and every future Node API an app wants means
another module.

**B. One loop: Mullion runs inside scriptc's event loop.** `runLoop` becomes
async. Each turn does its work, then sleeps by awaiting a promise that
resolves either on a timeout (the same timeout the loop computes today) or
when a native waker thread reports that SDL has something to deliver. scriptc
I/O completes during that await, on time.

**B-lite. Yield once per turn.** Keep sleeping in SDL and `await
setImmediate` after each wake. Spiked: callbacks run, but every I/O hop waits
for the next wake, so an HTTP request arrived ~500 ms late. Rejected
(anti-goal).

**Picked: B.** A throwaway spike (2026-11-29, reverted; the diff was kept in
the session scratchpad) showed it working. HTTP request handled at 620 ms
against ~615 expected, file change at 702 ms against 700, 0 CPU ticks over 5
idle seconds on Wayland, keyboard input waking the loop, and all 737 tests
passing.

## Part 1: the loop runs inside scriptc's event loop

### Behaviour

- `run()` starts the loop and returns; the loop is an async function driven by
  scriptc's event loop. Code after `run(cfg, render)` at top level runs before
  the first frame, as top-level code after a blocking call never could. That
  is acceptable; document it.
- Each turn is today's turn: draw what needs drawing, dispatch events, tick
  timers and modules. Instead of `waitEvents(timeout)` it awaits
  `sleep(timeout)`, then pumps SDL events without blocking.
- `timeout` is computed exactly as today, minus the polling caps that only
  exist because workers cannot wake the loop (see "native workers" below).
  The 250 ms idle floor stays. The notification portal, SIGTERM and whatever
  SDL handles over D-Bus during a pump still rely on it, and removing it is
  separate work. *(My call.)*
  When `timeout` is 0, the turn yields with `setImmediate` instead, so scriptc
  callbacks still run between back-to-back frames.
- The sleep resolves early when:
  - the waker thread posts (display connection readable, or a Mullion native
    worker pushed an event);
  - script code calls `invalidate()` / `invalidateAll()` from a scriptc
    callback (a child process printed something, a request came in). This is
    a same-thread resolve, no native round trip.
- Key repeat: SDL generates repeats while it pumps. While a key is held
  (key-down without key-up), cap `timeout` at the repeat interval SDL uses, so
  holding a key repeats smoothly. (The spike did not cover this.)

### The waker

- New native code (its own file, e.g. `native/wake.c`) with
  `mu_waker_start(callback, context)`, `mu_waker_arm()`, `mu_waker_stop()`,
  `mu_wake()`.
- `mu_waker_start` creates an `eventfd` and finds the display connection's fd
  from the first window's SDL properties:
  `SDL_PROP_WINDOW_WAYLAND_DISPLAY_POINTER` → `wl_display_get_fd`,
  `SDL_PROP_WINDOW_X11_DISPLAY_POINTER` → `XConnectionNumber`, both looked up
  with `dlopen(…, RTLD_NOLOAD)` so Mullion gains no link dependency. It starts
  one thread. Under the offscreen driver (the test suite) there is no display
  fd and only the eventfd is watched.
- The thread waits until armed, then `poll()`s the eventfd and the display fd
  with no timeout, drains the eventfd, and invokes the foreign callback once.
  It does not read the display connection; the main thread's pump does.
  Arming before each sleep stops it from spinning on data the main thread has
  not consumed yet.
- The callback is declared with `lifetime: "retained"`, `invoke: "foreign"`
  (`ffi_format` 5). A live foreign registration keeps scriptc's loop alive, so
  shutdown releases it (a paired release binding) before the process can end.
- `mu_wake()` writes the eventfd. Every place Mullion's native code calls
  `SDL_PushEvent` from a worker goes through one helper that pushes and then
  calls `mu_wake()`. SDL's own wakeup only reaches a thread sleeping in
  `SDL_WaitEvent*`, which nothing does any more.

### Native workers

`http.c` and `ws.c` workers complete requests without pushing SDL events, which
is why the loop polls every 8 ms while one is in flight (`httpBusy()`,
`wsBusy()`) and every 50 ms while recording. Each worker that finishes
something calls `mu_wake()`, and the matching polling cap goes. A cap stays
for any module that cannot signal, with a comment saying why.

### Shutdown and process exit

- Today the process ends when the loop ends (no windows and no tray). Keep
  that: after the loop's existing teardown, release the waker, stop its
  thread, run `process` `'exit'` listeners and exit with status 0, even if the
  app left a server listening or a watcher open. A Mullion app is its UI;
  something that must outlive the UI belongs in its own process. *(My call.)*
- `MULLION_EXIT_AFTER`, SIGTERM and the quit event take the same path.

### Scripted input (`MULLION_DRIVE`)

The `wait:` verb busy-loops calling module ticks. It awaits the same sleep
instead, so scriptc callbacks run during a scripted wait and tests can wait for
a child process or a request. Other verbs keep their current behaviour; the
determinism of existing drive tests must not change.

### Tests

- A new test app (e.g. `tests/loop/`) that spawns a child, serves a request
  on a loopback port (requested by a child `curl` or by Mullion's own
  `http.get`), watches a file and arms a `setTimeout`, and prints the time each
  callback arrived while the window is open. The test checks each arrived
  within a bound (e.g. 50 ms) of when it was due.
- Idle cost: the existing quiet test (`tests/quiet`) must still pass; add an
  assertion that an idle app with a listening server and a watcher open still
  uses no measurable CPU over a few seconds, if `tests/quiet` does not already
  cover that shape.
- Exit: an app that leaves a server listening exits when its last window
  closes.
- The whole suite and `tests/toolchain.sh` stay green.

## Part 2: a `canvas` element

### API

```tsx
<canvas key="spend" style={{ width: 220, height: 220 }}
        draw={(g: Graphics) => { … }}
        onPointer={(x: number, y: number, inside: boolean) => { … }} />
```

- `draw` runs when the canvas is painted, with coordinates in the canvas's own
  logical pixels (origin top-left). Mullion scales for HiDPI.
- `onPointer` reports pointer moves over the canvas in the same coordinates,
  and `inside: false` once when the pointer leaves, so an app can hit-test its
  own shapes (MiBudget computes which segment is under the pointer from angles
  and radii). Clicks use the existing `onClick` with the same coordinates
  available. *(How `onClick` exposes coordinates is left to the builder;
  today's `onClick` takes none.)*
- `Graphics`, deliberately small:
  - path: `beginPath()`, `moveTo(x, y)`, `lineTo(x, y)`,
    `arc(cx, cy, r, start, end, counterclockwise?)` (radians, canvas
    conventions), `closePath()`;
  - `fill(color)`, `stroke(color, width, cap?: "butt" | "round")`;
  - `fillText(text, x, y, { size, bold?, color, align?: "left" | "center" |
    "right", baseline?: "top" | "middle" | "alphabetic" })` using Mullion's
    fonts.
  - Colors use Mullion's style syntax (hex, with alpha).
- No shadows, gradients, compositing modes, images or transforms. The MiBudget
  port draws its donut hole as annulus wedges instead of `destination-out`, and
  drops the slice shadows. *(My call.)*
- Animation uses Mullion's existing timers (`animate`, `onFrame`) and
  `invalidate()`, as other animated elements do.

### Rendering

- Paths are flattened to polylines in TS (arc segment count from radius, so
  small and large arcs both look round).
- Fill: simple polygons, tessellated in TS (ear clipping, or a fan when
  convex). Stroke: quads per segment, round caps and joins as fans.
- Triangles go to native code in one call per fill/stroke as a byte span of
  packed floats and drawn with `SDL_RenderGeometry` (already used in
  `native/mullion.c`).
- Edges are antialiased: e.g. a one-pixel alpha fringe along outer edges.
  The method is the builder's; the outcome must hold up next to Mullion's
  rounded rects at 1× and 2×.
- Clipped to the canvas's box like other content, scrolled with its parent.

### Tests

- Screenshot tests (`shot:` driver verb) of a pie, a ring with round caps, and
  text, checking sample pixels inside, outside and on edges, at scale 1 and 2.
- Pointer coordinates under `move:` driver actions, including leave.

## Part 3: a `modal` element

```tsx
{state.confirmDelete &&
  <modal key="confirm-delete" onDismiss={() => setState({ confirmDelete: false })}>
    <text>Ștergi rândul?</text>
    <row>
      <button key="no" onClick={…}>Anulează</button>
      <button key="yes" onClick={…}>Șterge</button>
    </row>
  </modal>}
```

- A modal floats centred over its window, above everything including
  popovers, with the rest of the window dimmed. *(Dim colour and amount: a
  style default the app can override.)*
- While open, pointer and keyboard input outside it is blocked; focus moves
  into it and Tab cycles within it. Escape and a press on the dimmed area call
  `onDismiss`.
- It reuses the popover machinery (layering, dismissal) where it can.
- `window.confirm` call sites in a port become a state flag plus a modal. No
  imperative `confirm()` returning a promise. *(My call: it keeps Mullion
  declarative.)*
- Tests: drive tests for open, blocked input outside, Escape, dismissal by
  press outside, focus and Tab containment.

## Part 4: `runtime/format.ts`

```ts
formatNumber(value, { locale: "ro-RO", minimumFractionDigits: 2, maximumFractionDigits: 2 })
formatCurrency(value, "RON", { locale: "ro-RO", maximumFractionDigits: 2 })
formatDate(date, { locale: "ro-RO", style: "date" | "datetime" | "monthYear" })
```

- Locales: `ro-RO` and `en-US`, from a small data table (decimal and group
  separators, grouping rule, currency pattern, month names, date and time
  patterns). Adding a locale means adding a table entry.
- Output must match Node's `Intl` byte for byte for the supported options,
  including the narrow no-break spaces some locales use. For example, Node
  prints for `ro-RO`: `1.234.567,89 RON`, `-1.234,50 EUR`, `0,50 RON`,
  `1.000,00` (999.999 at two digits), `05.01.2026`, `05.01.2026, 09:03:07`,
  `ianuarie 2026`.
- Rounding follows `Intl`'s default (half-expand).
- Dates use local time, as `toLocaleString` does.
- Tests: a table of values × options per locale, with expected strings
  generated once by Node and checked in (`tests/format/`), plus a script that
  regenerates and diffs them against Node when run by hand.

## Order of work

Each item is one or more commits on `master`, with the suite green and the
three messaging apps built, restarted and working after each:

1. The waker and the async loop (part 1), with its test.
2. Native workers signal the waker; drop the polling caps they made necessary.
3. `runtime/format.ts` (part 4).
4. `modal` (part 3).
5. `canvas` (part 2).
6. README and `AGENTS.md`: the loop model (scriptc's `node:` APIs work in
   apps, top-level code after `run()`, exit when the UI is gone), and the new
   element and module docs.

After that, the MiBudget port gets its own design.

## Left to the builder

- File and function names, how the waker's states are encoded, whether the
  waker lives in `mullion.c` or its own file.
- The antialiasing technique for canvas edges, tessellation details, arc
  segment counts.
- How `onClick` on a canvas exposes coordinates.
- Exact latency bound and CPU measurement method in the loop test, within the
  goals above.
- Whether `modal` shares code with `popover` or sits beside it.

## Open risks

- **papaparse and other npm dependencies.** MiBudget's UI uses papaparse.
  Whether scriptc compiles it is not checked here; the port's design must
  check it (fallback: a small CSV parser in the app). The MCP SDK and zod are
  used only by MiBudget's separate MCP server, which stays a Node process.
- **Display fd edge cases.** Events that the Wayland client library has
  already read into its queue (by EGL during a swap, say) do not make the fd
  readable. If the loop misses input that way, the main thread can check the
  queue (`wl_display_prepare_read` returning -1 means events are queued)
  before sleeping. Watch for it in testing; the spike did not hit it.
- **Running Mullion apps use far more than the bench.** Measured 2026-11-29:
  mullion-messenger 217 MiB private after 3 h 42 min. That is not this work's
  problem, but it shrinks the gain of every port and should be looked at
  before the port is measured.
