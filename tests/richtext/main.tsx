// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Rich text, driven: a text with a link and a mention span, selectable and
// wrapping, left- and right-aligned, inside a row that answers the secondary
// button. Every frame prints focus, selection and hover; span clicks and
// secondary presses print what they reached, and every frame what the pointer
// is over.

import { Config, run } from "../../runtime/app.js";
import { hovering, input } from "../../runtime/events.js";
import { TextSpan } from "../../runtime/dom.js";

// "go " then a link, then a mention: the link starts at 3.
const LEFT = "go https://example.com/a-link-long-enough-to-wrap now @Mara ok";
const LINK_END = LEFT.indexOf(" now");
const MENTION = LEFT.indexOf("@Mara");

function leftSpans(): TextSpan[] {
  return [
    { start: 3, end: LINK_END, color: "#3c8cff", background: "", underline: true, clickable: true },
    { start: MENTION, end: MENTION + 5, color: "#ffffff", background: "#a03030", underline: false, clickable: false },
  ];
}

// Right-aligned, the link last: its end sits at the text's right edge.
const RIGHT = "see https://example.org/end";

function rightSpans(): TextSpan[] {
  return [{ start: 4, end: RIGHT.length, color: "#3c8cff", background: "", underline: true, clickable: true }];
}

function render(): number {
  console.log("frame focus=" + input.focusKey + " sel=" + String(input.anchor) + "-" +
              String(input.caret) + " hover=" + input.hoverKey);
  // What the pointer is over, keyed ancestors included, clickable or not.
  console.log("over " + (hovering("row") ? "row" : "") + (hovering("left") ? "left" : "") +
              (hovering("root") ? "+root" : ""));
  return (
    <box key="root" style={{ background: "#000000", padding: 10, gap: 10 }}>
      <row key="row" onContextMenu={() => console.log("context row")}
           style={{ background: "#202020", height: 30 }}>
        <text style={{ color: "#c0c0c0", fontSize: 16 }}>a row</text>
      </row>
      <text key="left" selectable={true} spans={leftSpans()}
            onSpanClick={(i: number) => console.log("span left " + String(i))}
            onContextMenu={() => console.log("context left")}
            style={{ color: "#c0c0c0", fontSize: 16, width: 200 }}>{LEFT}</text>
      <text key="right" spans={rightSpans()}
            onSpanClick={(i: number) => console.log("span right " + String(i))}
            style={{ color: "#c0c0c0", fontSize: 16, width: 300, align: "end" }}>{RIGHT}</text>
    </box>
  );
}

const cfg = new Config();
cfg.title = "richtext";
cfg.width = 320;
cfg.height = 240;
run(cfg, render);
