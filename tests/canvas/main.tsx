// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Canvases, driven: a pie of two wedges with a label at the top left of a
// white 320x240 window, a ring with round caps in a scroll view beside it,
// and a filled canvas inside a scrolled modal and inside a popover. Every
// canvas prints its pointer and click reports in its own coordinates.
// MULLION_CANVAS_SPIN turns the pie every frame and prints the heap, for a
// leak check.

import { Config, heapKb, invalidate, run } from "../../runtime/app.js";
import { rgb } from "../../runtime/dom.js";
import { Graphics } from "../../runtime/graphics.js";
import { onFrame } from "../../runtime/timers.js";

class State {
  modal: boolean = false;
  pop: boolean = false;
  // The split leans 0.1 rad off vertical, so the boundary between the halves
  // crosses pixels part way and its blend shows (a split on a pixel edge is
  // rightly pure on both sides).
  turn: number = 0.1;
  frames: number = 0;
}

const state = new State();

function pie(g: Graphics): void {
  const a = -Math.PI / 2 + state.turn;
  g.beginPath();
  g.moveTo(100, 100);
  g.arc(100, 100, 80, a, a + Math.PI);
  g.closePath();
  g.fill("#ff0000");
  g.beginPath();
  g.moveTo(100, 100);
  g.arc(100, 100, 80, a + Math.PI, a + 2 * Math.PI);
  g.closePath();
  g.fill("#0000ff");
  g.fillText("50%", 100, 100, { size: 16, bold: true, color: "#00ff00", align: "center", baseline: "middle" });
}

function ring(g: Graphics): void {
  g.beginPath();
  g.arc(50, 50, 30, -Math.PI / 2, Math.PI);
  g.stroke("#00a000", 12, "round");
}

function filled(color: string, w: number, h: number): (g: Graphics) => void {
  return (g: Graphics): void => {
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(w, 0);
    g.lineTo(w, h);
    g.lineTo(0, h);
    g.closePath();
    g.fill(color);
  };
}

function reporter(name: string): (x: number, y: number, inside: boolean) => void {
  return (x: number, y: number, inside: boolean): void => {
    console.log(name + " pointer " + String(x) + " " + String(y) + " " + (inside ? "true" : "false"));
  };
}

function clicker(name: string): (x: number, y: number) => void {
  return (x: number, y: number): void => {
    console.log(name + " click " + String(x) + " " + String(y));
  };
}

function Dialog(): number {
  return (
    <modal key="dialog" onDismiss={() => { console.log("dismiss"); state.modal = false; }}
           style={{ padding: 8, background: "#202020" }}>
      <scroll key="mlist" style={{ width: 80, height: 60 }}>
        <box style={{ height: 40 }} />
        <canvas key="mcanvas" style={{ width: 50, height: 50 }} draw={filled("#ff00ff", 50, 50)}
                onPointer={reporter("modal")} onClick={clicker("modal")} />
      </scroll>
    </modal>
  );
}

function Menu(): number {
  return (
    <popover key="menu" anchor="open-pop" onDismiss={() => { console.log("menu-dismiss"); state.pop = false; }}
             style={{ padding: 4, background: "#202020" }}>
      <canvas key="pcanvas" style={{ width: 40, height: 30 }} draw={filled("#00ffff", 40, 30)}
              onPointer={reporter("menu")} onClick={clicker("menu")} />
    </popover>
  );
}

function render(): number {
  return (
    <row style={{ background: "#ffffff" }}>
      <box style={{ width: 200 }}>
        <canvas key="pie" style={{ width: 200, height: 200 }} draw={pie}
                onPointer={reporter("pie")} onClick={clicker("pie")} />
        <row style={{ height: 40 }}>
          <button key="open-modal" onClick={() => { state.modal = true; }}
                  style={{ width: 100, color: "#000000" }}>Modal</button>
          <button key="open-pop" onClick={() => { state.pop = true; }}
                  style={{ width: 100, color: "#000000" }}>Menu</button>
          {state.pop ? [Menu()] : []}
        </row>
      </box>
      <scroll key="list" style={{ width: 120, height: 100 }}>
        <box style={{ height: 150 }} />
        <canvas key="ring" style={{ width: 100, height: 100 }} draw={ring}
                onPointer={reporter("ring")} onClick={clicker("ring")} />
        <box style={{ height: 50 }} />
      </scroll>
      {state.modal ? [Dialog()] : []}
    </row>
  );
}

function spin(now: number): void {
  onFrame(spin);
  state.turn += 0.05;
  state.frames++;
  // Sampled well after the runtime's own warm-up, which keeps growing the
  // heap in steps until about frame 3000 whatever is drawn.
  if (state.frames === 4000 || state.frames === 8000) {
    console.log("spin " + String(state.frames) + " heap_kb " + String(heapKb()));
  }
  invalidate();
}
if (process.env["MULLION_CANVAS_SPIN"] !== undefined) onFrame(spin);

const cfg = new Config();
cfg.title = "canvas";
cfg.width = 320;
cfg.height = 240;
cfg.background = rgb(255, 255, 255);
run(cfg, render);
