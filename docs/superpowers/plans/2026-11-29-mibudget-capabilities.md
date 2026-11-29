# MiBudget capabilities Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let Mullion apps use scriptc's `node:` async APIs with on-time callbacks, and add a `canvas` element, a `modal` element and Romanian/English number and date formatting.

**Architecture:** `runLoop` becomes an async function that sleeps by awaiting a promise inside scriptc's event loop; a native thread polls the display connection and an eventfd and wakes the loop through an `ffi_format` 5 foreign callback. Canvas geometry is built in TS (flatten, tessellate, antialias fringe) and drawn natively with `SDL_RenderGeometry`. Modal reuses the popover layering. Formatting is a table-driven TS module checked against Node's `Intl`.

**Tech Stack:** TypeScript compiled by scriptc 0.4.17 (`node_modules/.bin/scriptc`), C11 with SDL3, bash test scripts, Node 25 (only to generate format fixtures).

**Spec:** `docs/superpowers/specs/2026-11-29-mibudget-capabilities-design.md`

## Global Constraints

- One branch, `master`. One commit per task (more if a task says so). Every commit message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Messages say what the commit does, nothing about the process.
- Codex may share the worktree: before each commit, `git fetch` and check `git log HEAD..origin/master` and `git status`; stage only your own hunks.
- Every new source file starts with the MPL header used across the repo (copy the first four lines of `runtime/app.ts` or, for shell, of `tests/heap.sh`).
- Every FFI binding is declared in `runtime/native.ts`, with a wrapper exported from there; nothing else declares `mu*` functions. Unused imports fail the build.
- A new system library also goes into `tests/toolchain/probe-ffi.json` (this plan adds none: `dlopen`/`pthread`/`eventfd` are libc).
- Never `pgrep -f` / `pkill -f`; use `waitproc` or saved PIDs.
- After every task: `./scripts/build.sh` succeeds and `./tests/run.sh` ends with `ALL TESTS PASSED` (it takes over 10 minutes; run it in the background).
- **APPS CHECK**, required after every task that changes `runtime/` or `native/` (tasks 1, 2, 3, 5, 6; task 4 needs the build step only). For each of `~/Projects/mullion-messenger`, `~/Projects/mullion-whatsapp`, `~/Projects/mullion-instagram`:
  1. `scripts/build.sh` in the app's folder succeeds.
  2. Restart the running copy: find its `scripts/run.sh` process with `ps -eo pid,ppid,args`, kill that process and its two children (the UI and `-core`) by PID, then start it again from the app's folder with `setsid -f scripts/run.sh >/dev/null 2>&1`. Leave messenger's second-account core (`--data-dir …-john`) alone.
  3. Check it by hand: the window is listed by `hyprctl clients -j`, a screenshot of it (`grim -g` from its `at`/`size`) shows chats loaded, and the app's log or UI shows a new message arriving within a few minutes. Tray icon and a notification still work (messenger: send yourself a message from the phone if needed).
  4. If an app needs a change to work, commit it in that app's repo in the same step, with its own message and the same trailer.
  Report the result of the check in the task's summary.

## Review Focus

