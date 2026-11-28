// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// A t3code client, native.
//
// The server is the one t3code ships, unmodified and unaware of us. This
// replaces the renderer -- the 57 MB React bundle Electron loads -- and nothing
// else. See docs/t3code.md.

import { Config, invalidate, run } from "../../runtime/app.js";
import { rgb } from "../../runtime/dom.js";
import { setTimer } from "../../runtime/timers.js";
import { fit, width as textWidth } from "../../runtime/fonts.js";
import { pair, savedToken, startTurn } from "./client.js";
import { ago, nowMinutes } from "./time.js";
import {
  Activity, Message, Shell, ShellItem, ShellProject, ShellThread, ThreadDetail,
  ThreadItem, droppedReplies, forget, open as openRpc, subscribe,
} from "./rpc.js";
import { WS_OPEN, wsErrorText } from "../../runtime/ws.js";

const BASE = process.env["T3_URL"] ?? "http://127.0.0.1:47311";

const BG = "#14161c";
const PANEL = "#1b1e26";
const LINE = "#272b36";
const TEXT = "#e6e8ee";
const DIM = "#8d94a6";
const ACCENT = "#5b7cfa";

let token = savedToken();
let shell: Shell | null = null;
let detail: ThreadDetail | null = null;
let detailSub = "";
let detailDropsAtOpen = 0;
let liveEvents = 0;
let status = "";
let pairingInput = "";
let selectedThread = "";
let draft = "";
let sending = false;
let search = "";
/** Projects the user has folded away, and projects whose list has been expanded
 *  past the first handful. Both are held by id rather than by index: the shell
 *  re-sends its whole snapshot on every change, so an index would follow
 *  whatever moved into that slot. */
const collapsed: string[] = [];
const showAll: string[] = [];
/** Runs of tool calls the user has opened, keyed by the id of the newest call
 *  in the run. */
const openRuns: string[] = [];

const FOLDED = 6;

function has(list: string[], id: string): boolean {
  for (let i = 0; i < list.length; i++) if (list[i] === id) return true;
  return false;
}

function toggle(list: string[], id: string): void {
  for (let i = 0; i < list.length; i++) {
    if (list[i] === id) { list.splice(i, 1); return; }
  }
  list.push(id);
}


/** One line, ellipsised. Row titles are single-line by design: a list is
 *  scannable because every row is the same height, and t3code thread titles are
 *  whole sentences. `fit` asks the font how much actually fits rather than
 *  guessing at an average character width, which would be wrong for any
 *  proportional face. */
function oneLine(text: string, maxW: number, size: number): string {
  if (textWidth(size, false, text) <= maxW) return text;
  const room = maxW - textWidth(size, false, "…");
  const n = fit(size, false, text, room > 0 ? room : 0);
  return text.substring(0, n).trimEnd() + "…";
}

// ---------------------------------------------------------------- data access

function projects(): ShellProject[] { return shell === null ? [] : shell.projects; }

/** Threads of one project, newest first, filtered by the search box. ISO dates
 *  sort correctly as text, so no parsing is needed to order them. */
function threadsOf(projectId: string): ShellThread[] {
  const out: ShellThread[] = [];
  if (shell === null) return out;
  const needle = search.trim().toLowerCase();
  for (let i = 0; i < shell.threads.length; i++) {
    const t = shell.threads[i]!;
    if (t.projectId !== projectId) continue;
    if (needle.length > 0 && t.title.toLowerCase().indexOf(needle) < 0) continue;
    out.push(t);
  }
  out.sort((a: ShellThread, b: ShellThread) =>
    a.updatedAt < b.updatedAt ? 1 : (a.updatedAt > b.updatedAt ? -1 : 0));
  return out;
}

function currentThread(): ShellThread | null {
  if (shell === null) return null;
  for (let i = 0; i < shell.threads.length; i++) {
    if (shell.threads[i]!.id === selectedThread) return shell.threads[i]!;
  }
  return null;
}

/** A thread nobody has chosen yet: the most recently touched one anywhere. */
function newestThread(): string {
  if (shell === null || shell.threads.length === 0) return "";
  let best = shell.threads[0]!;
  for (let i = 1; i < shell.threads.length; i++) {
    if (shell.threads[i]!.updatedAt > best.updatedAt) best = shell.threads[i]!;
  }
  return best.id;
}

