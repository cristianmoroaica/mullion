// The t3code protocol, over plain HTTP against an unmodified server.
//
// t3code's own renderer talks Effect RPC over a WebSocket. That is not the only
// way in: the server also exposes the same read model and command bus over
// ordinary HTTP, which is enough for a complete client -- read everything,
// dispatch anything -- without implementing an RPC framing layer.
//
// See docs/t3code.md for how the handshake was established.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { Request, Response, get, send } from "../../runtime/http.js";

const GRANT = "urn:ietf:params:oauth:grant-type:token-exchange";
const BOOTSTRAP_TOKEN = "urn:t3:params:oauth:token-type:environment-bootstrap";
const ACCESS_TOKEN = "urn:ietf:params:oauth:token-type:access_token";

// -------------------------------------------------------------- the read model

// Only the fields the client actually shows. A narrower type does not make the
// parse cheaper -- the whole document is parsed either way -- but it does keep
// the UI honest about what it depends on.
export type Project = {
  id: string;
  title: string;
  workspaceRoot: string;
  updatedAt: string;
};

export type Message = {
  id: string;
  role: string;
  text: string;
  streaming: boolean;
  createdAt: string;
};

export type ModelSelection = { instanceId: string; model: string };

export type Thread = {
  id: string;
  projectId: string;
  title: string;
  updatedAt: string;
  runtimeMode: string;
  interactionMode: string;
  modelSelection: ModelSelection;
  messages: Message[];
  /** How many messages the thread really has. `messages` holds only the most
   *  recent window of them -- see MESSAGE_WINDOW. */
  messageCount: number;
};

export type Snapshot = {
  snapshotSequence: number;
  updatedAt: string;
  projects: Project[];
  threads: Thread[];
};

// The wire shape, kept separate from the model above. A checked cast of
// JSON.parse validates every declared field, so the model's own additions --
// `messageCount`, which the server never sends -- have to live outside it.
type WireThread = {
  id: string;
  projectId: string;
  title: string;
  updatedAt: string;
  runtimeMode: string;
  interactionMode: string;
  modelSelection: ModelSelection;
  messages: Message[];
};

type WireSnapshot = {
  snapshotSequence: number;
  updatedAt: string;
  projects: Project[];
  threads: WireThread[];
};

type TokenReply = {
  access_token: string;
  token_type: string;
  expires_in: number;
  scope: string;
};

type Dispatched = { sequence: number };

// ------------------------------------------------------------------ the token

function configDir(): string {
  const home = process.env["HOME"];
  const base = home !== undefined && home.length > 0 ? home : "/tmp";
  return base + "/.config/mullion-t3";
}

function tokenPath(): string { return configDir() + "/token"; }

/** A previously paired access token, or "" if this client has never paired.
 *  They last 30 days, so pairing is a once-a-month event, not a startup step. */
export function savedToken(): string {
  const p = tokenPath();
  if (!existsSync(p)) return "";
  try {
    return readFileSync(p, "utf8").trim();
  } catch (e) {
    return "";
  }
}

function saveToken(t: string): void {
  const dir = configDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(tokenPath(), t);
}

// Percent-encoding, written out rather than assumed: the grant and token-type
// values are URNs full of colons, and sending them raw is exactly the mistake
// that makes this endpoint answer 400 with an empty body.
const HEX = "0123456789ABCDEF";
const UNRESERVED = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.~";

function encode(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s.charAt(i);
    if (UNRESERVED.includes(c)) { out += c; continue; }
    const code = s.charCodeAt(i);
    // Hex by hand: `toString(16)` would drag in the dynamic engine and ~620 KB
    // of binary for two nibbles.
    // Non-ASCII would need UTF-8 expansion first; nothing sent here has any.
    out += "%" + HEX.charAt((code >> 4) & 0xf) + HEX.charAt(code & 0xf);
  }
  return out;
}

/** Exchange a short-lived pairing token -- the fragment of the /pair URL the
 *  server prints at startup -- for a bearer access token, and remember it.
 *
 *  This endpoint is form-urlencoded, not JSON. */
export function pair(baseUrl: string, pairingToken: string,
                     done: (token: string, err: string) => void): void {
  const form =
    "grant_type=" + encode(GRANT) +
    "&subject_token=" + encode(pairingToken) +
    "&subject_token_type=" + encode(BOOTSTRAP_TOKEN) +
    "&requested_token_type=" + encode(ACCESS_TOKEN) +
    "&client_label=Mullion" +
    "&client_device_type=desktop";

  const req = new Request();
  req.method = "POST";
  req.url = baseUrl + "/oauth/token";
  req.headers = ["Content-Type: application/x-www-form-urlencoded"];
  req.body = form;

  send(req, 15000, (r: Response) => {
    if (!r.ok) {
      done("", r.error.length > 0 ? r.error : "pairing rejected (" + String(r.status) + ")");
      return;
    }
    const reply = JSON.parse(r.body) as TokenReply;
    saveToken(reply.access_token);
    done(reply.access_token, "");
  });
}

