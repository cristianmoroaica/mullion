// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// A real application, written in the dialect: state, persistence, keyboard and
// mouse input, scrolling, and a filter. This is the shape an Electron app would
// have — it just compiles to a native binary instead of shipping a browser.

import { Config, privateKb, run, stats } from "../../runtime/app.js";
import { useFallbacks } from "../../runtime/fonts.js";
// Task is declared once, in the store. scriptc types classes nominally across
// module boundaries, so two structurally identical declarations are two types.
import { Task, load, save } from "./store.js";

class State {
  tasks: Task[] = [];
  draft: string = "";
  showDone: boolean = true;
  nextId: number = 1;
}

const state = new State();

function boot(): void {
  const restored = load();
  for (let i = 0; i < restored.length; i++) {
    state.tasks.push(restored[i]!);
    if (restored[i]!.id >= state.nextId) state.nextId = restored[i]!.id + 1;
  }
}

function persist(): void { save(state.tasks); }

function addTask(): void {
  const title = state.draft.trim();
  if (title.length === 0) return;
  state.tasks.push(new Task(state.nextId, title, false));
  state.nextId++;
  state.draft = "";
  persist();
}

function toggle(id: number): void {
  for (let i = 0; i < state.tasks.length; i++) {
    if (state.tasks[i]!.id === id) state.tasks[i]!.done = !state.tasks[i]!.done;
  }
  persist();
}

function remove(id: number): void {
  const kept: Task[] = [];
  for (let i = 0; i < state.tasks.length; i++) {
    if (state.tasks[i]!.id !== id) kept.push(state.tasks[i]!);
  }
  state.tasks = kept;
  persist();
}

function visible(): Task[] {
  const out: Task[] = [];
  for (let i = 0; i < state.tasks.length; i++) {
    const t = state.tasks[i]!;
    if (!state.showDone && t.done) continue;
    out.push(t);
  }
  return out;
}

function Row(props: { task: Task }): number {
  const t = props.task;
  return (
    <row key={"row-" + String(t.id)}
         style={{ gap: 12, align: "center", paddingY: 8, paddingX: 10, radius: 8 }}>
      <button key={"chk-" + String(t.id)} onClick={() => toggle(t.id)}
              style={{ width: 30, height: 30, radius: 8, align: "center",
                       background: t.done ? "#4060dc" : "#ffffff",
                       borderWidth: 1, borderColor: "#d3d6df",
                       color: "#ffffff", bold: true }}>
        {t.done ? "✓" : " "}
      </button>
      <text style={{ grow: 1, fontSize: 15, color: t.done ? "#9aa0ae" : "#181a20" }}>
        {t.title}
      </text>
      <button key={"del-" + String(t.id)} onClick={() => remove(t.id)}
              style={{ paddingX: 10, paddingY: 6, radius: 6, align: "center",
                       background: "#f2f3f6", color: "#6e7482", fontSize: 13 }}>
        Delete
      </button>
    </row>
  );
}

function Header(): number {
  const done = state.tasks.filter((t: Task) => t.done).length;
  return (
    <row style={{ align: "center", gap: 12 }}>
      <text style={{ grow: 1, fontSize: 24, bold: true, color: "#181a20" }}>Tasks</text>
      <text style={{ fontSize: 13, color: "#6e7482" }}>
        {String(done) + " / " + String(state.tasks.length) + " done · " +
         String(privateKb()) + " KiB private · " + String(stats.lastFrameMs) + " ms"}
      </text>
    </row>
  );
}

function render(): number {
  const rows = visible();
  return (
    <box style={{ padding: 22, gap: 16, background: "#f6f6f8" }}>
      <Header />

      <row style={{ gap: 10, align: "center" }}>
        <field key="draft" value={state.draft} placeholder="What needs doing?"
               onInput={(v: string) => { state.draft = v; }}
               style={{ grow: 1, height: 40, radius: 9, paddingX: 12,
                        background: "#ffffff", borderWidth: 1, borderColor: "#dcdfe7",
                        color: "#181a20" }} />
        <button key="add" onClick={addTask}
                style={{ paddingX: 20, paddingY: 11, radius: 9, align: "center",
                         background: "#4060dc", color: "#ffffff", bold: true }}>
          Add
        </button>
        <button key="toggle-done" onClick={() => { state.showDone = !state.showDone; }}
                style={{ paddingX: 16, paddingY: 11, radius: 9, align: "center",
                         background: "#ffffff", borderWidth: 1, borderColor: "#dcdfe7",
                         color: "#3a3f4c" }}>
          {state.showDone ? "Hide done" : "Show done"}
        </button>
      </row>

      <scroll key="list"
              style={{ grow: 1, background: "#ffffff", radius: 12, padding: 8,
                       borderWidth: 1, borderColor: "#e2e4ea" }}>
        {rows.map((t: Task) => <Row task={t} />)}
      </scroll>
    </box>
  );
}

boot();
// Symbols only: 672 KB on disk, and it is the difference between a check mark
// and a tofu box. The CJK collection stays out — this app has no CJK text.
useFallbacks(["/usr/share/fonts/noto/NotoSansSymbols2-Regular.ttf"]);

const cfg = new Config();
cfg.title = "Tasks — Mullion";
cfg.width = 760;
cfg.height = 560;
run(cfg, render);