/** True while the provider is mid-turn, which is what the list marks. */
function working(t: ShellThread): boolean {
  if (t.hasPendingApprovals || t.hasPendingUserInput) return true;
  const s = t.session;
  return s !== null && s.status !== "ready";
}

// ------------------------------------------------------------------- loading

/** Connect and subscribe to the shell. The shell is projects and thread
 *  metadata only -- 122 KB rather than the 123 MB the HTTP snapshot returns --
 *  and it stays subscribed, so the lists update as work happens elsewhere
 *  instead of going stale until someone presses refresh. */
function load(): void {
  if (token.length === 0) { status = "Not paired."; invalidate(); return; }
  status = "Connecting…";
  invalidate();
  openRpc(BASE, token, (st: number) => {
    if (st < 0) { status = wsErrorText(st); invalidate(); return; }
    if (st !== WS_OPEN) return;
    status = "Loading…";
    invalidate();
    subscribe("orchestration.subscribeShell", "{}", (json: string) => {
      const item = JSON.parse(json) as ShellItem;
      if (item.kind === "snapshot") {
        const first = shell === null;
        shell = item.snapshot;
        if (first) { selectedThread = newestThread(); openThread(); }
        status = "";
      } else {
        // A live event; the shell re-sends a snapshot when it matters, so this
        // only needs to be counted for the status line.
        liveEvents++;
      }
      invalidate();
    });
  });
}

/** Subscribe to the selected thread. Only one is ever open, so the previous
 *  subscription is dropped first. */
function openThread(): void {
  const th = currentThread();
  if (detailSub.length > 0) { forget(detailSub); detailSub = ""; }
  detail = null;
  detailDropsAtOpen = droppedReplies();
  if (th === null) { invalidate(); return; }
  const id = th.id;
  detailSub = subscribe("orchestration.subscribeThread",
                        "{\"threadId\":\"" + id + "\"}", (json: string) => {
    const item = JSON.parse(json) as ThreadItem;
    if (item.kind !== "snapshot") { liveEvents++; invalidate(); return; }
    // A late reply for a thread the user has already navigated away from.
    if (item.snapshot.thread.id !== id) return;
    detail = item.snapshot.thread;
    invalidate();
  });
}

function doPair(): void {
  const t = pairingInput.trim();
  if (t.length === 0) return;
  status = "Pairing…";
  invalidate();
  pair(BASE, t, (got: string, err: string) => {
    if (err.length > 0) { status = err; invalidate(); return; }
    token = got;
    pairingInput = "";
    load();
  });
}

function sendDraft(): void {
  const th = currentThread();
  const text = draft.trim();
  if (th === null || text.length === 0 || sending) return;
  sending = true;
  status = "Sending…";
  invalidate();
  startTurn(BASE, token, th, text, (seq: number, err: string) => {
    sending = false;
    if (err.length > 0) { status = err; invalidate(); return; }
    draft = "";
    // No re-read: the thread subscription pushes the reply as it is produced.
    status = "Dispatched at sequence " + String(seq) + ".";
    invalidate();
  });
}


// ----------------------------------------------------------------------- view

const SIDEBAR = 300;

/** A row in the timeline. Messages and activities arrive as two lists that have
 *  to be read as one, and a run of tool calls is folded into a single row, so
 *  the view works from this rather than from either list directly. */
class Row {
  msg: Message | null = null;
  act: Activity | null = null;
  /** For a folded run: how many calls it hides. */
  hidden: number = 0;
  id: string = "";
}

function Dot(on: boolean): JSX.Element {
  return (
    <box style={{ width: 6, height: 6, radius: 3,
                  background: on ? ACCENT : "#00000000" }} />
  );
}

function ThreadRow(t: ShellThread, now: number): JSX.Element {
  const on = t.id === selectedThread;
  const age = ago(t.updatedAt, now);
  const ageW = Math.ceil(textWidth(11, false, age));
  // The title is ellipsised against the room actually left over once the dot,
  // the gaps and the timestamp have taken theirs.
  const titleW = SIDEBAR - 24 - 6 - 8 - ageW - 10;
  return (
    <box key={"t" + t.id} onClick={() => { selectedThread = t.id; openThread(); invalidate(); }}
         style={{ row: true, height: 30, paddingX: 8, gap: 8, radius: 6, align: "center",
                  background: on ? "#242938" : "#00000000" }}>
      {Dot(working(t))}
      <text style={{ grow: 1, fontSize: 13, color: on ? TEXT : DIM }}>
        {oneLine(t.title, titleW, 13)}
      </text>
      <text style={{ fontSize: 11, color: "#6b7284" }}>{age}</text>
    </box>
  );
}

