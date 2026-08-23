// Probes the one compiler behaviour mullion depends on: an FFI call whose result
// directly initialises a binding must lower to the native call.
//
// scriptc 0.0.35 classifies manifest-bound ambients as ambient-undefined, so the
// trap-declaration lowering claims the declaration before the FFI lowering ever
// runs. The build still exits 0 and the binary throws ReferenceError at runtime,
// which is the worst possible failure mode: silent at compile time, fatal later.
// Anyone writing `const t = muTicks();` in an app would hit it.

declare function muInit(): number;
declare function muTicks(): number;
declare function muQuit(): number;

const started = muInit();
if (started !== 0) {
  console.log("probe: init failed");
  process.exit(1);
}

// The pattern under test: initializer position, no surrounding expression.
const ticks = muTicks();
muQuit();

console.log(ticks >= 0 ? "probe: ok" : "probe: negative ticks");
