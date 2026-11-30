# Mullion for agents

A brief for an AI coding agent writing a Mullion app or working on Mullion. The
[README](README.md) has the full reference; this is what to keep in mind.

## What you are writing

TypeScript with JSX, compiled to a native binary by `mullion build`. It looks
like React and is not React: there are no hooks, no `useState` and no
reconciler. State lives in ordinary variables and objects. `render()` returns
the whole tree, and the runtime calls it again after every input event, timer,
network or media callback. Code that changes state from anywhere else, a
`node:` callback included, calls `invalidate()`.

```tsx
let count = 0;
function render(): number {
  return (
    <box style={{ padding: 24, gap: 12 }}>
      <text>{"Pressed " + String(count) + " times"}</text>
      <button key="press" onClick={() => { count++; }}>Press</button>
    </box>
  );
}
```

## The rules `tsc` enforces

Breaking one of these is a build error, not a runtime surprise. Read the error,
fix the line.

- `button`, `field`, `scroll`, `popover`, `modal` and `canvas` need a `key`,
  and so should a `box` with `onClick` or a `selectable` `text`.
- `text` has exactly one string child. Build the string first
  (`"a" + String(n)`); use `spans` for colours along it.
- `style={{ ... }}` is an inline object literal from a closed vocabulary
  (README, [Styles](README.md#styles)). Colours are hex literals.
- No fragments, no spread props, no `className`. A list is
  `items.map((x) => <row key={x.id}>…</row>)`; a conditional child is
  `cond ? [<a/>] : []`.
- Handlers may capture app state but never elements, and state never points
  back at nodes: the runtime is reference counted, and a cycle leaks.
- Nothing that needs a JavaScript engine at runtime (`eval`).
  `node:fs`, `process.env`, classes and closures are fine.
- `Intl` with a locale other than the default, `"en-US"` or `"en"`
  (`toLocaleString("ro-RO")`) does not compile. Use `runtime/format.ts`:
  `formatNumber`, `formatCurrency` and `formatDate` for `ro-RO` and `en-US`,
  the same bytes Node prints.

## Async work and the event loop

- `run()` paints the first frame and returns; the loop goes on inside
  scriptc's event loop, so code after `run()` runs once, after that frame.
- scriptc's `node:` modules work alongside the windows: `child_process`,
  `http` servers, `fs.watch`, `crypto`, timers, promises. Reach for them
  before adding native code to Mullion. Their callbacks run on the render
  thread, and one that changes what is shown must call `invalidate()`;
  Mullion's own callbacks repaint without it.
- The process exits with status 0 when the last window and tray are gone,
  even with a server listening or a watch open; `process.on("exit")`
  listeners run first.
- `animate()` returns one handle for the whole animation; `cancel(handle)`
  stops it at any point. Cancel the old one before retargeting a value.
- An app's own modules may be imported as `./module.ts`, the spelling
  `node --test` needs, as well as `./module.js`.

## Window settings and elements worth knowing

- `Config.minWidth` / `Config.minHeight` set the smallest window the user can
  resize to (0 means no limit). `Config.appId` names the app to the desktop
  (Wayland app_id, X11 WM_CLASS, matched by `StartupWMClass`), so the launch
  script need not export `SDL_APP_ID`.
- `<button disabled={busy}>` greys a button out (half its colours) and makes
  it inert: no click, press, Return, hover, hand cursor or Tab stop. Keep the
  `onClick`; it is simply not called.
- `minHeight` / `minWidth` on a box count in its parent's size, so siblings
  after the parent never overlap it.
- `wrap: false` keeps a text or button label on one line (its min-content
  width becomes 0, so it shrinks instead of wrapping); add
  `overflow: "ellipsis"` to end a cut line in "…" rather than clipping it.
  Use it for select labels, table headers and other one-line cells.
- `<modal key onDismiss>` asks a question over the dimmed window: nothing
  outside it takes input, Escape or a press outside calls `onDismiss`, and
  focus returns afterwards. Render it while the app's state says it is open.
- `<canvas key draw onPointer? onClick?>` draws charts: `draw(g)` gets a
  `Graphics` (`runtime/graphics.ts`) with `moveTo`, `lineTo`, `arc`,
  `closePath`, `fill`, `stroke` and `fillText`, in canvas-local pixels. Give
  it a `width` and `height`.
- Not there yet, so do not reach for them: italic, gradients, a hover title
  (tooltip) on a box, a disabled text field, a file chooser title. A canvas
  with `onClick` shows the hand cursor over its whole box.

## The loop

Build, run headless, drive it, look at the frame:

```sh
mullion build app.tsx -o app        # or: node compiler/dist/cli.js build …
SDL_VIDEODRIVER=offscreen MULLION_DUMP=1 \
MULLION_DRIVE="click:@press|click:@press|shot:/tmp/after.bmp|close" ./app
```

Then open `/tmp/after.bmp` and check it (here it should say "Pressed 2 times").
End the script with `close`, or the app keeps running after the last verb.
Click by `key` (`click:@press`) rather than by coordinates, so the script still
works when the layout moves. Useful switches:

| variable | tells you |
|---|---|
| `MULLION_DUMP=1` | which boxes overflow their content |
| `MULLION_DRIVE_TRACE=1` | where each click landed |
| `MULLION_FRAME_LOG=1` | where each frame's time went |
| `MULLION_STATS=1` | frames, memory and text cache at exit |
| `MULLION_EXIT_AFTER=N` + `MULLION_CAPTURE=f.bmp` | the Nth frame, saved |

File choosers, notifications, trays, media and recording have deterministic
stand-ins (`MULLION_DIALOG_TEST=1` and friends; see the README's
[Testing](README.md#testing)), so you can test them without a desktop.

## Working on Mullion itself

- `./scripts/build.sh` builds everything into `out/`; `./tests/run.sh` runs the
  suite. Builds and tests take a lock, so concurrent runs queue rather than
  clobber each other.
- The build uses scriptc from `node_modules` (see
  [Toolchain](README.md#toolchain)); `tests/toolchain.sh` fails on a scriptc
  that drops FFI calls in initializer position. Do not work around that with
  `| 0` tricks.
- A new system library must also go into `tests/toolchain/probe-ffi.json`.
- `native/mullion.c` follows scriptc's FFI ABI: scalar returns, objects behind
  generation-tagged handles, strings borrowed for the call, events pulled by
  the loop and never pushed.
- Every source file starts with the SPDX MPL-2.0 header and the copyright
  notice; keep them on new files.