function ProjectGroup(p: ShellProject, now: number): JSX.Element {
  const ts = threadsOf(p.id);
  const folded = has(collapsed, p.id);
  const all = has(showAll, p.id);
  const rows: JSX.Element[] = [];
  if (!folded) {
    const limit = all || ts.length <= FOLDED ? ts.length : FOLDED;
    for (let i = 0; i < limit; i++) rows.push(ThreadRow(ts[i]!, now));
    if (limit < ts.length) {
      rows.push(
        <box key={"more" + p.id} onClick={() => { toggle(showAll, p.id); invalidate(); }}
             style={{ height: 24, paddingX: 22, justify: "center" }}>
          <text style={{ fontSize: 11, color: "#6b7284" }}>
            {"Show " + String(ts.length - limit) + " more"}
          </text>
        </box>,
      );
    } else if (all && ts.length > FOLDED) {
      rows.push(
        <box key={"less" + p.id} onClick={() => { toggle(showAll, p.id); invalidate(); }}
             style={{ height: 24, paddingX: 22, justify: "center" }}>
          <text style={{ fontSize: 11, color: "#6b7284" }}>Show less</text>
        </box>,
      );
    }
  }
  return (
    <box key={"g" + p.id} style={{ gap: 1 }}>
      <box key={"gh" + p.id} onClick={() => { toggle(collapsed, p.id); invalidate(); }}
           style={{ row: true, height: 28, paddingX: 6, gap: 6, radius: 6, align: "center" }}>
        <text style={{ width: 12, fontSize: 11, color: DIM }}>{folded ? "›" : "˅"}</text>
        <text style={{ grow: 1, fontSize: 13, bold: true, color: TEXT }}>
          {oneLine(p.title, SIDEBAR - 80, 13)}
        </text>
        <text style={{ fontSize: 11, color: "#6b7284" }}>{String(ts.length)}</text>
      </box>
      <box key={"gb" + p.id} style={{ gap: 1 }}>{rows}</box>
    </box>
  );
}

function Sidebar(now: number): JSX.Element {
  const ps = projects();
  const groups: JSX.Element[] = [];
  for (let i = 0; i < ps.length; i++) groups.push(ProjectGroup(ps[i]!, now));
  return (
    <box style={{ width: SIDEBAR, background: PANEL, borderWidth: 1, borderColor: LINE }}>
      <row style={{ height: 44, paddingX: 14, gap: 8, align: "center" }}>
        <text style={{ fontSize: 14, bold: true, color: TEXT }}>T3 Code</text>
        <text style={{ fontSize: 9, bold: true, color: "#6b7284" }}>ALPHA</text>
      </row>
      <box style={{ paddingX: 10, paddingBottom: 8 }}>
        <field key="search" value={search} placeholder="Search threads"
               onInput={(v: string) => { search = v; invalidate(); }}
               style={{ height: 30, paddingX: 10, radius: 6, fontSize: 12, color: TEXT,
                        background: BG, borderWidth: 1, borderColor: LINE }} />
      </box>
      <box style={{ paddingX: 16, paddingBottom: 4 }}>
        <text style={{ fontSize: 10, bold: true, color: "#6b7284" }}>PROJECTS</text>
      </box>
      <scroll key="tree" style={{ grow: 1, paddingX: 8, paddingBottom: 8, gap: 2 }}>
        {groups}
      </scroll>
    </box>
  );
}

// ---------------------------------------------------------------- the timeline

/** Merge messages and activities into one chronological list, then fold each
 *  run of consecutive tool calls down to its newest entry.
 *
 *  A long thread carries far more activity than conversation -- 333 activities
 *  against 153 messages in the thread this was built on -- and showing every
 *  one of them buries what was actually said. */
