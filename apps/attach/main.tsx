// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// An attachment composer: the flow a messaging app needs. "Attach" asks the
// desktop for files through its own chooser; files dropped on the window are
// attached too. Both land in the same list, in the order the user chose.
//
// Every change is also printed, which is what the file-picker test reads: the
// chooser cannot be clicked headlessly, so the test answers it through the
// drive hook and checks that the app saw exactly what the user approved.

import { Config, run } from "../../runtime/app.js";
import { copyFileSync, existsSync } from "node:fs";
import {
  ChooseOptions, SaveOptions, chooseFiles, filter, onDrop, openLocalFile, revealLocalFile, saveFile
} from "../../runtime/files.js";

class State {
  attachments: string[] = [];
  status: string = "Nothing attached yet.";
}

const state = new State();

function basename(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? path : path.substring(slash + 1);
}

function attach(paths: string[], how: string): void {
  for (let i = 0; i < paths.length; i++) {
    state.attachments.push(paths[i]!);
    console.log(how + ": " + paths[i]!);
  }
  state.status = String(paths.length) + (paths.length === 1 ? " file " : " files ") +
                 (how === "picked" ? "attached." : "dropped.");
}

function pick(multiple: boolean): void {
  const opts = new ChooseOptions();
  opts.multiple = multiple;
  opts.filters = [
    filter("Images", ["png", "jpg", "jpeg", "gif", "webp"]),
    filter("Everything", ["*"])
  ];
  const home = process.env["HOME"];
  opts.folder = home === undefined ? "" : home;
  state.status = "Choosing…";
  chooseFiles(opts, (paths: string[], error: string) => {
    if (error.length > 0) {
      state.status = "Could not open the chooser: " + error;
      console.log("picker error: " + error);
    } else if (paths.length === 0) {
      state.status = "Cancelled.";
      console.log("picker: cancelled");
    } else {
      attach(paths, "picked");
    }
  });
}

// "Save as": suggest the name the attachment has, let the desktop pick the
// destination, then copy. The chooser only ever returns a path the user
// approved; writing there is the app's own step.
function saveCopy(source: string): void {
  const opts = new SaveOptions();
  opts.name = basename(source);
  opts.filters = [filter("Everything", ["*"])];
  saveFile(opts, (dest: string, error: string) => {
    if (error.length > 0) {
      state.status = "Could not open the save dialog: " + error;
      console.log("save error: " + error);
    } else if (dest.length === 0) {
      state.status = "Save cancelled.";
      console.log("save: cancelled");
    } else {
      if (existsSync(source)) copyFileSync(source, dest);
      state.status = "Saved a copy to " + dest;
      console.log("saved to: " + dest);
    }
  });
}

// "Open" hands the file to whatever the desktop uses for it; "Show" selects it
// in the file manager. Both go through the portal, and both tell the user
// backing out apart from the desktop failing.
function openIt(path: string, reveal: boolean): void {
  const verb = reveal ? "reveal" : "open";
  const cb = (opened: boolean, error: string) => {
    if (error.length > 0) {
      state.status = "Could not " + verb + ": " + error;
      console.log(verb + " error: " + error);
    } else if (!opened) {
      state.status = (reveal ? "Reveal" : "Open") + " cancelled.";
      console.log(verb + ": cancelled");
    } else {
      state.status = (reveal ? "Revealed " : "Opened ") + basename(path) + ".";
      console.log(verb + "ed: " + path);
    }
  };
  if (reveal) revealLocalFile(path, cb);
  else openLocalFile(path, cb);
}

function remove(index: number): void {
  state.attachments.splice(index, 1);
  state.status = String(state.attachments.length) + " attached.";
}

function Attachment(props: { path: string; index: number }): number {
  return (
    <row key={"att-" + String(props.index)}
         style={{ gap: 12, align: "center", paddingY: 8, paddingX: 10, radius: 8,
                  background: "#f2f3f6" }}>
      <text style={{ grow: 1, fontSize: 14, color: "#181a20" }}>{basename(props.path)}</text>
      <button key={"open-" + String(props.index)} onClick={() => openIt(props.path, false)}
              style={{ paddingX: 10, paddingY: 5, radius: 6, align: "center",
                       background: "#ffffff", color: "#3a3f4c", fontSize: 13,
                       borderWidth: 1, borderColor: "#dcdfe7" }}>
        Open
      </button>
      <button key={"show-" + String(props.index)} onClick={() => openIt(props.path, true)}
              style={{ paddingX: 10, paddingY: 5, radius: 6, align: "center",
                       background: "#ffffff", color: "#3a3f4c", fontSize: 13,
                       borderWidth: 1, borderColor: "#dcdfe7" }}>
        Show in folder
      </button>
      <button key={"save-" + String(props.index)} onClick={() => saveCopy(props.path)}
              style={{ paddingX: 10, paddingY: 5, radius: 6, align: "center",
                       background: "#ffffff", color: "#3a3f4c", fontSize: 13,
                       borderWidth: 1, borderColor: "#dcdfe7" }}>
        Save as…
      </button>
      <button key={"rm-" + String(props.index)} onClick={() => remove(props.index)}
              style={{ paddingX: 10, paddingY: 5, radius: 6, align: "center",
                       background: "#ffffff", color: "#6e7482", fontSize: 13,
                       borderWidth: 1, borderColor: "#dcdfe7" }}>
        Remove
      </button>
    </row>
  );
}

function render(): number {
  return (
    <box style={{ padding: 22, gap: 14, background: "#f6f6f8" }}>
      <text style={{ fontSize: 22, bold: true, color: "#181a20" }}>Attachments</text>

      <row style={{ gap: 10, align: "center" }}>
        <button key="attach" onClick={() => pick(true)}
                style={{ paddingX: 18, paddingY: 10, radius: 9, align: "center",
                         background: "#4060dc", color: "#ffffff", bold: true }}>
          Attach files…
        </button>
        <button key="attach-one" onClick={() => pick(false)}
                style={{ paddingX: 16, paddingY: 10, radius: 9, align: "center",
                         background: "#ffffff", borderWidth: 1, borderColor: "#dcdfe7",
                         color: "#3a3f4c" }}>
          Add one photo
        </button>
        <text style={{ grow: 1, fontSize: 13, color: "#6e7482" }}>{state.status}</text>
      </row>

      <box key="list"
           style={{ grow: 1, gap: 6, padding: 10, radius: 12, background: "#ffffff",
                    borderWidth: 1, borderColor: "#e2e4ea" }}>
        {state.attachments.length === 0
          ? [<box style={{ grow: 1, align: "center", justify: "center" }}>
               <text style={{ fontSize: 14, color: "#9aa0ae" }}>Drop files anywhere in this window</text>
             </box>]
          : state.attachments.map((p: string, i: number) => <Attachment path={p} index={i} />)}
      </box>
    </box>
  );
}

onDrop((paths: string[], x: number, y: number) => {
  attach(paths, "dropped");
  console.log("drop at " + String(x) + "," + String(y));
});

const cfg = new Config();
cfg.title = "Attach — Mullion";
cfg.width = 640;
cfg.height = 400;
run(cfg, render);
