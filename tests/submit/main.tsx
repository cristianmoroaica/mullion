// Return on a focused field calls its onSubmit; a field without one ignores
// Return; clicking into a field with onSubmit never submits.

import { Config, openWindow, runLoop } from "../../runtime/app.js";
import { setScale } from "../../runtime/fonts.js";
import { init, windowScale } from "../../runtime/native.js";

let draft = "";
let other = "";

function render(): number {
  return (
    <box style={{ padding: 10, gap: 10, background: "#ffffff" }}>
      <field key="draft" value={draft} placeholder="message"
             onInput={(v: string) => { draft = v; }}
             onSubmit={() => { console.log("submit " + draft); draft = ""; }}
             style={{ width: 200, height: 32, background: "#ffffff", color: "#000000" }} />
      <field key="plain" value={other} placeholder="no submit"
             onInput={(v: string) => { other = v; console.log("plain " + v); }}
             style={{ width: 200, height: 32, background: "#ffffff", color: "#000000" }} />
    </box>
  );
}

init();
const cfg = new Config();
cfg.title = "submit";
cfg.width = 220;
cfg.height = 94;
const w = openWindow(cfg, render);
setScale(windowScale(w.handle));
runLoop();