- **An app that leaves a server listening or a child running when its last window closes** must exit (status 0), not hang. Test in Task 2 (`tests/loop.sh`, "exits with a listener open").
- **`invalidate()` from a scriptc callback while the loop sleeps** must repaint promptly, not at the next 250 ms wake. Test in Task 2 (frame count rises within 50 ms of the child's output).
- **A key held down** must keep repeating while the loop would otherwise sleep 250 ms. Test in Task 2 (unit test of `loopTimeout` with a held key).
- **A canvas inside a scrolled view**: drawing is clipped to the view, and `onPointer`/`onClick` coordinates are relative to the canvas as shown, scroll included. Test in Task 6 (`tests/canvas.sh`, "scrolled canvas").
- **Escape with a popover open inside a modal** closes only the popover; the next Escape closes the modal. Test in Task 5 (`tests/modal.sh`).

---

### Task 1: The waker

**Files:**
- Create: `native/wake.c`
- Modify: `native/mullion.c` (every `SDL_PushEvent(` call → `mu_push_event(`; declare `bool mu_push_event(SDL_Event *e);` after the SDL include)
- Modify: `scripts/build-native.sh` (compile `native/wake.c` to `native/wake.o`, add it to the `ar` line)
- Modify: `runtime/ffi.json` (`"ffi_format": 5`; new bindings below)
- Modify: `runtime/native.ts`
- Create: `tests/wake/main.ts`, `tests/wake.sh`
- Modify: `scripts/build.sh` (build `out/wake` like `out/unit`), `tests/run.sh` (run `tests/wake.sh`)

**Interfaces:**
- Produces (C, `native/wake.c`):
  - `typedef void (*mu_wake_cb)(void *ctx);`
  - `int mu_waker_start(mu_wake_cb cb, void *ctx)` → `1` watching a display fd, `0` eventfd only (offscreen driver or no window), `<0` failure. Starts one detached-at-stop thread. A second call while running returns the current mode.
  - `void mu_waker_release(mu_wake_cb cb, void *ctx)` → no-op native side of the paired release (the waker must already be stopped).
  - `void mu_waker_arm(void)`; `int mu_waker_stop(void)` (sets a stop flag, writes the eventfd, joins the thread, closes the eventfd; idempotent); `void mu_wake(void)`; `bool mu_push_event(SDL_Event *e)` (push, then `mu_wake()`).
- Produces (TS, `runtime/native.ts`):
  - `wakerStart(onWake: () => void): number`, `wakerRelease(onWake: () => void): void` (must pass the same function value), `wakerArm(): void`, `wakerStop(): void`, `wake(): void`.
- FFI declarations: `muWakerStart` with params `[{ "callback": { "id": "wake", "params": [{ "context": "wake" }], "returns": "void", "lifetime": "retained", "invoke": "foreign" } }, { "context": "wake" }]` returning `i32`; `muWakerRelease` with `[{ "callback": { "release": "muWakerStart:wake" } }, { "context": "muWakerStart:wake" }]` returning `void`; `muWakerArm`, `muWake` (no params, `void`); `muWakerStop` (no params, `i32`).

The thread: wait on a condition variable until armed (or stopping); clear the armed flag; `poll()` the eventfd and, if found, the display fd with timeout −1; drain the eventfd; if not stopping, call `cb(ctx)` once. Display fd: from `SDL_GetWindows`' first window, `SDL_PROP_WINDOW_WAYLAND_DISPLAY_POINTER` → `wl_display_get_fd` or `SDL_PROP_WINDOW_X11_DISPLAY_POINTER` → `XConnectionNumber`, each looked up with `dlopen(lib, RTLD_NOW | RTLD_NOLOAD)` + `dlsym` (`libwayland-client.so.0`, `libX11.so.6`). Reference: the spike's `spike_waker.c` in the session scratchpad if still present; otherwise this description is complete.

- [ ] **Step 1: Write the failing test** `tests/wake/main.ts` (plain TS against `runtime/native.ts`, like `tests/unit/main.ts`): init SDL offscreen, `wakerStart(onWake)` and expect `0`; arm, call `wake()` from a `setTimeout(…, 20)`; `onWake` records `Date.now()`. Then arm again and expect no second delivery within 100 ms without a `wake()`. Then `wakerStop()`, `wakerRelease(onWake)`, print results and exit. Lines printed: `wake: mode 0`, `wake: delivered after <ms>` (≤ 40 expected), `wake: no spurious delivery`, `wake: stopped`. `tests/wake.sh` checks those four lines (with `<ms>` ≤ 40) in the `check` style of `tests/heap.sh` and that the process exits within 5 s (`timeout 5`).
- [ ] **Step 2: Run it to see it fail**: `./scripts/build.sh` fails at `out/wake` (bindings missing).
- [ ] **Step 3: Implement** `native/wake.c`, the `mu_push_event` substitution, `build-native.sh`, `ffi.json`, `native.ts` as in Interfaces.
- [ ] **Step 4: Run** `./scripts/build.sh && ./tests/wake.sh` → `wake: 4 passed, 0 failed`. Run the full suite → `ALL TESTS PASSED`.
- [ ] **Step 5: APPS CHECK.**
- [ ] **Step 6: Commit** `native/wake.c native/mullion.c scripts/build-native.sh scripts/build.sh runtime/ffi.json runtime/native.ts tests/wake tests/wake.sh tests/run.sh` — "Wake scriptc's event loop from a native thread".

### Task 2: The loop sleeps in scriptc's event loop

**Files:**
- Create: `runtime/sleep.ts`
- Modify: `runtime/app.ts` (`run`, `runLoop`, `invalidateAll`, the `wait:` drive verb, the timeout computation, shutdown)
- Create: `tests/loop/main.tsx`, `tests/loop.sh`
- Modify: `tests/unit/main.ts` (tests of `loopTimeout`), `scripts/build.sh`, `tests/run.sh`

**Interfaces:**
- Consumes: Task 1's `wakerStart`, `wakerRelease`, `wakerArm`, `wakerStop`.
- Produces (`runtime/sleep.ts`):
  - `startWaking(): number` (calls `wakerStart` with a module-level handler; returns the mode), `stopWaking(): void` (stop, then release).
  - `sleep(ms: number): Promise<void>` resolves after `ms`, or earlier on a wake or `kick()`; `ms <= 0` resolves via `setImmediate`. Arms the waker before waiting. At most one sleep is pending.
  - `kick(): void` resolves the pending sleep, if any (same thread, no native call).
- Produces (`runtime/app.ts`):
  - `export async function runLoop(): Promise<void>`; `run()` calls `void runLoop()` and returns.
  - `export function loopTimeout(armed: number, keyHeld: boolean, needsRedraw: boolean, animLeftMs: number, httpBusy: boolean, recordingBusy: boolean): number` — today's rules (250 ms floor when `armed < 0`; `min(armed, 250)`; 8 ms while `httpBusy`, 50 ms while `recordingBusy`; 0 when `needsRedraw`; `animLeftMs` when smaller and ≥ 0), plus: `keyHeld` caps it at `KEY_REPEAT_POLL_MS = 16`. (Task 3 removes the http/recording parameters.)
  - `invalidateAll()` also calls `kick()`.

The turn body is unchanged except: `waitEvents(timeout, handle)` becomes `await sleep(timeout)` followed by `pumpEvents(handle)`, timed for the busy log as before. A held key is tracked from `EV_KEY_DOWN`/`EV_KEY_UP` (and cleared on focus out). The `wait:` drive verb loops `await sleep(…)` plus the module ticks until its deadline instead of busy-looping. After the existing teardown at the end of `runLoop`: `stopWaking()`, then `process.exit(0)`. `waitEvents` and its import go if nothing else uses them.

- [ ] **Step 1: Write failing unit tests** in `tests/unit/main.ts`: `loopTimeout(-1, false, false, -1, false, false) === 250`; `loopTimeout(40, false, false, -1, false, false) === 40`; `loopTimeout(-1, true, false, -1, false, false) === 16`; `loopTimeout(-1, false, true, -1, false, false) === 0`; `loopTimeout(-1, false, false, 30, false, false) === 30`; `loopTimeout(-1, false, false, -1, true, false) === 8`.
- [ ] **Step 2: Write the failing app test** `tests/loop/main.tsx`: at start it spawns `sh -c 'sleep 0.2; echo out'`, opens `http.createServer` on `127.0.0.1:0` and has a child `curl` request `/cb` 300 ms after listening, `fs.watch`es a temp file that a `setTimeout(…, 400)` rewrites, and arms `setTimeout(…, 100)`. Each callback calls `invalidate()` and prints `loop: <event> late=<ms>` (actual minus due time, from `Date.now()`), and the render prints `frame <n>` on each paint (via `onFrame`-free counting in the render function). After all four arrived it prints `loop: done` and closes its window with the server still listening. `tests/loop.sh` runs it offscreen with `timeout 10` and checks: each of `child`, `http`, `watch`, `timeout` has `late` ≤ 50; a `frame` line follows each event line before the next event; `loop: done` is printed; the process exits 0 before the timeout ("exits with a listener open").
- [ ] **Step 3: Run** both to see them fail (unit: `loopTimeout` missing; loop: events arrive only after close, or the process never exits).
- [ ] **Step 4: Implement** `runtime/sleep.ts` and the `runtime/app.ts` changes as in Interfaces.
- [ ] **Step 5: Run** `./scripts/build.sh && SDL_VIDEODRIVER=offscreen ./out/unit && ./tests/loop.sh` → all pass. Then the full suite → `ALL TESTS PASSED`. Then on the real display: `./out/tasks &` for 5 s, CPU ticks from `/proc/<pid>/stat` fields 14+15 stay 0 while idle.
- [ ] **Step 6: APPS CHECK.**
- [ ] **Step 7: Commit** — "Run the loop inside scriptc's event loop, so node: callbacks arrive while windows are open".

### Task 3: Native workers wake the loop

**Files:**
- Modify: `native/http.c`, `native/ws.c` (call `mu_wake()` whenever a worker completes a request, receives a message, or changes state the TS side ticks for; declare `void mu_wake(void);`)
- Modify: whichever native code backs `recordingBusy()` (find it from `runtime/recording.ts`), likewise
- Modify: `runtime/app.ts` (`loopTimeout` drops `httpBusy`/`recordingBusy` and their caps for every module that now signals; any cap kept gets a comment saying why)
- Modify: `tests/unit/main.ts`, `tests/loop/main.tsx`, `tests/loop.sh`

**Interfaces:**
- Consumes: `mu_wake()` from Task 1; `loopTimeout` from Task 2.
- Produces: `loopTimeout(armed, keyHeld, needsRedraw, animLeftMs)` (four parameters).

- [ ] **Step 1: Extend the loop test**: after `loop: done`'s four events, `tests/loop/main.tsx` also makes a Mullion `http.get` (`runtime/http.ts`) to its own server and prints `loop: mullion-http late=<ms>`; `tests/loop.sh` requires ≤ 20. Update the unit tests to the four-parameter signature (drop the 8 ms case).
- [ ] **Step 2: Run** to see the build fail (signature) — then, with only the signature changed and the caps removed, see `mullion-http` arrive up to 250 ms late.
- [ ] **Step 3: Implement** the `mu_wake()` calls.
- [ ] **Step 4: Run** `./tests/loop.sh`, `./tests/net.sh`, `./tests/quiet.sh`, `./tests/record.sh` → pass; full suite → `ALL TESTS PASSED`.
- [ ] **Step 5: APPS CHECK.**
- [ ] **Step 6: Commit** — "Wake the loop when a request, socket or recording worker has news, instead of polling".

### Task 4: `runtime/format.ts`

**Files:**
- Create: `runtime/format.ts`, `tests/format/cases.mjs`, `tests/format/gen.mjs`, `tests/format/expected.ts` (generated, committed), `tests/format/main.ts`, `tests/format.sh`
- Modify: `scripts/build.sh`, `tests/run.sh`

**Interfaces:**
- Produces:
  - `type Locale = "ro-RO" | "en-US";`
  - `formatNumber(value: number, opts: { locale: Locale; minimumFractionDigits?: number; maximumFractionDigits?: number }): string`
  - `formatCurrency(value: number, currency: string, opts: { locale: Locale; minimumFractionDigits?: number; maximumFractionDigits?: number }): string`
  - `formatDate(date: Date, opts: { locale: Locale; style: "date" | "datetime" | "monthYear" }): string`
  - Each matches `Intl.NumberFormat(locale, opts)` / `Intl.NumberFormat(locale, { style: "currency", currency, …opts })` / `toLocaleDateString(locale)`, `toLocaleString(locale)`, `toLocaleString(locale, { month: "long", year: "numeric" })` byte for byte, defaults included (number: 0–3 fraction digits; currency: 2). Half-expand rounding on the exact decimal value of the double.
- Produces (tests): `cases.mjs` exports the inputs; `gen.mjs` (run by hand with Node: `node tests/format/gen.mjs > tests/format/expected.ts`) writes `export const EXPECTED: { fn: string; args: string; want: string }[]` with values built from Node's `Intl`; `main.ts` replays each case through `format.ts` and prints `ok`/`FAIL` lines and `format: N passed, M failed`.

Cases (both locales): values `0`, `-0`, `0.5`, `1.005`, `2.675`, `999.999`, `1234.5`, `-1234.5`, `1234567.891`, `-0.004`, `1e9`; number options `{}`, `{min 2,max 2}`, `{max 0}`, `{min 1,max 3}`; currencies `RON`, `EUR`, `USD` with `{}` and `{max 2}`; dates `new Date(2026, 0, 5, 9, 3, 7)`, `new Date(2026, 10, 29, 14, 5, 0)`, `new Date(2026, 11, 31, 23, 59, 59)`, `new Date(2026, 6, 1, 0, 0, 0)` in all three styles. Known Node outputs (ro-RO) that must appear: `1.234.567,89 RON`, `-1.234,50 EUR`, `0,50 RON`, `1.000,00`, `05.01.2026`, `05.01.2026, 09:03:07`, `ianuarie 2026`.

- [ ] **Step 1: Write** `cases.mjs`, `gen.mjs`, generate `expected.ts`, write `main.ts`, `tests/format.sh` (exit status from the counts).
- [ ] **Step 2: Run** `./scripts/build.sh` → fails (`format.ts` missing).
- [ ] **Step 3: Implement** `runtime/format.ts` with one table per locale (decimal, group, grouping size, currency pattern, month names, date and time patterns including the exact space characters Node emits).
- [ ] **Step 4: Run** `./tests/format.sh` → `format: <all> passed, 0 failed`; full suite green.
- [ ] **Step 5: APPS CHECK** (build only is enough here: the apps don't import `format.ts`; still rebuild all three to prove nothing else moved).
- [ ] **Step 6: Commit** — "Format numbers, currency and dates in Romanian and US English".

### Task 5: The `modal` element

**Files:**
- Modify: `runtime/dom.ts` (`TAG_MODAL = 10`; `Node.scrim: Color`), `runtime/elements.ts` (`modal`), `compiler/src/lower.ts` (lower `<modal>`; add `"modal"` to `ELEMENT_HELPERS`), `runtime/jsx.d.ts` (`ModalProps`, `IntrinsicElements.modal`), `runtime/layout.ts` (centre modals in the window after `placePopovers`), `runtime/paint.ts`, `runtime/events.ts`
- Create: `tests/modal/main.tsx`, `tests/modal.sh`
- Modify: `scripts/build.sh`, `tests/run.sh`

**Interfaces:**
- Produces: `modal(style: Style, key: string, scrim: string, children: number[], onDismiss: () => void): number` in `runtime/elements.ts`; JSX `<modal key onDismiss scrim?>` with `scrim` defaulting to `"#00000080"`.
- Behaviour: out of flow like a popover; laid out at its content size, centred in the window. Paint order: tree, popovers outside any modal, then for each open modal (in tree order) the scrim over the whole window and the modal, then popovers inside modals. `hitTop`: popovers inside modals, then the topmost modal; a press outside the modal returns a scrim hit that dismisses the modal and reaches nothing else. Pointer hover and wheel outside the modal do nothing. When a modal opens, focus moves to its first focusable child; Tab/Shift-Tab cycle within it; focus returns to the previously focused key when it closes. Escape: dismiss open popovers if any (existing behaviour), otherwise the topmost modal. A modal is a boundary for `clickableAncestor`/`focusableAncestor`/`scrollableAncestor` like a popover.

- [ ] **Step 1: Write the failing test** `tests/modal/main.tsx`: a 320×240 window with a background button `bg` and a button `ask` that opens a modal holding `no`, `yes` and a button `more` that opens a popover inside the modal; every handler prints a line (`open`, `bg`, `yes`, `no`, `dismiss`, `menu`, `menu-dismiss`). `tests/modal.sh` (style of `tests/popover.sh`) checks: clicking `ask` then a pixel of the scrim is the scrim colour blended over white, and a modal pixel is the modal background; clicking `@bg` while open prints `dismiss` and not `bg`; `key:27` prints `dismiss`; Tab from `no` goes to `yes`, then `more`, then back to `no` (frame focus lines); opening `more` then `key:27` prints `menu-dismiss` only, a second `key:27` prints `dismiss`; after close, focus is back on `ask`; `@bg` then works (`bg`).
- [ ] **Step 2: Run** → build fails (`<modal> is not part of the dialect`).
- [ ] **Step 3: Implement** per Interfaces.
- [ ] **Step 4: Run** `./tests/modal.sh`, `./tests/popover.sh` → pass; full suite green.
- [ ] **Step 5: APPS CHECK.**
- [ ] **Step 6: Commit** — "Add a modal element for questions that need an answer".

### Task 6: The `canvas` element

**Files:**
- Create: `runtime/graphics.ts` (the `Graphics` class and pure geometry), `tests/canvas/main.tsx`, `tests/canvas.sh`
- Modify: `native/mullion.c` (`mu_draw_triangles`), `runtime/ffi.json`, `runtime/native.ts` (`drawTriangles`), `runtime/dom.ts` (`TAG_CANVAS = 8` (the free slot); `Node.onDraw`, `Node.onPointer`, `Node.onCanvasClick` indices; `Tree.drawHandlers`, `Tree.pointerHandlers`, `Tree.canvasClickHandlers`), `runtime/elements.ts` (`canvas`), `compiler/src/lower.ts`, `runtime/jsx.d.ts` (`CanvasProps`), `runtime/paint.ts`, `runtime/events.ts`, `tests/unit/main.ts`, `scripts/build.sh`, `tests/run.sh`

**Interfaces:**
- Produces (C): `int mu_draw_triangles(int win, const uint8_t *data, size_t len, uint8_t r, uint8_t g, uint8_t b, uint8_t a)` — `data` is packed little-endian `float32` triples `(x, y, coverage)` in window logical pixels, three vertices per triangle; vertex alpha = `a * coverage`; drawn with `SDL_RenderGeometry` under the window's current clip and scale. FFI `muDrawTriangles` params `["i32", "bytes", "u8", "u8", "u8", "u8"]`, returns `i32`.
- Produces (TS `runtime/native.ts`): `drawTriangles(win: number, data: Uint8Array, r: number, g: number, b: number, a: number): void`.
- Produces (TS `runtime/graphics.ts`):
  - `class Graphics` with `beginPath()`, `moveTo(x, y)`, `lineTo(x, y)`, `arc(cx, cy, r, start, end, counterclockwise = false)`, `closePath()`, `fill(color: string)`, `stroke(color: string, width: number, cap: "butt" | "round" = "butt")`, `fillText(text: string, x: number, y: number, opts: { size: number; bold?: boolean; color: string; align?: "left" | "center" | "right"; baseline?: "top" | "middle" | "alphabetic" })`. Colours parse like style colours (`hexColor`). Coordinates are canvas-local; `Graphics` holds the canvas's window origin and adds it.
  - Pure, unit-tested: `arcSegments(r: number, sweep: number): number` (enough that each chord deviates < 0.25 px from the arc, minimum 2); `fillTriangles(poly: number[]): number[]` (ear clipping for a simple polygon given as x,y pairs; output x,y,coverage triples, plus a half-pixel coverage-0 fringe on the outline, the technique `mu_image_draw_round` uses); `strokeTriangles(points: number[], closed: boolean, width: number, cap: "butt" | "round"): number[]` (quads per segment, round joins and caps as fans, same fringe).
- Produces (elements/JSX): `canvas(style: Style, key: string, draw: (g: Graphics) => void, onPointer: ((x: number, y: number, inside: boolean) => void) | null, onClick: ((x: number, y: number) => void) | null): number`; JSX `<canvas key style draw onPointer? onClick?>`; `key` required (as for `button`). Canvas `onClick` takes canvas-local coordinates, unlike other elements' `onClick`.
- Behaviour: `paintNode` for `TAG_CANVAS` paints background/border as any box, then calls the draw handler with a `Graphics` for the node, clipped to the node's box within the current clip. Pointer: `mouseMove` over a canvas calls `onPointer(localX, localY, true)`; moving off it (or `EV_MOUSE_LEAVE`) calls `onPointer(lastX, lastY, false)` once. Local coordinates subtract the node's on-screen origin, scroll offsets included (add `screenOrigin(t, id): { x: number; y: number }` in `runtime/events.ts` and use it here and in `drivePointY` if it simplifies). A press-release on a canvas calls `onClick(localX, localY)`.

- [ ] **Step 1: Write failing unit tests** (`tests/unit/main.ts`): `arcSegments(10, 2π) >= 8`; `arcSegments(200, 2π) > arcSegments(10, 2π)`; a unit square through `fillTriangles` covers area 1 ± 0.01 counting only coverage-1 triangles, and every fringe vertex lies within 0.5 px of the outline; a concave L polygon yields triangles none of which has its centroid outside the polygon; `strokeTriangles([0,0, 10,0], false, 2, "butt")` covers area 20 ± 0.1 and with `"round"` area 20 + π ± 0.2.
- [ ] **Step 2: Write the failing app test** `tests/canvas/main.tsx`: a 320×240 window, background white, with (a) a 200×200 canvas at (0,0) drawing a pie of two wedges (`#ff0000` from −π/2 to π/2, `#0000ff` the rest, centre (100,100), r 80) and centred text; (b) inside a 100-px-high `scroll` holding 300 px of content, a 100×100 canvas drawing a green ring (`stroke("#00a000", 12, "round")` on an arc of r 30 from −π/2 to π) starting 150 px down; each canvas reports `pointer x y inside` and `click x y` lines. `tests/canvas.sh` checks with `shot:` and `px`: (130,100) red, (70,100) blue, (100,15) on the wedge boundary is neither pure red nor pure blue (antialiased), (195,100) white; after `wheel` scrolling the second canvas into view, a pixel on its ring is green and a pixel of the ring outside the scroll's box is not drawn ("scrolled canvas"); `move:` over the first canvas prints its local coordinates; moving off prints `inside false` once; `click:` on the scrolled canvas prints coordinates relative to the canvas as shown. The offscreen driver runs at scale 1; other scales are checked by eye in Step 5.
- [ ] **Step 3: Run** → build fails (`<canvas> is not part of the dialect`; unit functions missing).
- [ ] **Step 4: Implement** `mu_draw_triangles`, bindings, `runtime/graphics.ts`, the element, lowering, JSX types, paint and events per Interfaces.
- [ ] **Step 5: Run** `SDL_VIDEODRIVER=offscreen ./out/unit`, `./tests/canvas.sh` → pass; full suite green. Look at the two screenshots yourself next to a rounded-rect screenshot from `tests/rounded.sh`: edges must look as smooth. Then run `out/canvas` on the real display, screenshot its window with `grim -g`, and check for seams between triangles and jagged edges at the monitor's scale (do not change the monitor's scale; report which scale was checked).
- [ ] **Step 6: APPS CHECK.**
- [ ] **Step 7: Commit** — "Add a canvas element for charts and other drawn shapes".

### Task 7: Documentation

**Files:**
- Modify: `README.md` (elements table: `canvas`, `modal`; a section on the loop model: scriptc's `node:` APIs — `child_process`, `http`, `fs.watch`, `crypto`, timers, promises — work in apps and their callbacks arrive while windows are open; `run()` returns at once, so code after it runs before the first frame; the process exits when the last window and tray are gone, even with servers or watchers open; a section on `runtime/format.ts` and its locales; the environment variables table if Task 2 or 6 added any)
- Modify: `AGENTS.md` (the same facts, briefly: prefer scriptc's `node:` modules over new native modules; `Intl` locales other than `en`/`en-US` do not compile, use `runtime/format.ts`)
- Modify: `runtime/jsx.d.ts` doc comments if Tasks 5–6 left any thin

- [ ] **Step 1: Write** the sections, using only behaviour the tests in Tasks 1–6 prove.
- [ ] **Step 2: Check** every code sample in the new sections builds: put each in a temporary app under the scratchpad, `node compiler/dist/cli.js build`, delete it.
- [ ] **Step 3: Commit** — "Document the event loop, canvas, modal and formatting".