function timeline(d: ThreadDetail): Row[] {
  const rows: Row[] = [];
  let mi = 0;
  let ai = 0;
  while (mi < d.messages.length || ai < d.activities.length) {
    const takeMsg = ai >= d.activities.length
      || (mi < d.messages.length
          && d.messages[mi]!.createdAt <= d.activities[ai]!.createdAt);
    const r = new Row();
    if (takeMsg) {
      r.msg = d.messages[mi]!;
      r.id = d.messages[mi]!.id;
      mi++;
    } else {
      r.act = d.activities[ai]!;
      r.id = d.activities[ai]!.id;
      ai++;
    }
    rows.push(r);
  }

  const out: Row[] = [];
  let i = 0;
  while (i < rows.length) {
    if (rows[i]!.msg !== null) { out.push(rows[i]!); i++; continue; }
    let j = i;
    while (j < rows.length && rows[j]!.msg === null) j++;
    const run = j - i;
    const newest = rows[j - 1]!;
    if (run <= 2 || has(openRuns, newest.id)) {
      for (let k = i; k < j; k++) out.push(rows[k]!);
      if (run > 2) {
        const fold = new Row();
        fold.hidden = -run;                    // negative: an open run, to close
        fold.id = newest.id;
        out.push(fold);
      }
    } else {
      out.push(newest);
      const fold = new Row();
      fold.hidden = run - 1;
      fold.id = newest.id;
      out.push(fold);
    }
    i = j;
  }
  return out;
}

function Bubble(m: Message): JSX.Element {
  if (m.role === "user") {
    return (
      <box key={m.id} style={{ padding: 12, radius: 8, gap: 4, background: "#20263a",
                               borderWidth: 1, borderColor: "#2d3550" }}>
        <text style={{ fontSize: 14, color: TEXT }}>{m.text}</text>
      </box>
    );
  }
  // The agent's own words are the page, not a card on it.
  return (
    <box key={m.id} style={{ paddingX: 12, paddingY: 4 }}>
      <text style={{ fontSize: 14, color: "#c9cedd" }}>{m.text}</text>
    </box>
  );
}

function ActivityRow(a: Activity): JSX.Element {
  const tool = a.tone === "tool";
  return (
    <row key={a.id} style={{ paddingX: 12, paddingY: 3, gap: 8, align: "center" }}>
      <text style={{ width: 10, fontSize: 11, color: tool ? ACCENT : "#5a6072" }}>
        {tool ? "›" : "·"}
      </text>
      <text style={{ fontSize: 12, color: "#7d8496" }}>
        {oneLine((tool ? "Ran " : "") + a.summary, 900, 12)}
      </text>
    </row>
  );
}

function FoldRow(r: Row): JSX.Element {
  const open = r.hidden < 0;
  const n = open ? -r.hidden : r.hidden;
  return (
    <box key={"fold" + r.id} onClick={() => { toggle(openRuns, r.id); invalidate(); }}
         style={{ paddingX: 30, paddingY: 3 }}>
      <text style={{ fontSize: 12, color: "#6b7284" }}>
        {(open ? "˅ hide " : "› +") + String(n) + " previous tool calls"}
      </text>
    </box>
  );
}

function Chip(label: string): JSX.Element {
  return (
    <box style={{ height: 24, paddingX: 10, radius: 12, justify: "center",
                  background: "#20242e", borderWidth: 1, borderColor: LINE }}>
      <text style={{ fontSize: 11, color: "#9aa2b4" }}>{label}</text>
    </box>
  );
}

function Composer(th: ShellThread): JSX.Element {
  return (
    <box style={{ padding: 12, gap: 8 }}>
      <box style={{ padding: 10, gap: 10, radius: 10, background: PANEL,
                    borderWidth: 1, borderColor: "#333a4d" }}>
        <field key="draft" value={draft}
               placeholder="Ask anything, @tag files/folders, / for T3 commands"
               onInput={(v: string) => { draft = v; invalidate(); }}
               style={{ height: 34, paddingX: 8, fontSize: 13, color: TEXT,
                        background: "#00000000" }} />
        <row style={{ gap: 6, align: "center" }}>
          {Chip(th.modelSelection.model)}
          {Chip(th.runtimeMode)}
          {Chip(th.branch === null ? "detached" : th.branch)}
          <spacer grow={1} />
          <button key="send" onClick={() => { sendDraft(); }}
                  style={{ height: 28, paddingX: 16, radius: 14,
                           background: sending ? LINE : ACCENT, color: "#ffffff" }}>
            {sending ? "Sending" : "Send"}
          </button>
        </row>
      </box>
    </box>
  );
}

