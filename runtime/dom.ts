// The element tree.
//
// Hard constraint: scriptc is reference counted, so any cycle in the object graph
// is a leak with no collector to clean it up. Children are therefore stored as
// integer ids into a flat node arena and a node never holds a reference to its
// parent — the arena owns every node exactly once, and `parent` is a number.
// This is also why we do not ship React's fiber tree: it is a cyclic pointer mesh.

export const TAG_BOX = 0;
export const TAG_TEXT = 1;
export const TAG_BUTTON = 2;
export const TAG_INPUT = 3;
export const TAG_SCROLL = 4;
export const TAG_SPACER = 5;

export const DIR_COLUMN = 0;
export const DIR_ROW = 1;

export const ALIGN_START = 0;
export const ALIGN_CENTER = 1;
export const ALIGN_END = 2;
export const ALIGN_STRETCH = 3;

export const JUSTIFY_START = 0;
export const JUSTIFY_CENTER = 1;
export const JUSTIFY_END = 2;
export const JUSTIFY_BETWEEN = 3;

/** -1 means "size to content"; any other value is a fixed logical pixel size. */
export const AUTO = -1;

export class Color {
  r: number; g: number; b: number; a: number;
  constructor(r: number, g: number, b: number, a: number) {
    this.r = r; this.g = g; this.b = b; this.a = a;
  }
}

export function rgb(r: number, g: number, b: number): Color { return new Color(r, g, b, 255); }
export function rgba(r: number, g: number, b: number, a: number): Color { return new Color(r, g, b, a); }
export const TRANSPARENT = new Color(0, 0, 0, 0);

export class Style {
  direction: number = DIR_COLUMN;
  width: number = AUTO;
  height: number = AUTO;
  minWidth: number = 0;
  minHeight: number = 0;
  grow: number = 0;
  padTop: number = 0;
  padRight: number = 0;
  padBottom: number = 0;
  padLeft: number = 0;
  gap: number = 0;
  align: number = ALIGN_STRETCH;
  justify: number = JUSTIFY_START;
  background: Color = TRANSPARENT;
  color: Color = new Color(20, 20, 24, 255);
  radius: number = 0;
  borderWidth: number = 0;
  borderColor: Color = TRANSPARENT;
  fontSize: number = 15;
  bold: boolean = false;
  clip: boolean = false;
}

export class Node {
  tag: number;
  /** Stable identity across re-renders; drives reconciliation and focus. */
  key: string = "";
  text: string = "";
  style: Style;
  children: number[] = [];
  /** Arena index of the parent, or -1 for the root. Never an object reference. */
  parent: number = -1;

  // Resolved by layout, consumed by paint and hit testing.
  x: number = 0;
  y: number = 0;
  w: number = 0;
  h: number = 0;
  contentW: number = 0;
  contentH: number = 0;
  scrollY: number = 0;
  /** Wrapped text lines, filled in during measurement so paint never re-wraps. */
  lines: string[] = [];

  onClick: number = -1;      // index into Tree.clickHandlers, -1 for none
  onInput: number = -1;      // index into Tree.inputHandlers
  focusable: boolean = false;

  constructor(tag: number, style: Style) {
    this.tag = tag;
    this.style = style;
  }
}

export class Tree {
  nodes: Node[] = [];
  clickHandlers: (() => void)[] = [];
  inputHandlers: ((value: string) => void)[] = [];
  root: number = -1;

  create(tag: number, style: Style): number {
    const n = new Node(tag, style);
    this.nodes.push(n);
    return this.nodes.length - 1;
  }

  node(id: number): Node {
    const n = this.nodes[id];
    if (n === undefined) throw new Error("mullion: node " + String(id) + " out of range");
    return n;
  }

  append(parent: number, child: number): void {
    this.node(parent).children.push(child);
    this.node(child).parent = parent;
  }

  onClick(id: number, fn: () => void): void {
    this.clickHandlers.push(fn);
    this.node(id).onClick = this.clickHandlers.length - 1;
    this.node(id).focusable = true;
  }

  onInput(id: number, fn: (value: string) => void): void {
    this.inputHandlers.push(fn);
    this.node(id).onInput = this.inputHandlers.length - 1;
    this.node(id).focusable = true;
  }

  /** Drops every node and handler. The arena is rebuilt from scratch each render
   *  pass, which keeps the whole structure acyclic and makes teardown a no-op. */
  reset(): void {
    this.nodes = [];
    this.clickHandlers = [];
    this.inputHandlers = [];
    this.root = -1;
  }
}
