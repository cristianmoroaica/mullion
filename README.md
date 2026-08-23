# Mullion

Compile a React-shaped TypeScript UI to a single native executable. No Node, no
V8, no Chromium, no JavaScript engine in the binary.

```
  app.tsx  ──►  mullion  ──►  app.ts  ──►  scriptc  ──►  ./app
             (JSX lowering)            (native codegen)
```

A mullion is the vertical member that divides a window into panes. This is a
toolkit whose whole job is dividing native windows, so the name is the job.

## What it costs

The same task application — same features, same window size, same data file —
built twice. Measured by `bench/measure.py`, median of three warm runs.

| | Mullion | Electron | |
|---|---|---|---|
| private memory | **20.5 MiB** | 106.9 MiB | 5.2× |
| proportional set size | **52.8 MiB** | 349.9 MiB | 6.6× |
| processes | **1** | 7 | |
| startup to first frame | **114 ms** | 615 ms | 5.4× |
| idle CPU, window open | **0.00%** | 0.30% | |
| shipped on disk | **0.5 MiB** | 332.7 MiB | 613× |

Memory is reported as `Private_Dirty` and PSS, never RSS. On a GPU-accelerated
process roughly 200 MB of RSS is shared, read-only Mesa/NVIDIA pages that every
accelerated process maps — Electron included. Quoting RSS would credit both sides
with the same inflated number and prove nothing.

Against a bare SDL window that does nothing (19.4 MiB private), the entire
toolkit plus the task app costs **1.1 MiB**.

## The pipeline

`mullion build app.tsx -o app` runs three stages:

1. **Type-check** the app against the dialect. This is where the amendments are
   enforced, so a violation is an ordinary type error with a caret under it.
2. **Lower** TSX to plain TypeScript. Elements become calls on the runtime
   builders; style props become field assignments on a `Style` instance.
3. **Compile** with scriptc to a native binary.

scriptc has no JSX support of any kind. The lowering is entirely ours, which is
the point: nothing that would need a reconciler survives to runtime.

## Why it is React-shaped but is not React

scriptc is reference counted. There is no tracing collector, so any cycle in the
object graph is a leak that nothing will ever clean up. React's fiber tree is a
cyclic pointer mesh, and so is a conventional DOM with parent pointers.

So the element tree is a flat arena: children are integer ids and a node never
holds a reference to its parent. The arena is rebuilt from scratch every render
pass, which makes teardown free and the whole structure trivially acyclic.
Identity across renders is carried by `key`, not by object identity — which is
why the dialect requires a key on anything the runtime has to remember something
about between frames.

## The dialect

Seven elements: `box`, `row`, `text`, `button`, `field`, `scroll`, `spacer`.

```tsx
<row style={{ gap: 12, align: "center" }}>
  <text style={{ grow: 1, bold: true }}>{task.title}</text>
  <button key="done" onClick={() => finish(task)}
          style={{ paddingX: 16, radius: 8, background: "#4060dc", color: "#ffffff" }}>
    Done
  </button>
</row>
```

The amendments, all enforced by `tsc` at author time:

- `button`, `field` and `scroll` **must** carry a `key`. The arena is rebuilt
  every frame; without a key the runtime cannot tell that the button you pressed
  is the button you released over, or which list kept its scroll offset.
- `text` takes **exactly one** string child. There is no inline markup: a text
  node is one run of characters in one style, which is what the painter and the
  measurer can actually handle.
- The style vocabulary is **closed**. `style={{ ... }}` must be an inline object
  literal so it can be compiled away; unknown properties are a build error.
- Colours are hex literals, folded to constants at compile time.
- No fragments, no spread props, no `className`, no `dangerouslySetInnerHTML`.
- Event handlers must not capture the element tree. They may capture app state;
  state must not point back at nodes, or the cycle leaks.

## The native boundary

`native/mullion.c` is the only native surface, and its shape is dictated by
scriptc's FFI ABI rather than by preference:

- returns are scalar only, so every object lives in a **generation-tagged handle
  table** — a stale handle is rejected, not silently aliased to whatever now
  occupies that slot;
- string parameters arrive as `(const uint8_t *, size_t)` borrowed for the call;
- callbacks are call-scoped, so events are **pulled** by the loop, never pushed.

The loop blocks in `SDL_WaitEventTimeout` when nothing is happening. Over a
twenty-second idle window that is 0.00% of one core — below what jiffy accounting
can resolve — against Electron's steady 0.30%. Small in absolute terms, but it is
measured in `bench/measure.py` rather than asserted, and at a five-second window
the two sides swapped places between runs, so the short measurement was noise.

A native binary that spun at 60 Hz over a static screen would have given away
most of the efficiency this project exists to show.

Text runs are rasterised once and cached natively, keyed by (font, colour,
string). The painter is immediate-mode with no retained scene graph; the cache is
what makes that cheap, not a diff.

## Toolchain requirement

Mullion needs a scriptc with the fix from `fix/ffi-bound-ambient-trap`. Stock
0.0.35 classifies manifest-bound ambients as ambient-undefined, so a call whose
result directly initialises a binding — `const t = muTicks();` — is dropped. The
build exits 0 and the binary throws `ReferenceError` at runtime.

`tests/toolchain.sh` fails loudly if the toolchain in use has this defect. There
are no `| 0` workarounds anywhere in this repository.

Point `MULLION_SCRIPTC` at the patched CLI; it defaults to
`../scriptc-fork/packages/cli/dist/bootstrap.js`.

## Build and test

```sh
npm install
./scripts/build.sh        # shim, compiler, apps, tests
./tests/run.sh            # toolchain guard, 34 unit assertions, 13 e2e tests
python3 bench/measure.py   # the table above
./out/tasks
```

The end-to-end tests drive the real binary through the real dispatch path with a
scripted input driver, against SDL's offscreen video driver so the window is
exactly the size the app asked for:

```sh
MULLION_DRIVE="click:285,84|type:Delta|click:595,84|shot:/tmp/a.bmp" ./out/tasks
```

## Alpha scope

Layout follows CSS flexbox where that is predictable and departs where it is not:
an item with a declared `height` keeps it under pressure instead of being
squashed, and only a clipping box — a `scroll`, or anything with `clip` — gives up
space when a container overflows. In CSS you would reach for `flex-shrink: 0` and
`min-height: 0` to get the same result.

Present: flex layout (one axis per container, grow, shrink, gap, padding, alignment),
clipping, scroll containers with wheel and carried offsets, hit testing, hover,
press, focus and tab order, text input with backspace, wrapped and measured text
with optional font fallback, HiDPI, rounded rectangles and borders, disk
persistence, framebuffer capture.

Not yet: multiple windows from one app, images, absolute positioning, animation
and timers, text selection and the clipboard, IME preedit, right-to-left text,
accessibility, menus and dialogs, packaging beyond the bare binary. Linux and
Wayland only.