function auth(token: string): string[] { return ["Authorization: Bearer " + token]; }

// ------------------------------------------------------------------- requests

/** How many messages of each thread to keep.
 *
 *  This bounds layout work -- one thread here carries 45 MB of history and
 *  thousands of bubbles -- and it is what the "not loaded" count is measured
 *  against.
 *
 *  It does *not* reduce memory, which was the reason it was written. Measured:
 *  a window of 80 and a window of 0 both leave the process at the same resident
 *  size, with an identical 751 MiB peak. Resident cost here is set by the peak
 *  of parsing a 123 MB document, and the allocator does not return those pages
 *  afterwards. Dropping references cannot undo that.
 *
 *  The only real fix is never materialising the document: narrower queries over
 *  t3code's WebSocket RPC. Until then this client's memory is dominated by the
 *  snapshot endpoint, not by the toolkit. */
export const MESSAGE_WINDOW = 80;

/** Drop everything outside the window, so the parsed document can be released.
 *  This runs while both the parse result and the pruned model are alive, which
 *  is the peak; what survives is small. */
function prune(raw: WireSnapshot): Snapshot {
  const threads: Thread[] = [];
  for (let i = 0; i < raw.threads.length; i++) {
    const t = raw.threads[i]!;
    const all = t.messages;
    const start = all.length > MESSAGE_WINDOW ? all.length - MESSAGE_WINDOW : 0;
    const kept: Message[] = [];
    for (let k = start; k < all.length; k++) kept.push(all[k]!);
    threads.push({
      id: t.id,
      projectId: t.projectId,
      title: t.title,
      updatedAt: t.updatedAt,
      runtimeMode: t.runtimeMode,
      interactionMode: t.interactionMode,
      modelSelection: t.modelSelection,
      messages: kept,
      messageCount: all.length,
    });
  }
  return {
    snapshotSequence: raw.snapshotSequence,
    updatedAt: raw.updatedAt,
    projects: raw.projects,
    threads: threads,
  };
}

/** The entire read model. Against a real installation this is over 100 MB with
 *  no server-side filter, so it is a once-at-startup call and never a poll. */
export function snapshot(baseUrl: string, token: string,
                         done: (snap: Snapshot | null, err: string) => void): void {
  get(baseUrl + "/api/orchestration/snapshot", auth(token), (r: Response) => {
    if (r.status === 401) { done(null, "not paired"); return; }
    if (!r.ok) {
      done(null, r.error.length > 0 ? r.error : "snapshot failed (" + String(r.status) + ")");
      return;
    }
    done(prune(JSON.parse(r.body) as WireSnapshot), "");
  });
}

function nowIso(): string { return new Date().toISOString(); }

/** Send a prompt to an existing thread. The model, runtime and interaction
 *  modes come from the thread itself rather than being invented here -- the
 *  server would accept made-up values and then run the wrong agent. */
export function startTurn(baseUrl: string, token: string, thread: Thread, text: string,
                          done: (seq: number, err: string) => void): void {
  const cmd = {
    type: "thread.turn.start",
    commandId: randomUUID(),
    threadId: thread.id,
    message: {
      messageId: randomUUID(),
      role: "user",
      text: text,
      attachments: [] as string[],
    },
    modelSelection: thread.modelSelection,
    runtimeMode: thread.runtimeMode,
    interactionMode: thread.interactionMode,
    createdAt: nowIso(),
  };
  dispatch(baseUrl, token, JSON.stringify(cmd), done);
}

export function dispatch(baseUrl: string, token: string, json: string,
                         done: (seq: number, err: string) => void): void {
  const req = new Request();
  req.method = "POST";
  req.url = baseUrl + "/api/orchestration/dispatch";
  req.headers = ["Authorization: Bearer " + token, "Content-Type: application/json"];
  req.body = json;
  send(req, 30000, (r: Response) => {
    if (!r.ok) {
      done(-1, r.error.length > 0 ? r.error : "dispatch failed (" + String(r.status) + "): " + r.body);
      return;
    }
    const reply = JSON.parse(r.body) as Dispatched;
    done(reply.sequence, "");
  });
}
