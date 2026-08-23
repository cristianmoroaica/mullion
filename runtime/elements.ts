// The surface that generated code calls into.
//
// TSX lowers to plain calls on these builders. The tree is implicit — set once
// per render pass — because threading it through every element would put it in
// the signature of every component, and the whole point of the dialect is that
// an app author writes markup, not plumbing.

import {
  ALIGN_CENTER, ALIGN_END, ALIGN_START, ALIGN_STRETCH,
  DIR_ROW, JUSTIFY_BETWEEN, JUSTIFY_CENTER, JUSTIFY_END, JUSTIFY_START,
  Style, TAG_BOX, TAG_BUTTON, TAG_INPUT, TAG_SCROLL, TAG_TEXT, Tree
} from "./dom.js";

let current: Tree = new Tree();

/** Called by the loop before each render pass. */
export function begin(t: Tree): void { current = t; }

/** Builds a Style by running the compiler-generated assignments against a fresh
 *  instance. A thunk rather than an object literal because JSX can appear in any
 *  expression position, so the assignments cannot be hoisted to statements. */
export function styleOf(fn: (s: Style) => void): Style {
  const s = new Style();
  fn(s);
  return s;
}

export function emptyStyle(): Style { return new Style(); }

function attach(id: number, key: string, children: number[]): number {
  const t = current;
  if (key.length > 0) t.node(id).key = key;
  for (let i = 0; i < children.length; i++) t.append(id, children[i]!);
  return id;
}

export function box(style: Style, key: string, children: number[]): number {
  return attach(current.create(TAG_BOX, style), key, children);
}

export function scroll(style: Style, key: string, children: number[]): number {
  style.clip = true;
  return attach(current.create(TAG_SCROLL, style), key, children);
}

export function text(style: Style, key: string, value: string): number {
  const t = current;
  const id = t.create(TAG_TEXT, style);
  t.node(id).text = value;
  return attach(id, key, []);
}

export function button(style: Style, key: string, label: string, onClick: () => void): number {
  const t = current;
  const id = t.create(TAG_BUTTON, style);
  t.node(id).text = label;
  attach(id, key, []);
  t.onClick(id, onClick);
  return id;
}

export function input(style: Style, key: string, value: string, placeholder: string,
                      onInput: (value: string) => void): number {
  const t = current;
  const id = t.create(TAG_INPUT, style);
  // The node's `text` is what gets painted and what backspace edits, so an empty
  // field shows the placeholder while the handler still receives the real value.
  t.node(id).text = value.length === 0 ? placeholder : value;
  t.node(id).value = value;
  attach(id, key, []);
  t.onInput(id, onInput);
  return id;
}

export function spacer(grow: number): number {
  const s = new Style();
  s.grow = grow;
  return current.create(TAG_BOX, s);
}

// Alignment and direction keywords, resolved by the compiler from string
// literals in the dialect so an app never imports the numeric constants.
/** Flattens the compiler's per-child groups into one child list. Each group is
 *  either a single element wrapped by the compiler or a `.map()` result passed
 *  through untouched — which of the two is decided by the type checker. */
export function kids(groups: number[][]): number[] {
  const out: number[] = [];
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i]!;
    for (let j = 0; j < g.length; j++) out.push(g[j]!);
  }
  return out;
}

export function alignOf(name: string): number {
  if (name === "center") return ALIGN_CENTER;
  if (name === "end") return ALIGN_END;
  if (name === "start") return ALIGN_START;
  return ALIGN_STRETCH;
}

export function justifyOf(name: string): number {
  if (name === "center") return JUSTIFY_CENTER;
  if (name === "end") return JUSTIFY_END;
  if (name === "between") return JUSTIFY_BETWEEN;
  return JUSTIFY_START;
}

export function directionOf(row: boolean): number { return row ? DIR_ROW : 0; }
