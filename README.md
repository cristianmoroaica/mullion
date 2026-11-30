# Mullion

Compile a React-shaped TypeScript UI to a single native executable. No Node, no
V8, no Chromium, no JavaScript engine in the binary.

```
  app.tsx  ──►  mullion  ──►  app.ts  ──►  scriptc  ──►  ./app
             (JSX lowering)            (native codegen)
```

Mullion is for writing native desktop apps in TypeScript with a React-like
syntax, and shipping them as one small executable. The name is a nod to what it
does on screen: a mullion is the bar that divides a window into panes, and the
toolkit lays out native windows in rows and columns of panes.

> **Status: alpha (0.1.0-alpha.1).** Linux only (Wayland and X11 through SDL3).
> The API will change. Licensed under [MPL-2.0](#license). It compiles through
> [scriptc](https://github.com/vercel-labs/scriptc); see
> [Toolchain](#toolchain).

```tsx
import { Config, run } from "../mullion/runtime/app.js";  // path to your checkout

let count = 0;

function render(): number {
  return (
    <box style={{ padding: 24, gap: 12 }}>
      <text style={{ fontSize: 20, bold: true }}>{"Pressed " + String(count) + " times"}</text>
      <button key="press" onClick={() => { count++; }}
              style={{ paddingX: 16, paddingY: 8, radius: 8, background: "#4060dc", color: "#ffffff" }}>
        Press
      </button>
    </box>
  );
}

const cfg = new Config();
cfg.title = "Counter";
cfg.width = 320;
cfg.height = 140;
run(cfg, render);
```

```sh
mullion build counter.tsx -o counter   # ~4 s, about a 1 MB executable
./counter
```

## Built for agents

Mullion is meant to be written by AI coding agents as much as by people, and
the main design choices follow from that.

- **TypeScript and a React-like syntax on purpose.** They are among the most
  common ways UI code is written, so agents have seen a great deal of both and
  already know how to write them. An agent writing a Mullion app starts from
  what it knows; it does not have to learn a new language or a new UI model.
  The [dialect](#the-dialect) changes only what a native, reference-counted
  runtime needs to change, and it is small enough to fit in a prompt.
- **Mistakes show up at build time, as compiler errors.** The dialect's rules
  (keys, the single text child, the closed style vocabulary, no spreads or
  fragments) are checked by `tsc`, so breaking one gives an ordinary type error
  with a file, a line and a caret. An agent reads that output and fixes the
  code, and does not have to guess why a window came out wrong.
- **An agent can run, drive and look at the app without a screen.** With SDL's
  offscreen driver, `MULLION_DRIVE` clicks nodes by `key` (`click:@add`), types
  text, and saves frames with `shot:`, so an agent can use the real binary and
  then look at the BMP it wrote. `MULLION_DUMP=1` reports boxes whose content
  overflows, `MULLION_DRIVE_TRACE=1` says where each click landed, and
  `MULLION_FRAME_LOG=1` says where each frame's time went. All of it is plain
  text or a file on disk. See [Testing](#testing).
- **Desktop services have test doubles.** File choosers, notifications, trays,
  media and recording each have a deterministic stand-in that goes through the
  same event path as the real service, so an agent can test them in a sandbox
  with no portal and no sound card.
- **One command builds a single binary.** `mullion build app.tsx -o app` takes
  a few seconds. There is no bundler, dev server or runtime to set up, so an
  agent can edit, rebuild, drive the app and check the frame many times in a
  session.

[AGENTS.md](AGENTS.md) is a short brief to give an agent that is writing a
Mullion app or working on Mullion itself.

## Contents

- [Built for agents](#built-for-agents)
- [What it costs](#what-it-costs)
- [Getting started](#getting-started): requirements, toolchain, build, first app
- [Writing an app](#writing-an-app): state and rendering, the event loop and
  `node:` modules, the dialect, elements, styles, runtime modules
- [How it works](#how-it-works): the pipeline, why it is not React, the native
  boundary
- [Capabilities](#capabilities): networking, files, notifications, tray,
  images, media, recording, popovers, modals, canvas, numbers and dates
- [Testing](#testing): the suite, the scripted driver, environment variables
- [Repository layout](#repository-layout)
- [Example apps](#example-apps)
- [Scope and limits](#scope-and-limits)

## What it costs

The same task application, with the same features, window size and data file,
built twice. Measured by `bench/measure.py` (median of three warm runs), with
**both apps driven through the same 600 painted frames before sampling**.

| | Mullion | Electron | |
|---|---|---|---|
| private memory | **36.3 MiB** | 137.1 MiB | 3.8× |
| proportional set size | **57.7 MiB** | 360.8 MiB | 6.3× |
| processes | **1** | 7 | |
| startup to first frame | **164 ms** | 615 ms | 3.7× |
| idle CPU, window open | **0.10%** | 0.15% | |
| shipped on disk | **0.5 MiB** | 332.7 MiB | 613× |

The frame count matters more than it looks. A GPU process that has drawn two
frames has not yet paid for the driver's command, staging and vertex pools;
those grow with the drawing workload and settle at a high-water mark that is
never handed back. Mullion is event-driven and draws *nothing* until something
happens, so sampling shortly after launch reports 20.5 MiB — a real number, but
one that describes an app nobody has used yet. Steady state is the honest
comparison, and it is the one in the table.

Memory is reported as `Private_Dirty` and PSS, never RSS. On a GPU-accelerated
process roughly 200 MB of RSS is shared, read-only Mesa/NVIDIA pages that every
accelerated process maps — Electron included. Quoting RSS would credit both sides
with the same inflated number and prove nothing.

`MULLION_STATS=1` prints these at exit, with `heap_kb` beside them: what the
program holds from malloc at that moment, across every arena, which `heapKb()`
also returns to the app. It is the number to watch for a leak. The page counts
move on their own -- the allocator keeps freed chunks and touches new pages as
it reuses them, the driver's pools settle over the first minute or two -- so a
client polling a JSON document once a second reads as a steady climb for that
long and then flat, while the heap never moved. `tests/heap.sh` holds the heap
to within 64 KiB across twenty thousand parses and four thousand frames of
them.

Two baselines are measured, because "the cost of a window" and "the cost of
drawing in one" are different numbers. Against a bare SDL window that paints a
single frame and then sits there (19.4 MiB private), the toolkit plus the app
costs 16.9 MiB. Against bare SDL doing a *comparable per-frame workload* with no
toolkit above it — blended rects, clip changes, texture blits (`bench/floor-busy.c`)
— it costs **6.6 MiB**. The second number is the toolkit's own price; the gap
between them is what the GPU driver charges anything that draws at all.

To reproduce: `./scripts/build.sh`, then `python3 bench/measure.py`. The
Electron side runs `bench/electron-tasks/` under `/usr/lib/electron43/electron`
(Arch's `electron43` package); edit `bench/measure.py` to point elsewhere.

## Getting started

### Requirements

- **Linux** with a Wayland or X11 desktop.
- **Node.js** and npm. Node runs the compiler only;
  built apps do not need it.
- **clang** and `pkg-config`.
- **Development packages** for the libraries the native shim links. These are
  the `pkg-config` names `scripts/build-native.sh` asks for:

  | pkg-config name | what uses it |
  |---|---|
  | `sdl3`, `sdl3-ttf` | windows, input, rendering, text |
  | `openssl` (3 or later) | `https://` and `wss://` |
  | `dbus-1` | portal calls: notifications, opening files and links |
  | `libwebp`, `libwebpdemux` | WebP images |
  | `mpv` | audio and video playback |
  | `libavformat`, `libavcodec`, `libavutil`, `libswscale` | waveforms, video frames |

  On Arch Linux:

  ```sh
  sudo pacman -S --needed clang pkgconf nodejs npm sdl3 sdl3_ttf openssl dbus libwebp mpv ffmpeg
  ```

  Other distributions carry the same libraries under their own names. SDL3 is
  recent, so an older release may not have it packaged yet.

- At runtime a built app needs the shared libraries above (no headers, no
  Node). Optional desktop services: an XDG Desktop Portal for file choosers,
  notifications and opening files (zenity is the chooser fallback), and a tray
  host for system trays.

The test suite also uses `ffmpeg`, the `openssl` CLI and `python3`.

### Toolchain

Mullion compiles through [scriptc](https://github.com/vercel-labs/scriptc), a
TypeScript-to-native compiler. `npm install` puts scriptc, a native
executable, at `node_modules/.bin/scriptc`, and the build uses it from there.
`MULLION_SCRIPTC` points the build at another one: an executable, or a
`bootstrap.js` from a scriptc source checkout, which runs under node.

Older scriptc releases dropped an FFI call whose result directly initialises a
binding (`const t = muTicks();`): the build exited 0 and the binary threw
`ReferenceError` at runtime. `tests/toolchain.sh` fails loudly if the scriptc
in use has this defect, so you can check any scriptc build against it. There
are no `| 0` workarounds anywhere in this repository.

scriptc compiles only ES modules, and takes the module kind from the nearest
`package.json`. The compiler marks its generated `.mullion/` folder as a
module, so an app can live inside a CommonJS package.

The compiler carries the type environment its runtime needs. `runtime/app.ts`
uses `process` and `runtime/http.ts` imports `node:fs`, and TypeScript would
look for those types under the *app's* directory — so an app in a sibling
repository is type-checked against the `@types/node` next to the compiler, not
against whatever ambient packages happen to be installed where it lives. A
consumer installs types only for what it uses itself. `tests/external.sh`
builds such an app from a directory with no `node_modules` at all.

### Build

```sh
git clone https://github.com/cristianmoroaica/mullion.git
cd mullion
npm install
./scripts/build.sh        # native shim, compiler, every app and test binary into out/
./out/tasks               # the task app from the benchmark
```

`scripts/build.sh` runs three steps you can also run alone:

```sh
npm run build:native      # native/*.c -> native/libmullion.a
npm run build:compiler    # compiler/src -> compiler/dist
node compiler/dist/cli.js build apps/tasks/main.tsx -o out/tasks
```

Builds and tests take a lock under `out/`, so two of them started at once run
one after the other rather than overwriting each other's binaries.

### Your first app

Put the counter from the top of this page in `counter/main.tsx`, beside your
`mullion` checkout, so that its import `../mullion/runtime/app.js` resolves.
Then, from the directory that holds both:

```sh
node mullion/compiler/dist/cli.js build counter/main.tsx -o counter/counter
./counter/counter
```

A build leaves `.mullion/` (the lowered TypeScript) and `main.ll` (the LLVM IR)
next to the entry file; both can be ignored. `npm link` in the checkout puts a
`mullion` command on your path.

## Writing an app

### State and rendering

An app is a `render()` function that returns an element tree, plus whatever
state it keeps in ordinary variables and objects. `run(cfg, render)` opens the
window and starts the loop. There is no `useState` and no setter: after any
input event, timer, network or media callback, the runtime calls `render()`
again and paints the result. Something that changes state from outside those
paths, such as a `node:` callback, calls `invalidate()`.

`Config` holds the window's `title`, `width` and `height` (logical pixels),
`resizable`, `background`, and two settings for the desktop:

- `minWidth` and `minHeight`: the smallest the user may make the window, in
  logical pixels. 0, the default, leaves that axis unlimited.
- `appId`: the name the desktop knows the app by, the Wayland app_id and the
  X11 WM_CLASS that a `.desktop` file's `StartupWMClass` matches. It is set
  once, before the first window opens, so a launch script no longer needs
  `SDL_APP_ID` (which still wins when it is set). Empty, the default, leaves
  it to SDL.

More windows come from `openWindow(cfg, render)`, each with its own render
function. A `Win` can be hidden and shown, asked to close, and queried for
focus and visibility; see [Tray and window lifecycle](#tray-and-window-lifecycle).

### The event loop and `node:` modules

`run(cfg, render, ready?)` sets the app id if `cfg.appId` names one, opens the
first window, calls `ready` with its `Win`, paints the first frame and
returns. The loop then runs inside scriptc's event loop, so code after `run()`
runs once, after the first frame is on screen and before any input is handled.

Because the loop shares scriptc's event loop, scriptc's Node-compatible
modules work in an app: `node:child_process`, `node:http` servers, `node:fs`
with `fs.watch`, `node:crypto`, `setTimeout` and `setInterval`, promises and
`async` functions. Their callbacks run on the render thread while the windows
are open, between turns of the loop. Mullion repaints after its own callbacks
(input, `runtime/timers`, `http`, `ws`, files, media, recording,
notifications) but not after a `node:` one, so a `node:` callback that
changes what is shown calls `invalidate()`. That ends the loop's sleep at
once and paints the next frame.

```tsx
import { Config, invalidate, run } from "../mullion/runtime/app.js";
import { spawn } from "node:child_process";
import * as fs from "node:fs";

let status = "idle";
let reloads = 0;

function tag(): void {
  status = "tagging";
  const child = spawn("claude", ["-p", "Tag these transactions"]);
  child.on("exit", (code: number | null) => {
    status = code === 0 ? "tagged" : "failed";
    invalidate();                     // a node: callback asks for the repaint
  });
}

fs.watch("budget.json", () => {        // another process rewrote the file
  reloads++;
  invalidate();
});

function render(): number {
  return (
    <box style={{ padding: 16, gap: 8 }}>
      <text>{"Status: " + status + ", reloads: " + String(reloads)}</text>
      <button key="tag" disabled={status === "tagging"} onClick={tag}>Auto-tag</button>
    </box>
  );
}

run(new Config(), render);
console.log("window open");             // runs after the first frame
```

Between turns the loop sleeps. It wakes when the display has input, when a
timer or a request's deadline comes due, when one of Mullion's native workers
(a request, a socket, a player, a recording) has news, or when `invalidate()`
is called. The workers are not polled; with nothing armed the loop wakes
four times a second, finds nothing to do and sleeps again. On X11 the waker
watches the display socket, so events Xlib has already read off it into its
own queue do not wake the loop: they can wait up to that quarter-second
floor.

The process ends with its UI. When the last window has closed and no tray is
left, the loop closes Mullion's sockets, timers, trays and windows, runs the
`process.on("exit")` listeners and exits with status 0, even with a server
still listening or a file still watched. Work that must outlive the windows
belongs in a process of its own.

One gap: `Intl` compiles only for the default locale, `"en-US"` and `"en"`.
Any other locale tag, such as `new Intl.NumberFormat("ro-RO")` or
`toLocaleString("ro-RO")`, is a build error; format with
[`runtime/format.ts`](#numbers-money-and-dates) instead.

An app's own modules may be imported by their `.ts` name
(`import { total } from "./budget.ts"`) as well as by `.js`, so a module that
also runs under `node --test`, whose type stripping resolves only the `.ts`
spelling, needs no second copy.

### The dialect

The amendments to TSX, all enforced by `tsc` at author time:

- `button`, `field`, `scroll`, `popover`, `modal` and `canvas` **must** carry a
  `key`. The arena is rebuilt every frame; without a key the runtime cannot
  tell that the button you pressed is the button you released over, or which
  list kept its scroll offset.
  A `box` with `onClick`, or `text` that is `selectable`, should have one for
  the same reason.
- `text` takes **exactly one** string child. There is no inline markup: a text
  node is one run of characters in one font. Colours and backgrounds can change
  along it with `spans` (links, mentions), and nothing else can.
- The style vocabulary is **closed**. `style={{ ... }}` must be an inline object
  literal so it can be compiled away; unknown properties are a build error.
- Colours are hex literals, folded to constants at compile time.
- No fragments, no spread props, no `className`, no `dangerouslySetInnerHTML`.
  A list is an array of elements: `{items.map((x) => <row key={x.id}>…</row>)}`,
  and a conditional child is `cond ? [<a/>] : []`.
- Event handlers must not capture the element tree. They may capture app state;
  state must not point back at nodes, or the cycle leaks.

The app is plain TypeScript otherwise, compiled by scriptc, so it can use
`node:fs` for files, `process.env`, classes, closures and arrays. It cannot use
anything that needs a JavaScript engine at runtime, such as `eval`.

### Elements

| element | what it is | props besides `key` and `style` |
|---|---|---|
| `box` | a column container (or a row with `style.row`) | `onClick`, `onContextMenu` |
| `row` | a row container | same as `box` |
| `text` | one string in one font | `spans`, `selectable`, `onSpanClick`, `onContextMenu` |
| `button` | a pressable label; its child is one string | `onClick` (required), `disabled` |
| `field` | a text input, one line or several (`maxLines`) | `value`, `onInput` (required), `placeholder`, `onSubmit` |
| `scroll` | a clipping container that scrolls | — |
| `spacer` | takes leftover space | `grow` |
| `image` | a PNG, JPEG, GIF or WebP from disk | `src`, `onError` |
| `video` | a player's picture, or a silent looping clip | `player` or `src` |
| `popover` | a floating menu or picker next to an anchor | `anchor`, `place`, `edge`, `onDismiss` |
| `modal` | a dialog centred over the dimmed window | `onDismiss` (required), `scrim` |
| `canvas` | a box the app draws shapes and text into | `draw` (required), `onPointer`, `onClick` |

The full prop types, with their documentation, are in `runtime/jsx.d.ts`.

### Styles

| group | properties |
|---|---|
| size | `width`, `height`, `minWidth`, `minHeight`, `grow`, `maxLines` (field) |
| spacing | `padding`, `paddingX`, `paddingY`, `paddingTop`, `paddingRight`, `paddingBottom`, `paddingLeft`, `gap` |
| flex | `row`, `align` (`start` `center` `end` `stretch`), `justify` (`start` `center` `end` `between`) |
| paint | `background`, `color`, `borderColor`, `borderWidth`, `radius`, `opacity` |
| text | `fontSize`, `bold`, `wrap`, `overflow` (`clip` `ellipsis`) |
| clipping and scrolling | `clip`, `followEnd`, `keepAnchor` |
| positioning | `position` (`static` `absolute`), `left`, `top`, `right`, `bottom`, `zIndex` |
| images | `fit` (`contain` `cover` `fill`) |

A `disabled` button is drawn at half its colours, label included, and is inert:
a click, a press or Return does nothing, the pointer over it is no hover (no
hand cursor, and `hovering` is false for it), Tab passes over it, and a click on
it does not reach a clickable box around it.

`wrap: false` keeps a text's or a button's string on one line: a select's
"RON" label or a table header in a narrow column never breaks. The line is
measured at its whole width but may shrink to nothing in its row, and what
does not fit is cut at the content edge (`overflow: "clip"`, the default) or
ends in "…" (`overflow: "ellipsis"`), measured in the text's own font. When
not even "…" fits, nothing is drawn. The cut never splits a character: it
keeps surrogate pairs, combining marks, variation selectors, skin tones and
zero width joiner sequences whole, though it does not track every grapheme
cluster (a flag can still be cut between its halves). A line break in a
string that does not wrap shows as a space.

`minWidth` and `minHeight` hold a box open in both directions: its parent
measures it at the minimum as well as placing it there, so what follows the
parent starts after it.

Layout follows CSS flexbox where that is predictable and departs where it is not:
an item with a declared `height` keeps it under pressure instead of being
squashed, and only a clipping box — a `scroll`, or anything with `clip` — gives up
space when a container overflows. In CSS you would reach for `flex-shrink: 0` and
`min-height: 0` to get the same result.

### Runtime modules

Apps import what they use from `runtime/`:

| module | what it provides |
|---|---|
| `app` | `Config`, `run`, windows (`openWindow`, `hideWindow`, `activateWindow`, focus), `invalidate`, scrolling (`scrollToEnd`, `scrollToKey`, `scrollInfo`), `focusControl`, memory figures (`heapKb`, `privateKb`) |
| `timers` | `setTimer`, `setInterval`, `onFrame`, `cancel`, `animate` with easing |
| `graphics` | `Graphics`, the path API a `<canvas>` draws with |
| `format` | numbers, currency and dates in `ro-RO` and `en-US` |
| `fonts` | font faces and fallback chains (`useFaces`, `useFallbacks`), text measurement |
| `http` | asynchronous HTTP/1.1 and HTTPS: `get`, `postJson`, `send` |
| `ws` | WebSocket and secure WebSocket client |
| `files` | file chooser, save dialog, folder chooser, file drops, opening files and web links |
| `notifications` | desktop notifications with actions |
| `tray` | system tray icons and menus |
| `media` | audio and video playback, waveforms, probing |
| `recording` | microphone capture to WAV |

`animate(from, to, ms, easing, onUpdate, onDone)` computes each value from the
clock, so a slow frame shortens the animation rather than stretching it, and
the last value is exactly `to`. It returns one handle for the whole animation:
`cancel(handle)` stops it at any point, even from inside its own `onUpdate`,
and `onDone` is then not called. To send a value somewhere new while it is
still moving, cancel the old animation and start from where it got to:

```tsx
let shown = 0;          // the value on screen
let tween = -1;         // the running animation, or -1

function moveTo(target: number): void {
  cancel(tween);        // stops the old one wherever it has got to
  tween = animate(shown, target, 300, EASE_OUT, (v) => { shown = v; }, () => { tween = -1; });
}
```

## How it works

### The pipeline

`mullion build app.tsx -o app` runs three stages:

1. **Type-check** the app against the dialect. This is where the amendments are
   enforced, so a violation is an ordinary type error with a caret under it.
2. **Lower** TSX to plain TypeScript. Elements become calls on the runtime
   builders; style props become field assignments on a `Style` instance.
3. **Compile** with scriptc to a native binary, linked against
   `native/libmullion.a` through the FFI manifest `runtime/ffi.json`.

scriptc has no JSX support of any kind. The lowering is entirely ours, which is
the point: nothing that would need a reconciler survives to runtime.
`apps/demo/main.ts` is an app written directly in the lowered shape.

### Why it is React-shaped but is not React

scriptc is reference counted. There is no tracing collector, so any cycle in the
object graph is a leak that nothing will ever clean up. React's fiber tree is a
cyclic pointer mesh, and so is a conventional DOM with parent pointers.

So the element tree is a flat arena: children are integer ids and a node never
holds a reference to its parent. The arena is rebuilt from scratch every render
pass, which makes teardown free and the whole structure trivially acyclic.
Identity across renders is carried by `key`, not by object identity — which is
why the dialect requires a key on anything the runtime has to remember something
about between frames.

### The native boundary

`native/mullion.c` is the only native surface besides networking, and its shape
is dictated by scriptc's FFI ABI rather than by preference:

- returns are scalar only, so every object lives in a **generation-tagged handle
  table** — a stale handle is rejected, not silently aliased to whatever now
  occupies that slot;
- string parameters arrive as `(const uint8_t *, size_t)` borrowed for the call;
- callbacks are call-scoped, with one exception: the waker's callback is
  retained, and scriptc runs it later on the event loop when the waker
  thread fires. That wake only ends the loop's sleep; the events themselves
  are still **pulled** by the loop.

When nothing is happening the loop sleeps in scriptc's event loop, and a
native waker thread ends the sleep when the display connection has input or a
worker has news (see [The event loop](#the-event-loop-and-node-modules)). Over a
twenty-second idle window that is 0.10% of one core against Electron's 0.15% —
close enough that it is fairer to call idle cost a wash than a win. It is
measured in `bench/measure.py` rather than asserted, and at a five-second window
the two sides swapped places between runs, so short measurements here are noise.

A native binary that spun at 60 Hz over a static screen would have given away
most of the efficiency this project exists to show.

### Text

Text runs are rasterised once and cached natively, keyed by (font, colour,
string). The painter is immediate-mode with no retained scene graph; the cache is
what makes that cheap, not a diff. It is bounded by **bytes as well as slots** —
512 entries and 4 MiB. A slot count alone does not bound a texture cache, because
an entry holds a texture sized to its text run: the same 512 slots hold far more
in a wide window than a narrow one, and LRU that only evicts to make room never
gives the difference back.

Fallback faces belong to a font chain rather than occupying public handles of
their own. The fixed table therefore holds 32 distinct size/weight chains; each
chain may carry the app's configured fallbacks, and repeated `get()` calls reuse
the whole chain. Closing a chain closes every face exactly once. The handle
limit is no longer multiplied by the number of scripts covered, but memory still
is: every fallback is a separate `TTF_Font` at every size, so apps should opt in
only to the scripts they actually render.

Colour emoji come from a face with no outlines at all: Noto Color Emoji ships
one 128-pixel bitmap strike, and a rasteriser can only draw that strike at 128
pixels. Such a face is never handed to SDL_ttf's own fallback chain, which would
draw it at the strike size whatever was asked. Instead a run is cut wherever the
face changes, and each bitmap slice is drawn at the strike size, shrunk to the
primary font's pixel size by halving down and resampling once (a box filter, so
nothing sparkles), and set with its baseline on the primary's. Modifiers stay
with what they modify: a skin tone, a joiner, a variation selector or a flag
tag letter never begins a slice, and wrapping never cuts inside one. Width and
fit are computed from the same slicing the painter uses, so the advance layout
plans for is the advance drawn, and a run the primary chain covers on its own
takes the single SDL_ttf call it always did. Any face that scales — an outline
symbol font, CJK — is preferred to a bitmap one for a code point both have.

What this covers is what FreeType can rasterise: outline faces and bitmap-strike
(CBDT, sbix) colour faces. Colour fonts built from SVG tables or COLRv1 paint
graphs have no rasteriser here; a font that ships only those draws its glyphs
as tofu, or not at all. A monochrome bitmap-only face takes the same scaled
path and is tinted with the text colour.

## Capabilities

### Networking

`native/http.c` is an asynchronous HTTP/1.1 client. Two constraints shaped it.

Scalar-only returns mean a response body cannot come back through the FFI —
pulling 200 KB one byte at a time would be 200,000 calls. The worker writes the
body to a file and the script side reads it with `readFileSync`, which is one
syscall whatever the size. And requests run on a worker thread that wakes the
loop when it has news, so a slow server stalls only its own request; callbacks fire on the render
thread between dispatch and paint, exactly where timers fire, so state they
mutate is painted in the next frame rather than racing it.

`https://` goes through the same client over TLS. The certificate chain is
verified against the system trust store and the name in it against the host in
the URL — a DNS name against the DNS names, a literal address against the IP
names — with SNI sent for named hosts. There is no option to relax any of this:
a chain the store does not trust, or a certificate for another name, fails the
request with its own code (`ERR_CERT`) rather than a warning, and a peer that is
not speaking TLS at all fails with a different one (`ERR_TLS`). A test that
needs its own CA points `SSL_CERT_FILE` at it, which is OpenSSL's own
convention and replaces the store rather than switching verification off.

Failures are distinct codes rather than one generic error, so a caller can tell a
refused connection from a URL that was never valid, and a `404` — a completed
request the server answered clearly — from a transport failure.

`native/ws.c` is an RFC 6455 WebSocket client on the same plan: a worker thread
per socket, messages staged through a file, and `wss://` riding the same
verified TLS session with the same failure codes. Frames are masked as the spec
requires and the server's `Sec-WebSocket-Accept` is checked; a message larger
than the ceiling is discarded and counted rather than closing the connection,
so one pathological payload cannot take down the subscriptions the rest of an
application is reading. `MULLION_WS_MAX_MSG` moves the ceiling.

Both clients share `native/net.c`, which is where TLS lives. It is OpenSSL 3,
linked from the system the way SDL is: `libssl.so.3` and `libcrypto.so.3`
(1.0 MiB and 5.6 MiB on the measuring machine, from the `openssl` package every
Linux desktop already carries) are runtime dependencies, not shipped bytes. The
code that drives them is 2 KB of text in the binary. Plain `http://` and
`ws://` are unchanged for the loopback case and go nowhere near the TLS stack.

`tests/net.sh` mints a CA for the run and stands up servers with a certificate
it signed, one it signed for the wrong name, and one signed by nobody, so every
verdict the client can reach is reached deterministically without the network.

`apps/t3/` uses both: it is a native front end for t3code, an Electron app,
speaking that app's own Effect RPC over the WebSocket. See
[docs/t3code.md](docs/t3code.md) — including what it costs and why.

### Files

`runtime/files.ts` asks the desktop for paths and hears about files dropped
on a window. `chooseFiles(opts, done)` returns at once; the answer reaches
`done` on the loop as `(paths, error)`. Cancel is an empty list with an empty
error — it is not a failure and is reported as none. A non-empty error means
the desktop could not ask at all: no portal and no fallback chooser, or the
request never left the process. `saveFile(opts, done)` asks where to put a
file, suggesting `opts.name` (in `opts.folder`, or the home directory), and
answers with the one approved path or `""` on cancel; the desktop's chooser
owns the overwrite question, and nothing is written — the app copies its bytes
where it was told. `chooseFolder(opts, done)` picks directories.
`onDrop(handler)` delivers dropped paths together, in the order dropped, with
the window position of the drop.

`openLocalFile(path, done)` hands a file the app already holds to whatever the
desktop uses for it, and `revealLocalFile(path, done)` selects it in the file
manager. Both go through the portal's OpenURI interface over D-Bus, passing
the file as a descriptor rather than a path — which is what lets a sandboxed
desktop grant exactly that file — and answer `(opened, error)`: the user
backing out of an app chooser is `false` with no error, the desktop being
unable is an error. Only absolute paths to files that open are accepted; a
URL or a relative path is refused before anything is asked. Without a portal,
opening falls back to the desktop's own handler (SDL's `xdg-open`, no shell
involved); revealing has no fallback that is not a shell, so it fails. This is
the one place the shim links `libdbus-1` directly; SDL already loads it.
`openWebLink(url, done)` hands a web link to the browser the same way, through
OpenURI's own call for links, and answers the same `(opened, error)`. Only
`http` and `https` links with a host, in printable ASCII and without spaces,
are passed on; a `file:` link, another scheme or a link with control
characters is refused before the desktop is asked.

The chooser is SDL's, which on Linux goes through the XDG Desktop Portal over
D-Bus and falls back to zenity where no portal answers. Under a Wayland
compositor that is the chooser the compositor vouches for, and the app learns
nothing but the paths the user approved. Single and multiple selection, named
extension filters and an initial folder are supported; paths cross the boundary
whole, whatever their length or script. When a request ends the originating
window is raised, so focus lands back where the click came from.

The platform answers on its own thread. Results cross back as SDL events — one
per path, then a done — which the loop already drains, so there is no second
wakeup mechanism and an open chooser costs the app nothing while it waits.
Eight requests may be outstanding at once; a ninth is refused through the error
path rather than queued. `apps/attach` is the attachment-button flow.

Headless tests cannot click a chooser, so `MULLION_DIALOG_TEST=1` keeps it
silent and the drive script answers in its place: `pick:` with
newline-separated paths (none to cancel), `pickfail:` with a reason, and
`drop:` with paths. All three go through the platform callback and the SDL
queue, so what is under test is the path a real answer takes. `tests/files`
covers the native boundary; `tests/files.sh` drives `apps/attach`.

### Notifications

`runtime/notifications.ts` posts, replaces, and removes native desktop
notifications through the
[XDG Desktop Portal Notification interface](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.Notification.html).
Create `NotificationOptions`, then call `postNotification(id, options)`; using
the same bounded application-owned ID replaces the previous notification.
`removeNotification(id)` withdraws it. Both return `""` after the request is
queued to the session bus or a recoverable error string when no notification
transport is available. As the portal specifies, successful transport cannot
tell an application whether desktop policy actually presented the notification.

An optional `options.target` adds a non-exported default action.
`onNotificationAction(listener)` receives its ID, action name, target, and any
XDG activation token on Mullion's render thread. A listener can update its own
navigation state and call `activateWindow()` to request that the compositor
raise the application; window-manager focus policy still has the final say.
Title, body, ID, and target sizes are bounded before crossing D-Bus. Mullion
does not retain production notification bodies: the portal owns presentation,
replacement, and persistence.

Portal notifications that must activate an application after it has exited
also require the installed binary and `.desktop` entry to use a desktop-known
application ID. A bare development binary receives actions while its private
bus connection is alive but cannot promise restart activation.

`MULLION_NOTIFICATION_TEST=1` swaps the portal for a fixed 16-ID backend. The
drive verb `notify:id,target` injects the same activation object the application
loop would pull from `ActionInvoked`; `tests/notifications` covers validation,
replacement, removal, bounded capacity, UTF-8, action delivery, window raising,
and shutdown cleanup.

### Tray and window lifecycle

`runtime/tray.ts` exposes persistent SDL system trays without retaining native
callbacks inside script. `createTray(iconPath, tooltip)` returns a `Tray`, or
`null` when the desktop has no tray host. A tray owns ordered button, checkbox,
and separator entries; labels, enabled state, and checkbox state can change in
place, while `dispose()` invalidates every child handle. Native storage is fixed
at four trays and 64 total entries, and every slot is generation tagged.

Tray selections cross into the existing SDL event queue and invoke application
callbacks on the render thread. A `Win` can be hidden and shown without being
destroyed, `onWindowCloseRequest` may turn a compositor close request into a
hide, and `activateWindow` shows a hidden window before asking the compositor
to raise it. The event loop remains alive with a tray and no windows, and
sleeps while idle. The process exits after the last window and tray are gone.

Applications can distinguish control focus from OS-window visibility. Each
`Win` exposes `windowFocused(win)` and `windowVisible(win)`, `isFocused()`
answers whether any visible app window is focused, and `onWindowFocusChanged`
reports per-window transitions.

`MULLION_TRAY_TEST=1` replaces the platform tray with the same fixed handle
tables and queues clicks through the same event path. The driver verbs
`close` and `tray:key` cover close-to-tray, reopen, tray-only lifetime, and
explicit quit. `tests/tray` also covers ordering, mutations, stale handles,
capacity and cleanup; a real desktop smoke test creates and destroys the SDL
tray backend.

### Images

`<image src>` reads PNG, JPEG, GIF and WebP; content decides, not the
extension. An animated GIF or WebP shows its first frame on the full canvas —
playback is not attempted, and is not planned before there is a frame clock
to drive it. WebP goes through libwebp; everything else through stb_image.

Sizes are bounded from the header before a byte is decoded: a side beyond
16384 pixels, or more than 32 megapixels (128 MiB of RGBA), is refused
without allocating, so a damaged or hostile file cannot make the app allocate
first. Decoded pixels live once on the heap during upload and then only on the
GPU.

A `src` that cannot be shown does not take the app down. The element lays out
at its declared size and paints nothing; `imageStatus(src)` says whether it
decoded, at what size, or why not — unreadable, not an image this build
decodes or a damaged one, too large — and `<image onError={reason => …}>`
hears the same once, after the render that first tried, so a handler that sets
state gets its placeholder painted next frame. `imageTry()` in
`runtime/native.ts` is the same load returning the code instead of throwing,
for probing a file before deciding what to render.

### Media

`runtime/media` plays a local audio or video file: `open(path)` gives a
`Player` with `play()`, `pause()`, `seek(seconds)`, `duration()`,
`currentTime()`, `rate()`, `setRate(rate)`, `state()` (loading, paused,
playing, ended, failed), `onReady`, `onEnded`, `onError` and `dispose()`.
`requestWaveform(bins)` asynchronously asks for 8 through 256 normalized peak
bins; `waveform()`, `waveformState()`, `waveformError()`, `onWaveform` and
`onWaveformError` expose the independent result without making playback fail.
`probe(path)` opens a file only to measure it -- `duration()` and the waveform
-- with no sound device and no picture, for showing a recording's shape before
it is played. `listen(path)` plays a file's sound as `open()` does but never
decodes its picture. A file is opened as itself only: playlists and references
to other files or to the network are not followed.
Playback rate is adjustable from 0.25x through 4x and remains in effect across
pause, seek and replay. A `<video player={p}>`
element draws the picture, laid out like an image -- the frame's own size
unless one is imposed, then `fit: contain | cover | fill`. An audio file plays
with no element at all, and a `<video>` bound to one paints only its
background. `<video src>` with no player plays a clip by itself, silent and
looping, the way a GIF does. `apps/player` is the whole thing in a page of code.

Playback lives in libmpv: demuxing, decoding, the clock and audio output are
its, so the codecs are whatever the platform's ffmpeg carries (H.264, VP8/VP9,
AAC, Vorbis, Opus, MP3 and the rest) and sound reaches whatever the desktop's
audio stack is, with no device selection on this side. Where SDL renders with
OpenGL, as it does on Linux, the GPU decodes when it can and mpv draws each frame
straight into the texture the app draws, in a GL context of its own that shares
textures with the renderer's: nothing crosses to the CPU, so a 4K clip costs a
few percent of a core. Anywhere else, video comes out through mpv's software
render API into an RGB buffer uploaded to a streaming texture, decoded in
software, which costs about two cores at 4K. `MULLION_VIDEO_SW=1` forces that
road, to compare. The offscreen driver the tests run under gets OpenGL too, so
they check the road a window takes. A
player wakes the event loop when it has a frame or news, and is served on the
render thread between events and paint, so what a callback sets is what the
next frame shows; while audio plays the clock itself redraws ten times a second
so a progress bar moves.

Waveform analysis is lazy and owned by the same `Player`. A separate FFmpeg
decoder worker reads audio-only or audio+video files without blocking the
render loop. It retains no PCM: ten-millisecond peaks enter a fixed 4,096-bin
summary, which compacts adjacent pairs as a recording grows and finally reduces
into the caller's requested bins, each in the documented 0..1 range. Closing a
player cancels and joins its worker before the generation-tagged slot can be
reused. This adds fixed native memory per requested waveform rather than memory
proportional to the recording's duration.

The end holds the last frame (`keep-open`) and is reported once; `play()`
from there starts over. A seek is absolute and frame-exact, and `seeking()`
stays true until mpv has restarted from it -- the clock reads the target at
once, the picture follows. A file that cannot be played is a state, not an
abort: the player reports `failed` with mpv's reason ("loading failed",
"unrecognized file format") and the app carries on. The demuxer's read-ahead
is capped at 32 MiB forward and 8 MiB back, so a long file never grows the
process with it, and `dispose()` (or process exit) frees the decoder, its
buffers and the frame texture. Eight players may be open at once; a ninth is
refused as full rather than started.

`MULLION_MEDIA_TEST=1` routes audio to mpv's null output with the clock still
running, which is how `tests/media.sh` plays files it generates with ffmpeg
on the spot -- a clip whose halves are red and blue, quiet/loud shaped audio,
a tone, a text file -- and checks decoded frames, waveform bounds and envelope,
worker disposal, and the high-level callback on a machine with no sound card.

### Recording

`runtime/recording` captures a microphone into a new application-owned WAV
file. `devices()` refreshes the current input-device names; `start(path)`
follows the system default and `start(path, index)` selects that snapshot.
A `Recorder` reports `duration()` and normalized `level()`, delivers
`onLevel`, `onStopped` and `onError` on the render thread, and finishes with
`stop()` and then either transfers the finished path with `keep()` or removes
the take with `discard()`/`cancel()`/`dispose()`.

The native stream is mono 48 kHz signed 16-bit PCM. The format is deliberately
simple and interoperable; an application that needs a compressed transport
codec can encode the finalized file under its own protocol policy. Paths are
created private (`0600`) with no-follow and exclusive-create semantics, so a
recording never follows a link or overwrites an existing file. Four recorders
may be open; capture is drained on the render thread every 50 ms only while one
is active, and each file is capped at 64 MiB. Device loss, permission/open,
write and size failures become recorder error state rather than aborting the
app. A stopped take remains owned by its recorder, so process exit removes both
unfinished and finalized-but-unclaimed files.

`MULLION_RECORD_TEST=1` exposes one deterministic test microphone whose quiet
and loud sections advance in real time without hardware. `tests/record.sh`
checks input enumeration, levels, duration, handle bounds, private WAV headers,
decoder acceptance, overwrite refusal, cancellation and exit cleanup.

### Menus and popovers

A `<popover>` floats above everything else, next to the element whose `key` it
names as `anchor`. It takes no room in the row that declares it and no scroll
view clips it, so a message row can open its actions without reflowing the
timeline:

```tsx
<row key={"msg-" + id} style={{ height: 40, align: "center" }}>
  <text style={{ grow: 1 }}>{body}</text>
  <button key={"more-" + id} onClick={() => { state.menu = "more-" + id; }}>…</button>
  {state.menu === "more-" + id
    ? [<popover key="menu" anchor={state.menu} place="below" edge="end"
                onDismiss={() => { state.menu = ""; }}
                style={{ width: 120, background: "#ffffff", borderWidth: 1 }}>
         <button key="reply" onClick={() => reply(id)}>Reply</button>
         <button key="edit" onClick={() => edit(id)}>Edit</button>
       </popover>]
    : []}
</row>
```

Whether it is open is the app's state, exactly like everything else: render it
while open, and close it in `onDismiss`. The runtime calls that handler once
for a press outside the popover, for Escape, and when the anchor is removed or
scrolls out of sight; the press that closes it goes no further, so nothing
underneath is clicked by accident, and a menu is repositioned rather than
closed by a resize or a scroll that keeps the anchor in view.

`place` is the side to prefer, `below` or `above`; the other side is used when
only it has room, and with room on neither the popover is clamped to the
window. `edge` lines up the popover's `start` or `end` with the anchor's, then
shifts it to stay inside the window. Pointer events go to the topmost open
popover first, and a press inside one never reaches the row it was declared in.

Keyboard: when a popover opens, its first focusable child takes the keyboard.
Tab and Shift-Tab, Down and Up move through its children and wrap at the ends;
Return picks the focused one; Escape closes the popover. When it closes, by
whatever route, focus returns to the anchor.

`tests/popover.sh` drives all of this, including a menu opened near each edge
of the window, and `apps/messages` is a small timeline with a per-message
overflow menu.

### Modals

A `<modal>` is a question that needs an answer before anything else: a confirm
dialog. It floats in the middle of the window at its content size, above
everything including popovers, and the rest of the window is dimmed by its
`scrim`, a `#rrggbbaa` colour (`#00000080` unless given):

```tsx
{state.confirmDelete
  ? [<modal key="confirm-delete" onDismiss={() => { state.confirmDelete = false; }}
            style={{ padding: 16, gap: 12, background: "#ffffff", radius: 8 }}>
       <text>Delete the row?</text>
       <row style={{ gap: 8 }}>
         <button key="no" onClick={() => { state.confirmDelete = false; }}>Cancel</button>
         <button key="yes" onClick={deleteRow}>Delete</button>
       </row>
     </modal>]
  : []}
```

As with a popover, whether it is open is the app's state. While it is open
nothing outside it takes the pointer or the keyboard: a press on the dimmed
window, or Escape, calls `onDismiss` once and reaches nothing else, and the
pointer hovers and scrolls nothing outside it. When it opens, its first
focusable child takes the keyboard and Tab and Shift-Tab cycle through its
controls; when it closes, focus goes back to what had it before it opened. A
popover opened inside a modal works as anywhere else, above the modal; Escape
closes the popover first and the modal with the next press. A modal declared
inside another opens on top of it and takes the input until it closes.
`tests/modal.sh` drives it.

### Canvas

A `<canvas>` is a box the app draws into: wedges, rings, lines, filled shapes
and text, antialiased, for charts. It lays out like a box with no children,
so give it a size. `draw` gets a `Graphics` (from `runtime/graphics.ts`) each
time the canvas is painted, in the canvas's own logical pixels with (0, 0) at
its top left whatever its padding or border, and nothing it draws reaches
past the box. `onPointer(x, y, inside)` hears the pointer moving over it in
the same coordinates, and once with `inside` false when it leaves;
`onClick(x, y)` hears a click and where it landed. Both work inside scroll
views, popovers and modals, and both repaint, so a draw function that reads
the state they set shows a hover at once:

```tsx
import { Graphics } from "../mullion/runtime/graphics.js";

const parts = [{ name: "Rent", value: 60, color: "#4060dc" }, { name: "Food", value: 40, color: "#e0a030" }];
let hovered = -1;

function donut(g: Graphics): void {
  const total = parts.reduce((s, p) => s + p.value, 0);
  let a = -Math.PI / 2;
  for (let i = 0; i < parts.length; i++) {
    const sweep = (parts[i]!.value / total) * 2 * Math.PI;
    g.beginPath();
    g.arc(110, 110, i === hovered ? 100 : 94, a, a + sweep);
    g.arc(110, 110, 60, a + sweep, a, true);      // back along the inner edge
    g.closePath();
    g.fill(parts[i]!.color);
    a += sweep;
  }
  const label = hovered >= 0 ? parts[hovered]!.name : "Spending";
  g.fillText(label, 110, 110, { size: 15, bold: true, color: "#202020", align: "center", baseline: "middle" });
}

// wedgeAt(x, y) is the app's own: the index of the wedge under the point, or -1.
function render(): number {
  return (
    <canvas key="spend" style={{ width: 220, height: 220 }} draw={donut}
            onPointer={(x, y, inside) => { hovered = inside ? wedgeAt(x, y) : -1; }} />
  );
}
```

`Graphics` follows the HTML canvas where it overlaps: `beginPath`, `moveTo`,
`lineTo`, `arc(cx, cy, r, start, end, counterclockwise?)` (radians, clockwise
on screen by default, joined to the last point by a line), `closePath`,
`fill(color)`, `stroke(color, width, cap?)` with `"butt"` or `"round"` caps,
and `fillText(text, x, y, { size, bold?, color, align?, baseline? })` in
Mullion's fonts. Colours are `"#rgb"`, `"#rrggbb"` or `"#rrggbbaa"`, and a
translucent shape shows no darker seams. A point that is not a finite number
leaves out the triangles it touches instead of reaching the renderer.

Limits: there are no gradients, images, transforms, shadows or compositing
modes. A canvas with `onClick` shows the hand cursor over its whole box, not
only over what was drawn, and it is a click target but not a Tab stop.
`tests/canvas.sh` drives it.

### Numbers, money and dates

`runtime/format.ts` formats numbers, currency amounts and dates in Romanian
(`ro-RO`) and US English (`en-US`), byte for byte as Node's `Intl` does for
the same call, because scriptc's `Intl` compiles only for English:

```tsx
import { formatCurrency, formatDate, formatNumber } from "../mullion/runtime/format.js";

const when = new Date(2026, 10, 29, 14, 5, 0);
formatNumber(1234567.891, { locale: "ro-RO" });                          // "1.234.567,891"
formatNumber(1234.5, { locale: "ro-RO", maximumFractionDigits: 0 });    // "1.235"
formatCurrency(1234.5, "RON", { locale: "ro-RO" });                     // "1.234,50 RON"
formatCurrency(1234.5, "USD", { locale: "en-US" });                     // "$1,234.50"
formatDate(when, { locale: "ro-RO", style: "date" });                   // "29.11.2026"
formatDate(when, { locale: "ro-RO", style: "datetime" });               // "29.11.2026, 14:05:00"
formatDate(when, { locale: "ro-RO", style: "monthYear" });              // "noiembrie 2026"
formatDate(when, { locale: "en-US", style: "datetime" });               // "11/29/2026, 2:05:00 PM"
```

- `formatNumber(value, opts)` is `Intl.NumberFormat(locale, opts)`, with
  `minimumFractionDigits` and `maximumFractionDigits` (0 to 3 by default).
  It rounds half away from zero on the shortest digits that give back the
  double, as Node does, so `1.005` with two digits is `1.01`.
- `formatCurrency(value, code, opts)` is the same with `style: "currency"`.
  Romanian shows every currency as its code after the amount. US English
  shows `$`, `€`, `¥` and `₩` before it and any other currency as its code,
  as in `RON 1,234.50`. The space beside a code is a no-break space (U+00A0)
  in both, as Node prints it. JPY and KRW get no fraction digits and every
  other currency two.
- `formatDate(date, { locale, style })` reads the date in local time: `"date"`
  is `toLocaleDateString(locale)`, `"datetime"` is `toLocaleString(locale)` and
  `"monthYear"` is `{ month: "long", year: "numeric" }`.

`tests/format.sh` replays 244 cases generated from Node (`tests/format/gen.mjs`):
finite numbers, RON, EUR and USD, and four dates. Outside them the output can
differ from Node's. A currency Node shows by symbol in US English but that has
no entry here, such as GBP, comes out as its code (`GBP 1.00` where Node
prints `£1.00`), and `NaN`, infinities and invalid dates are not checked.
Another locale is another table in `runtime/format.ts`.

## Testing

```sh
./scripts/build.sh
./tests/run.sh            # toolchain/external guards, unit, capability, network and UI tests
```

The end-to-end tests drive the real binary through the real dispatch path with a
scripted input driver, against SDL's offscreen video driver so the window is
exactly the size the app asked for and no display is needed:

```sh
SDL_VIDEODRIVER=offscreen \
MULLION_DRIVE="click:285,84|type:Delta|click:@add|shot:/tmp/a.bmp" ./out/tasks
```

Drive verbs, separated by `|`:

| verb | does |
|---|---|
| `click:x,y` / `click:@key` | press and release at a point, or at the centre of the node with that key |
| `down:…` / `up:…` | press, or release, the primary button there (point or `@key`), so the frames between show a held press |
| `move:x,y` / `move:@key` | move the pointer there, as hovering does (a canvas hears it in `onPointer`) |
| `wait:ms` | let that long pass; timers, requests and `node:` callbacks run meanwhile |
| `winsize:w,h` | resize the window as a compositor would; SDL keeps it within the minimum size |
| `winfo` | print the window's size, the size it was laid out at, its minimum size and the app id |
| `type:text` / `burst:text` | type text as one event, or one event per character before the next frame |
| `shot:path.bmp` | write the window's frame to a BMP |
| `focus` / `blur` (optionally `:N`) | give or take OS focus from window N (1-based) |
| `close` | send the window a close request |
| `tray:key` | pick a tray entry (with `MULLION_TRAY_TEST=1`) |
| `pick:` / `pickfail:` / `drop:` | answer a file chooser or drop files (with `MULLION_DIALOG_TEST=1`) |
| `notify:id,target` | activate a notification (with `MULLION_NOTIFICATION_TEST=1`) |

`tests/caps` decodes `tests/caps/fixture.png`; set `MULLION_TEST_PNG` to try
another PNG.

### Environment variables

For apps and debugging:

| variable | effect |
|---|---|
| `MULLION_STATS=1` | print frame count, memory (private, PSS, heap) and text cache figures at exit |
| `MULLION_FRAME_LOG=1` | print where each frame's time went (render, layout, paint) and each busy turn of the loop |
| `MULLION_DUMP=1` | report boxes whose content overflows them |
| `MULLION_EXIT_AFTER=N` | exit after N painted frames |
| `MULLION_CAPTURE=path.bmp` | with `MULLION_EXIT_AFTER`, save the last frame |
| `MULLION_DRIVE=…` | scripted input, as above; `MULLION_DRIVE_TRACE=1` logs where each click landed |
| `MULLION_IMAGE_BUDGET_MB` | decoded image cache budget (default 64) |
| `MULLION_WS_MAX_MSG` | largest WebSocket message accepted |
| `MULLION_VIDEO_SW=1` | decode and upload video in software instead of through GL |
| `MULLION_SCRIPTC` | path to the scriptc CLI the compiler runs (default `node_modules/.bin/scriptc`) |

Test doubles: `MULLION_DIALOG_TEST`, `MULLION_NOTIFICATION_TEST`,
`MULLION_TRAY_TEST`, `MULLION_MEDIA_TEST` and `MULLION_RECORD_TEST` replace the
desktop service with a deterministic one that goes through the same event path,
as described in each section above.

## Repository layout

```
compiler/src/     cli.ts (type-check, lower, invoke scriptc), lower.ts (TSX -> TS)
runtime/          the runtime every app links: layout, events, paint, elements,
                  windows and loop (app.ts), and one module per capability;
                  jsx.d.ts is the dialect; ffi.json is the native manifest
native/           the C shim: mullion.c (SDL, text, images, media, portals),
                  net.c (TLS), http.c, ws.c; vendor/stb_image.h
apps/             example and real applications (below)
tests/            one directory per test app, one .sh per end-to-end test, run.sh
bench/            measure.py, the Electron twin of the task app, bare-SDL floors
scripts/          build.sh, build-native.sh, run-scriptc.sh
docs/             t3code.md
```

## Example apps

| app | what it shows |
|---|---|
| `apps/tasks` | the benchmark app: state, persistence to `~/.local/share/mullion`, keyboard and mouse, scrolling, a filter |
| `apps/showcase` | images, absolute positioning, opacity, timers and animation, text selection and clipboard, a second window |
| `apps/messages` | a chat timeline with a per-message overflow menu (`<popover>`) |
| `apps/attach` | an attachment composer: file chooser and drag-and-drop |
| `apps/player` | an audio and video player with seeking and speed |
| `apps/glass` | a translucent window the compositor blurs behind |
| `apps/t3` | a native front end for [t3code](docs/t3code.md) over its WebSocket RPC |
| `apps/demo` | an app written directly in the lowered TypeScript shape |

Run any of them from `out/` after `./scripts/build.sh`; `out/player` takes the
file to play in `MULLION_MEDIA_FILE`.

## Scope and limits

Present: flex layout (one axis per container, grow, shrink, gap, padding,
alignment), absolute positioning with z-order and opacity, clipping, scroll
containers with wheel and carried offsets, hit testing, hover, press, focus and
tab order, text input with selection and clipboard, multi-line fields, caret
movement, wrapped and measured text with optional font fallback, coloured text
spans, one-line text clipped or ended with an ellipsis, colour emoji scaled to
the line, PNG, JPEG, GIF and WebP images with fill/contain/cover, several
top-level windows from one process, a minimum window size and app id, disabled
buttons, translucent windows, OS-window focus state and callbacks, timers and
clock-driven animation, HTTP(S) and WebSockets, HiDPI, rounded rectangles and
borders, disk persistence, framebuffer capture, the desktop file chooser and
file drops, opening files and links, audio and video playback with bounded
asynchronous waveform peaks, anchored popovers for menus and pickers, modal
dialogs, a canvas for charts and other drawn shapes, numbers, currency and
dates in Romanian and US English, scriptc's `node:` child processes, servers,
file watches and crypto alongside the windows, native desktop notifications
with activation callbacks and window-raise requests, persistent system trays,
close interception, hide/show lifecycle, and native microphone recording with
input enumeration and selection.

Not yet: IME preedit, right-to-left text, accessibility, animated images,
italic text, gradients, a hover title (tooltip) on a box, a disabled state for
text fields, a title on the file chooser, packaging beyond the bare binary,
macOS and Windows.

## License

Mullion is open source under the **[Mozilla Public License 2.0](LICENSE)**
(MPL-2.0). Copyright (c) 2026 Cristian Moroaica; the copyright stays with the
author, and the license sets what everyone else may do with the code. The code
was co-written with Claude, and new commits name Claude in a
`Co-Authored-By` trailer.

In plain terms (the [LICENSE](LICENSE) text is what binds):

- **Build anything with it, including closed-source and commercial apps.** Your
  own files (your `.tsx`, your state, your assets) are yours and can be under
  any license. Compiling the Mullion runtime into your binary does not change
  that: the MPL applies file by file, not to the whole program.
- **Changes to Mullion's own files stay open.** If you modify a file that came
  from this repository and distribute the result, you must make the source of
  those modified files available under the MPL-2.0.
- **Tell your users where Mullion's source is.** A binary you distribute
  contains MPL-covered code, so say so (an "About" box, a notice file or your
  docs) and point to this repository or to your modified copy of it.
- **Keep the notices.** Do not remove the license headers or copyright notices
  from Mullion's files.
- The license includes a patent grant from contributors, and comes with no
  warranty.

Every source file carries an `SPDX-License-Identifier: MPL-2.0` header.
`native/vendor/stb_image.h` is by Sean Barrett and is public domain (see
[native/vendor/README.md](native/vendor/README.md)).

### Contributing

Contributions are accepted under the same license (MPL-2.0, section 3.1).
By opening a pull request you agree that your contribution is licensed under
the MPL-2.0.