function Conversation(): JSX.Element {
  const th = currentThread();
  if (th === null) {
    return (
      <box style={{ grow: 1, align: "center", justify: "center", background: BG }}>
        <text style={{ color: DIM }}>Select a thread.</text>
      </box>
    );
  }
  const header = (
    <row style={{ height: 46, paddingX: 16, align: "center", gap: 10,
                  borderWidth: 1, borderColor: LINE }}>
      <text style={{ grow: 1, bold: true, fontSize: 14, color: TEXT }}>
        {oneLine(th.title, 900, 14)}
      </text>
      <text style={{ fontSize: 11, color: DIM }}>
        {th.modelSelection.model + " · " + th.runtimeMode}
      </text>
    </row>
  );

  if (detail === null) {
    return (
      <box style={{ grow: 1, background: BG }}>
        {header}
        <box style={{ grow: 1, align: "center", justify: "center" }}>
          <text style={{ color: DIM }}>
            {droppedReplies() > detailDropsAtOpen
              ? "This thread is too large to load."
              : "Loading the thread…"}
          </text>
        </box>
      </box>
    );
  }

  const d: ThreadDetail = detail;
  const rows: JSX.Element[] = [];
  const items = timeline(d);
  for (let i = 0; i < items.length; i++) {
    const r = items[i]!;
    if (r.msg !== null) rows.push(Bubble(r.msg));
    else if (r.act !== null) rows.push(ActivityRow(r.act));
    else rows.push(FoldRow(r));
  }

  return (
    <box style={{ grow: 1, background: BG }}>
      {header}
      <scroll key={"msgs" + d.id} style={{ grow: 1, paddingY: 12, paddingX: 8, gap: 6 }}>
        {rows}
      </scroll>
      {Composer(th)}
    </box>
  );
}

function PairScreen(): JSX.Element {
  return (
    <box style={{ grow: 1, align: "center", justify: "center", gap: 14, background: BG }}>
      <text style={{ fontSize: 18, bold: true, color: TEXT }}>Pair with t3code</text>
      <text style={{ fontSize: 13, color: DIM }}>
        Start the server and paste the token from the pairing URL it prints.
      </text>
      <field key="pairing" value={pairingInput} placeholder="pairing token"
             onInput={(v: string) => { pairingInput = v; invalidate(); }}
             style={{ width: 320, height: 38, paddingX: 12, radius: 8, color: TEXT,
                      background: PANEL, borderWidth: 1, borderColor: LINE }} />
      <button key="pair" onClick={() => { doPair(); }}
              style={{ height: 38, paddingX: 20, radius: 8, background: ACCENT,
                       color: "#ffffff" }}>
        Pair
      </button>
      <text style={{ fontSize: 12, color: DIM }}>{status}</text>
    </box>
  );
}

function App(): JSX.Element {
  if (token.length === 0) return PairScreen();
  if (shell === null) {
    return (
      <box style={{ grow: 1, align: "center", justify: "center", background: BG }}>
        <text style={{ color: DIM }}>{status.length > 0 ? status : "Connecting…"}</text>
      </box>
    );
  }
  const sh: Shell = shell;
  const now = nowMinutes();
  return (
    <box style={{ grow: 1, background: BG }}>
      <row style={{ grow: 1 }}>
        {Sidebar(now)}
        <Conversation />
      </row>
      <row style={{ height: 24, paddingX: 12, align: "center", gap: 12, background: PANEL }}>
        <text style={{ fontSize: 11, color: DIM }}>
          {"live · sequence " + String(sh.snapshotSequence)
           + (liveEvents > 0 ? " · " + String(liveEvents) + " updates" : "")}
        </text>
        <text style={{ grow: 1, fontSize: 11, color: DIM }}>{status}</text>
      </row>
    </box>
  );
}

const cfg = new Config();
cfg.title = "t3code";
cfg.width = 1200;
cfg.height = 780;
cfg.background = rgb(0x14, 0x16, 0x1c);

// The pairing token can also come from the environment, which is what the
// scripted tests use.
const envPair = process.env["T3_PAIR"];
if (token.length === 0 && envPair !== undefined && envPair.length > 0) {
  pairingInput = envPair;
  setTimer(0, () => { doPair(); });
} else {
  setTimer(0, () => { load(); });
}

run(cfg, (): number => App());
