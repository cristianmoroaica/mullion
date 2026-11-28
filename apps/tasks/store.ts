// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Persistence. A line-oriented format rather than JSON: JSON.parse hands back an
// untyped value that has to be validated field by field anyway, and a task list
// does not need a document format to survive a restart.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

class Task {
  id: number;
  title: string;
  done: boolean;
  constructor(id: number, title: string, done: boolean) {
    this.id = id; this.title = title; this.done = done;
  }
}

function dataDir(): string {
  const home = process.env["HOME"];
  const base = home === undefined ? "." : home;
  return base + "/.local/share/mullion";
}

function dataPath(): string { return dataDir() + "/tasks.txt"; }

export function load(): Task[] {
  const out: Task[] = [];
  const path = dataPath();
  if (!existsSync(path)) return out;
  const text = readFileSync(path, "utf8");
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.length === 0) continue;
    const bar = line.indexOf("|");
    if (bar < 0) continue;
    const rest = line.substring(bar + 1);
    const bar2 = rest.indexOf("|");
    if (bar2 < 0) continue;
    const id = parseInt(line.substring(0, bar), 10);
    const done = rest.substring(0, bar2) === "1";
    const title = rest.substring(bar2 + 1);
    if (id > 0) out.push(new Task(id, title, done));
  }
  return out;
}

export function save(tasks: Task[]): void {
  const dir = dataDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  let text = "";
  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i]!;
    // Newlines would corrupt the record boundary; titles are single-line by
    // construction because the field widget cannot produce one.
    text += String(t.id) + "|" + (t.done ? "1" : "0") + "|" + t.title + "\n";
  }
  writeFileSync(dataPath(), text);
}

export { Task };
