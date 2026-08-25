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
import {
  Shell, ShellItem, ShellProject, ShellThread, ThreadDetail, ThreadItem,
  droppedReplies, forget, open as openRpc, subscribe,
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
let projectIndex = 0;
let threadIndex = 0;
let draft = "";
let sending = false;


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

function currentProject(): ShellProject | null {
  const ps = projects();
  if (projectIndex >= ps.length) return null;
  return ps[projectIndex]!;
}

/** Threads belonging to the selected project, newest first. The read model
 *  carries every thread for every project in one array, so this filters rather
 *  than indexes. */
function currentThreads(): ShellThread[] {
  const p = currentProject();
  if (p === null || shell === null) return [];
  const out: ShellThread[] = [];
  for (let i = 0; i < shell.threads.length; i++) {
    const t = shell.threads[i]!;
    if (t.projectId === p.id) out.push(t);
  }
  out.sort((a: ShellThread, b: ShellThread) =>
    a.updatedAt < b.updatedAt ? 1 : (a.updatedAt > b.updatedAt ? -1 : 0));
  return out;
}

function currentThread(): ShellThread | null {
  const ts = currentThreads();
  if (threadIndex >= ts.length) return null;
  return ts[threadIndex]!;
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
        if (first) { projectIndex = 0; threadIndex = 0; openThread(); }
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

function Sidebar(): JSX.Element {
  const ps = projects();
  const rows: JSX.Element[] = [];
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i]!;
    const on = i === projectIndex;
    const idx = i;
    rows.push(
      <button key={"p" + p.id} onClick={() => { projectIndex = idx; threadIndex = 0; openThread(); invalidate(); }}
              style={{ height: 34, paddingX: 10, radius: 6, align: "center", clip: true,
                       background: on ? ACCENT : PANEL, color: on ? "#ffffff" : TEXT }}>
        {oneLine(p.title, 150, 15)}
      </button>,
    );
  }
  return (
    <box style={{ width: 190, padding: 10, gap: 4, background: PANEL }}>
      <text style={{ fontSize: 11, bold: true, color: DIM }}>PROJECTS</text>
      <scroll key="projects" style={{ grow: 1, gap: 4 }}>{rows}</scroll>
    </box>
  );
}

function ThreadList(): JSX.Element {
  const ts = currentThreads();
  const rows: JSX.Element[] = [];
  for (let i = 0; i < ts.length; i++) {
    const t = ts[i]!;
    const on = i === threadIndex;
    const idx = i;
    rows.push(
      <button key={"t" + t.id} onClick={() => { threadIndex = idx; openThread(); invalidate(); }}
              style={{ height: 36, paddingX: 10, radius: 6, align: "center", clip: true,
                       background: on ? "#242938" : BG, color: on ? TEXT : DIM }}>
        {(t.hasPendingApprovals || t.hasPendingUserInput ? "• " : "") + oneLine(t.title, 232, 15)}
      </button>,
    );
  }
  return (
    <box style={{ width: 280, padding: 10, gap: 4, background: BG,
                  borderWidth: 1, borderColor: LINE }}>
      <text style={{ fontSize: 11, bold: true, color: DIM }}>
        {String(ts.length) + " THREADS"}
      </text>
      <scroll key={"threads" + String(projectIndex)} style={{ grow: 1, gap: 4 }}>{rows}</scroll>
    </box>
  );
}

function Bubble(m: { role: string; text: string; id: string }): JSX.Element {
  const user = m.role === "user";
  return (
    <box key={m.id} style={{ padding: 10, gap: 4, radius: 8,
                             background: user ? "#232838" : PANEL }}>
      <text style={{ fontSize: 11, bold: true, color: user ? ACCENT : DIM }}>
        {user ? "you" : "assistant"}
      </text>
      <text style={{ fontSize: 13, color: TEXT }}>{m.text}</text>
    </box>
  );
}

function Conversation(): JSX.Element {
  const th = currentThread();
  if (th === null) {
    return (
      <box style={{ grow: 1, align: "center", justify: "center" }}>
        <text style={{ color: DIM }}>Select a thread.</text>
      </box>
    );
  }
  if (detail === null) {
    return (
      <box style={{ grow: 1, background: BG }}>
        <row style={{ height: 44, paddingX: 14, align: "center",
                      borderWidth: 1, borderColor: LINE }}>
          <text style={{ grow: 1, bold: true, fontSize: 14, color: TEXT }}>{th.title}</text>
        </row>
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
  for (let i = 0; i < d.messages.length; i++) rows.push(Bubble(d.messages[i]!));

  return (
    <box style={{ grow: 1, background: BG }}>
      <row style={{ height: 44, paddingX: 14, align: "center", gap: 10,
                    borderWidth: 1, borderColor: LINE }}>
        <text style={{ grow: 1, bold: true, fontSize: 14, color: TEXT }}>{th.title}</text>
        <text style={{ fontSize: 11, color: DIM }}>
          {th.modelSelection.model + " · " + th.runtimeMode}
        </text>
      </row>
      <scroll key={"msgs" + d.id} style={{ grow: 1, padding: 14, gap: 10 }}>
        {rows}
      </scroll>
      <row style={{ height: 56, paddingX: 12, gap: 10, align: "center",
                    background: PANEL }}>
        <field key="draft" value={draft} placeholder="Send a message to this thread…"
               onInput={(v: string) => { draft = v; invalidate(); }}
               style={{ grow: 1, height: 36, paddingX: 10, radius: 8, color: TEXT,
                        background: BG, borderWidth: 1, borderColor: LINE }} />
        <button key="send" onClick={() => { sendDraft(); }}
                style={{ height: 36, paddingX: 16, radius: 8,
                         background: sending ? LINE : ACCENT, color: "#ffffff" }}>
          {sending ? "Sending" : "Send"}
        </button>
      </row>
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
              style={{ height: 38, paddingX: 20, radius: 8, background: ACCENT, color: "#ffffff" }}>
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
  return (
    <box style={{ grow: 1, background: BG }}>
      <row style={{ grow: 1 }}>
        <Sidebar />
        <ThreadList />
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
