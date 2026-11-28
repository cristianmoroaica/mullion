// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Pairing and commands, over plain HTTP against an unmodified server.
//
// Reading happens over the WebSocket instead -- see rpc.ts for why the HTTP
// snapshot endpoint is the wrong tool for it. Writing stays here:
// `/api/orchestration/dispatch` is an ordinary POST taking the same command
// union the RPC method takes, so routing commands through the socket would buy
// nothing.
//
// See docs/t3code.md for how the handshake was established.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { Request, Response, send } from "../../runtime/http.js";

const GRANT = "urn:ietf:params:oauth:grant-type:token-exchange";
const BOOTSTRAP_TOKEN = "urn:t3:params:oauth:token-type:environment-bootstrap";
const ACCESS_TOKEN = "urn:ietf:params:oauth:token-type:access_token";

export type ModelSelection = { instanceId: string; model: string };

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


// ------------------------------------------------------------------- requests

function nowIso(): string { return new Date().toISOString(); }

/** Send a prompt to an existing thread. */
/** Only the fields a turn command needs. The model and the runtime and
 *  interaction modes come from the thread rather than being invented here: the
 *  server would accept made-up values and then run the wrong agent. */
export type TurnTarget = {
  id: string;
  runtimeMode: string;
  interactionMode: string;
  modelSelection: ModelSelection;
};

export function startTurn(baseUrl: string, token: string, thread: TurnTarget, text: string,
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
