// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// t3code's WebSocket RPC, which is the transport its own renderer uses.
//
// Why this exists when the HTTP API already works: `/api/orchestration/snapshot`
// is the entire read model with no server-side filter -- 123 MB against a real
// installation, because it carries every message of every thread. The same
// server offers `orchestration.subscribeShell`, which returns the projects and
// thread *metadata* in 122 KB and then streams changes. A thousandfold less, and
// live instead of stale.
//
// The wire format is Effect's RPC-over-JSON. Two details are worth stating
// because getting either wrong closes the connection with no explanation:
// messages are sent as a JSON *array* of envelopes, and `headers` is an array of
// [name, value] pairs rather than an object.

import { connect, dropped, send as wsSendText } from "../../runtime/ws.js";

export type ShellProject = {
  id: string;
  title: string;
  workspaceRoot: string;
  updatedAt: string;
};

export type ModelSelection = { instanceId: string; model: string };

/** The provider session behind a thread. `status` is what tells the list which
 *  threads are working right now, without opening any of them. */
export type Session = { status: string; providerName: string };

/** A thread as the shell knows it: everything the list needs and no message
 *  bodies. The flags are what let the list show which threads are waiting on
 *  the user without opening any of them. */
export type ShellThread = {
  id: string;
  projectId: string;
  title: string;
  updatedAt: string;
  runtimeMode: string;
  interactionMode: string;
  modelSelection: ModelSelection;
  /** Null for four of the 118 threads on the machine this was built against.
   *  The read model is honest about work that has no branch or no live session,
   *  and a checked cast is all-or-nothing, so the nulls are in the type. */
  branch: string | null;
  session: Session | null;
  hasPendingApprovals: boolean;
  hasPendingUserInput: boolean;
};

export type Shell = {
  snapshotSequence: number;
  updatedAt: string;
  projects: ShellProject[];
  threads: ShellThread[];
};

/** Something the agent did, as opposed to said: a tool call, a compaction, a
 *  subagent starting. Only the fields every activity carries are declared --
 *  `payload` differs by kind and `sequence` is missing from a few -- because a
 *  checked cast is all-or-nothing and one absent key rejects the whole thread. */
export type Activity = {
  id: string;
  tone: string;
  kind: string;
  summary: string;
  createdAt: string;
};

export type Message = {
  id: string;
  role: string;
  text: string;
  streaming: boolean;
  createdAt: string;
};

/** One thread in full, delivered only for the thread being looked at. This is
 *  the whole point of the WebSocket path: 150 KB for the open thread instead of
 *  123 MB for every thread that exists. */
export type ThreadDetail = {
  id: string;
  projectId: string;
  title: string;
  updatedAt: string;
  runtimeMode: string;
  interactionMode: string;
  modelSelection: ModelSelection;
  branch: string | null;
  messages: Message[];
  activities: Activity[];
};

export type ThreadItem = { kind: string; snapshot: { thread: ThreadDetail } };
export type ShellItem = { kind: string; snapshot: Shell };

// Only the routing fields are decoded. The chunk's `values` are extracted as
// raw JSON instead: they can be megabytes, and a checked cast would have to
// describe every payload shape the server can send.
type Envelope = { _tag: string; requestId: string };


let sock = 0;
let nextId = 1;

class Pending {
  id: string = "";
  onValue: (value: string) => void;
  constructor(onValue: (value: string) => void) { this.onValue = onValue; }
}

const pending: Pending[] = [];

function frame(id: string, method: string, payload: string): string {
  return "[{\"_tag\":\"Request\",\"id\":\"" + id + "\",\"tag\":\"" + method
       + "\",\"payload\":" + payload + ",\"headers\":[]}]";
}

/** Open the connection. `onState` mirrors the runtime's socket states. */
export function open(baseUrl: string, token: string, onState: (state: number) => void): number {
  // http://host:port -> ws://host:port/ws
  let wsUrl = baseUrl;
  if (wsUrl.startsWith("http://")) wsUrl = "ws://" + wsUrl.substring(7);
  sock = connect(wsUrl + "/ws", ["Authorization: Bearer " + token], onMessage, onState);
  return sock;
}

/** Start a streaming subscription. `onValue` receives each streamed value as
 *  raw JSON text, so the caller parses only the shape it expects. */
export function subscribe(method: string, payload: string,
                          onValue: (json: string) => void): string {
  const id = String(nextId);
  nextId++;
  const p = new Pending(onValue);
  p.id = id;
  pending.push(p);
  wsSendText(sock, frame(id, method, payload));
  return id;
}

/** How many replies the socket has refused for being over the size ceiling.
 *  t3code sends a whole thread as one value, so a thread big enough to trip the
 *  ceiling simply never answers; this is how the UI can tell. */
export function droppedReplies(): number { return dropped(sock); }

/** Stop caring about a subscription's values. The server keeps streaming until
 *  the socket closes; dropping the handler is enough for a client this size and
 *  avoids an interrupt round-trip on every thread switch. */
export function forget(id: string): void {
  for (let i = 0; i < pending.length; i++) {
    if (pending[i]!.id === id) { pending.splice(i, 1); return; }
  }
}

function onMessage(text: string): void {
  // A frame is either one envelope or an array of them.
  const trimmed = text.trim();
  if (trimmed.length === 0) return;
  const many = trimmed.charAt(0) === "[";
  const items: string[] = many ? splitTopLevel(trimmed) : [trimmed];
  for (let i = 0; i < items.length; i++) route(items[i]!);
}

function route(json: string): void {
  const env = JSON.parse(json) as Envelope;
  if (env._tag === "Ping") { wsSendText(sock, "{\"_tag\":\"Pong\"}"); return; }
  if (env._tag !== "Chunk") return;             // Exit and Defect end a stream

  // Every chunk must be acknowledged or the server stops sending.
  wsSendText(sock, "[{\"_tag\":\"Ack\",\"requestId\":\"" + env.requestId + "\"}]");

  let handler: Pending | null = null;
  for (let i = 0; i < pending.length; i++) {
    if (pending[i]!.id === env.requestId) { handler = pending[i]!; break; }
  }
  if (handler === null) return;

  const values = splitValues(json);
  for (let i = 0; i < values.length; i++) handler.onValue(values[i]!);
}

/** Split a JSON array's top-level elements without parsing them. The values in
 *  a chunk can be megabytes and are handed straight to the caller, so this
 *  avoids re-serialising them. */
function splitTopLevel(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = -1;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charAt(i);
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === "\"") inStr = false;
      continue;
    }
    if (c === "\"") { inStr = true; continue; }
    if (c === "{" || c === "[") {
      if (depth === 1 && start < 0) start = i;
      depth++;
    } else if (c === "}" || c === "]") {
      depth--;
      if (depth === 1 && start >= 0) { out.push(s.substring(start, i + 1)); start = -1; }
    }
  }
  return out;
}

/** The elements of a Chunk envelope's `values` array, as raw JSON. */
function splitValues(envelope: string): string[] {
  const key = "\"values\":";
  const at = envelope.indexOf(key);
  if (at < 0) return [];
  let i = at + key.length;
  while (i < envelope.length && envelope.charAt(i) !== "[") i++;
  if (i >= envelope.length) return [];
  // Find the matching close bracket, then reuse the splitter on that slice.
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let k = i; k < envelope.length; k++) {
    const c = envelope.charAt(k);
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === "\"") inStr = false;
      continue;
    }
    if (c === "\"") { inStr = true; continue; }
    if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") {
      depth--;
      if (depth === 0) return splitTopLevel(envelope.substring(i, k + 1));
    }
  }
  return [];
}
