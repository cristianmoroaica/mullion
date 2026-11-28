// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Paste of what is not text, driven: a picture on the clipboard is written to
// a file, files copied in a file manager come back as paths, and a field the
// app declines still gets the clipboard's text. Prints what each paste did.

import { Config, onPaste, run } from "../../runtime/app.js";
import { clipboardMedia, clipboardMediaSave } from "../../runtime/native.js";

const OUT = process.env["PASTE_OUT"] ?? "/tmp";
let taken = "";
let other = "";
let pictures = 0;

onPaste((field: string) => {
  if (field !== "taken") return false;
  const media = clipboardMedia();
  if (media.kind === "image") {
    pictures++;
    const path = OUT + "/pasted-" + String(pictures) + "." + media.extension;
    console.log("paste:image:" + media.extension + ":" + (clipboardMediaSave(path) ? "saved" : "failed"));
    // A second save of the same staged picture to the same path is refused.
    console.log("paste:again:" + (clipboardMediaSave(path) ? "saved" : "refused"));
    return true;
  }
  if (media.kind === "files") {
    for (let i = 0; i < media.files.length; i++) console.log("paste:file:" + media.files[i]!);
    return true;
  }
  console.log("paste:text");
  return false;
});

function render(): number {
  console.log("frame taken=" + taken + " other=" + other);
  return (
    <box style={{ padding: 10, gap: 10, background: "#ffffff" }}>
      <field key="taken" value={taken} onInput={(v: string) => { taken = v; }}
             style={{ width: 240, height: 32, background: "#ffffff", color: "#000000" }} />
      <field key="other" value={other} onInput={(v: string) => { other = v; }}
             style={{ width: 240, height: 32, background: "#ffffff", color: "#000000" }} />
    </box>
  );
}

const cfg = new Config();
cfg.title = "paste";
cfg.width = 260;
cfg.height = 94;
run(cfg, render);
