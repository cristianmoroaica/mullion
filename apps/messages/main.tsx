// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// A message timeline with an overflow menu on every message, the way a chat
// client has one. The menu is a <popover>: it floats above the list, so
// opening it moves nothing, and the app owns whether it is open.

import { Config, run } from "../../runtime/app.js";
import { input } from "../../runtime/events.js";

class Message {
  id: number;
  author: string;
  body: string;
  reactions: number = 0;
  constructor(id: number, author: string, body: string) {
    this.id = id; this.author = author; this.body = body;
  }
}

class State {
  messages: Message[] = [];
  /** Key of the "…" button whose menu is open, or empty. */
  menu: string = "";
  status: string = "Open a message's menu with its … button.";
}

const state = new State();

const authors = ["ada", "grace", "linus", "ken"];
for (let i = 0; i < 24; i++) {
  state.messages.push(new Message(i, authors[i % 4]!,
    "Message " + String(i + 1) + ": the layout stays put while a menu is open."));
}

function closeMenu(): void { state.menu = ""; }

function act(what: string, m: Message): void {
  if (what === "react") m.reactions++;
  if (what === "delete") {
    const kept: Message[] = [];
    for (let i = 0; i < state.messages.length; i++) {
      if (state.messages[i]!.id !== m.id) kept.push(state.messages[i]!);
    }
    state.messages = kept;
  }
  state.status = what + " on message " + String(m.id + 1);
  closeMenu();
}

/** One menu entry. The keyboard walks the entries, so the focused one is
 *  shown: nothing else in the runtime paints focus on a button. */
function Item(props: { k: string; label: string; onClick: () => void }): number {
  return (
    <button key={props.k} onClick={props.onClick}
            style={{ paddingX: 12, paddingY: 7, color: "#181a20", fontSize: 14,
                     background: input.focusKey === props.k ? "#e3e8f7" : "#ffffff" }}>
      {props.label}
    </button>
  );
}

function Actions(props: { message: Message; anchor: string }): number {
  const m = props.message;
  return (
    <popover key="actions" anchor={props.anchor} place="below" edge="end" onDismiss={closeMenu}
             style={{ width: 140, paddingY: 4, background: "#ffffff", radius: 8,
                      borderWidth: 1, borderColor: "#d3d6df" }}>
      <Item k="act-reply" label="Reply" onClick={() => act("reply", m)} />
      <Item k="act-react" label="React" onClick={() => act("react", m)} />
      <Item k="act-edit" label="Edit" onClick={() => act("edit", m)} />
      <Item k="act-delete" label="Delete" onClick={() => act("delete", m)} />
    </popover>
  );
}

function Row(props: { message: Message }): number {
  const m = props.message;
  const more = "more-" + String(m.id);
  return (
    <row key={"msg-" + String(m.id)} style={{ gap: 10, align: "center", paddingX: 12, paddingY: 6 }}>
      <box style={{ width: 32, height: 32, radius: 16, background: "#4060dc", align: "center", justify: "center" }}>
        <text style={{ color: "#ffffff", bold: true, fontSize: 13 }}>{m.author.substring(0, 1)}</text>
      </box>
      <box style={{ grow: 1, gap: 2 }}>
        <text style={{ bold: true, fontSize: 13, color: "#181a20" }}>{m.author}</text>
        <text style={{ fontSize: 14, color: "#3a3f4c" }}>{m.body}</text>
        {m.reactions > 0
          ? [<text style={{ fontSize: 12, color: "#6e7482" }}>{"+" + String(m.reactions)}</text>]
          : []}
      </box>
      <button key={more} onClick={() => { state.menu = more; }}
              style={{ width: 32, height: 28, radius: 6, align: "center",
                       background: state.menu === more ? "#dfe3ee" : "#f2f3f6", color: "#3a3f4c" }}>
        …
      </button>
      {state.menu === more ? [<Actions message={m} anchor={more} />] : []}
    </row>
  );
}

function render(): number {
  return (
    <box style={{ background: "#f6f6f8" }}>
      <row style={{ paddingX: 16, paddingY: 12, align: "center", gap: 12, background: "#ffffff",
                    borderWidth: 1, borderColor: "#e2e4ea" }}>
        <text style={{ grow: 1, fontSize: 18, bold: true, color: "#181a20" }}>Messages</text>
        <text style={{ fontSize: 13, color: "#6e7482" }}>{state.status}</text>
      </row>
      <scroll key="timeline" style={{ grow: 1 }}>
        {state.messages.map((m: Message) => <Row message={m} />)}
      </scroll>
    </box>
  );
}

const cfg = new Config();
cfg.title = "Messages — Mullion";
cfg.width = 640;
cfg.height = 480;
run(cfg, render);
