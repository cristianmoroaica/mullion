// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The dialect, expressed as types.
//
// These declarations are the amendments: the rules that make a React-shaped
// source file compilable to a native binary. They are enforced by tsc at author
// time, so a violation is an ordinary type error with a caret under it rather
// than something that fails at runtime on a user's machine.

/** An element is a node id in the arena. There is no element object, so there is
 *  nothing to keep alive and nothing to form a cycle. */
type MullionElement = number;

/** Colours are hex literals, resolved to constants at compile time. */
type Hex = string;

interface StyleProps {
  /** Lay children out along the horizontal axis. Default is vertical. */
  row?: boolean;
  width?: number;
  height?: number;
  minWidth?: number;
  minHeight?: number;
  /** On a field: the most lines of its value shown at once (default 1). A
   *  field without a height grows with its text up to this many lines, then
   *  scrolls to keep the caret in view. Shift+Return starts a new line when
   *  this is above 1. */
  maxLines?: number;
  /** Share of the leftover space along the parent's main axis. */
  grow?: number;

  padding?: number;
  paddingX?: number;
  paddingY?: number;
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  gap?: number;

  align?: "start" | "center" | "end" | "stretch";
  justify?: "start" | "center" | "end" | "between";

  background?: Hex;
  color?: Hex;
  borderColor?: Hex;
  radius?: number;
  borderWidth?: number;

  fontSize?: number;
  bold?: boolean;
  /** On a text or a button: false keeps its string on one line (default
   *  true). It is measured at the whole line, may shrink to nothing in its
   *  row, and shows what fits as `overflow` says. A line break shows as a
   *  space. */
  wrap?: boolean;
  /** With `wrap: false`, what a line too long for its box shows: "clip"
   *  (default) cuts it at the box's edge, "ellipsis" ends what fits with
   *  "\u2026", or draws nothing when not even that fits. */
  overflow?: "clip" | "ellipsis";
  /** Clip children to this box. Implied by <scroll>. */
  clip?: boolean;
  /** On a <scroll>: open at the end and keep the end in view as content is
   *  added or the view changes size, until the user scrolls away from it;
   *  scrolling back to the end resumes. For a log or a chat's messages. */
  followEnd?: boolean;
  /** On a <scroll>: when content above what the view shows changes height (a
   *  row measured for the first time, a picture that loads), move the offset
   *  with it, so the first keyed child on screen stays where it was. A view
   *  following its end stays at its end instead. */
  keepAnchor?: boolean;

  /** Take the element out of its parent's row or column and position it against
   *  the parent's padding box instead. */
  position?: "static" | "absolute";
  /** Offsets from each edge of the containing block. Pinning both edges of an
   *  axis sizes the element from the gap between them, so a full-bleed overlay
   *  needs no knowledge of its container's dimensions. An explicit width or
   *  height always wins over a second pin. */
  left?: number;
  top?: number;
  right?: number;
  bottom?: number;
  /** Paint order among siblings. Ties keep document order. */
  zIndex?: number;

  /** 0..1, multiplied into every colour this element and its subtree paint.
   *  Applied per-element rather than by compositing to an offscreen layer, so
   *  overlapping children inside a faded box blend against each other. */
  opacity?: number;

  /** How an <image> fills its box. Only meaningful on <image>. */
  fit?: "contain" | "cover" | "fill";
}

interface BaseProps {
  style?: StyleProps;
  /** Stable identity across renders. Required wherever the runtime must remember
   *  something about the node between frames — focus, press state, scroll. */
  key?: string;
}

interface BoxProps extends BaseProps {
  children?: MullionElement | MullionElement[] | (MullionElement | MullionElement[])[];
  /** Makes the box a click target. A row that holds a title, a timestamp and a
   *  status dot is one thing to press, which `<button>` cannot express: its
   *  child is a single string. Give it a `key` so press state survives a
   *  re-render, exactly as a button needs one. */
  onClick?: () => void;
  /** Called for the secondary (right) button pressed over the box. */
  onContextMenu?: () => void;
}

/** A stretch of a text in its own colours; offsets are UTF-16, `end`
 *  exclusive. See `TextSpan` in runtime/dom. */
interface TextSpanProps {
  start: number;
  end: number;
  color: string;
  background: string;
  underline: boolean;
  clickable: boolean;
}

/** Interactive controls must carry a key: the arena is rebuilt every render, so
 *  without one the runtime cannot tell that the button you pressed is the same
 *  button you released over. */
interface ButtonProps extends BaseProps {
  key: string;
  onClick: () => void;
  children: string;
  /** Shown at half its colours and inert: a click, a press or Return does
   *  nothing, the pointer over it is not a hover (no hand cursor, and
   *  `hovering` is false for it), Tab passes over it, and a click on it does
   *  not reach a clickable box around it. */
  disabled?: boolean;
}

interface FieldProps extends BaseProps {
  key: string;
  value: string;
  placeholder?: string;
  onInput: (value: string) => void;
  /** Called when Return is pressed while the field has focus. */
  onSubmit?: () => void;
}

/** Scroll offset is carried across renders by key. */
interface ScrollProps extends BaseProps {
  key: string;
  children?: MullionElement | MullionElement[] | (MullionElement | MullionElement[])[];
}

interface TextProps extends BaseProps {
  /** Exactly one string child, in one font. Colour can change along it with
   *  `spans`; there is no other inline markup. */
  children: string;
  /** Stretches painted in their own colour and background: links, mentions.
   *  They must not overlap. */
  spans?: TextSpanProps[];
  /** The pointer can select the text and Ctrl+C copies the selection. Needs
   *  a `key`. */
  selectable?: boolean;
  /** Called with the index into `spans` of a clickable span that was
   *  pressed and released on. Needs a `key`. */
  onSpanClick?: (index: number) => void;
  /** Called for the secondary (right) button pressed over the text. */
  onContextMenu?: () => void;
}

interface SpacerProps {
  grow?: number;
}

/** A picture decoded from disk.
 *
 *  Decoding is cached by `src` for the process lifetime, so the same path in
 *  many rows costs one decode and one upload. With no width or height given the
 *  element takes the picture's own pixel size; once a size is imposed, `fit`
 *  decides how the picture fills it. A `src` that fails to decode lays out
 *  normally and paints nothing. */
interface ImageProps extends BaseProps {
  /** Filesystem path. PNG, JPEG, GIF and WebP; an animation shows its first
   *  frame. */
  src: string;
  /** Called once, after the render that first tried this `src`, if it could
   *  not be shown: unreadable, not an image this build decodes or a damaged
   *  one, or too large. The element still lays out; set state here to put a
   *  placeholder in its place. */
  onError?: (reason: string) => void;
}

/** The picture of a media player. Give it a `Player` from `runtime/media`;
 *  the element draws whatever frame the player is showing and lays out like
 *  an image: the frame's own size unless a size is imposed, then `fit`. An
 *  audio-only player, or one still loading, paints only the background. */
/** A picture from a player the app owns (`player`), or a clip that plays by
 *  itself, silent and over and over, the way a GIF does (`src`). Give one of
 *  the two. */
type VideoProps = BaseProps & ({ player: { handle: number }; src?: never } | { src: string; player?: never });

/** A menu or picker floated above everything else, next to the element whose
 *  `key` is `anchor`. It takes no room in its parent and no scroll view clips
 *  it. Whether it is open is the app's state: render it while open, and close
 *  it in `onDismiss`, which the runtime calls for a press outside it, for
 *  Escape, and when the anchor goes away. Its first focusable child takes the
 *  keyboard when it opens; Tab and the arrow keys move between its children,
 *  Return picks the focused one, and focus returns to the anchor on close. */
interface PopoverProps extends BaseProps {
  key: string;
  /** The `key` of the element to float next to. */
  anchor: string;
  /** The side of the anchor to prefer. The other is used when only it has
   *  room; with room on neither the popover is clamped to the window. */
  place?: "below" | "above";
  /** The edge of the anchor to line up with, shifted to stay in the window. */
  edge?: "start" | "end";
  onDismiss: () => void;
  children?: MullionElement | MullionElement[] | (MullionElement | MullionElement[])[];
}

/** A question that needs an answer: floated in the middle of the window, above
 *  everything, with the rest of the window dimmed by `scrim`. While it is
 *  open nothing outside it takes the pointer or the keyboard. Whether it is
 *  open is the app's state: render it while open, and close it in
 *  `onDismiss`, which the runtime calls for Escape and for a press on the
 *  dimmed window. Its first focusable child takes the keyboard when it
 *  opens, Tab and Shift-Tab stay inside it, and focus goes back to what had
 *  it before once it closes. A modal declared inside another opens on top of
 *  it. */
interface ModalProps extends BaseProps {
  key: string;
  /** What dims the window beneath it, "#rrggbbaa". Defaults to "#00000080". */
  scrim?: string;
  onDismiss: () => void;
  children?: MullionElement | MullionElement[] | (MullionElement | MullionElement[])[];
}

/** A box the app draws into with a small path API: wedges, rings, lines and
 *  text, antialiased, in the canvas's own logical pixels. It lays out like a
 *  box with no children, so give it a width and a height. `draw` runs every
 *  time the canvas is painted and is clipped to its box. `onPointer` hears
 *  the pointer over it at canvas-local coordinates, and once with `inside`
 *  false when it leaves; `onClick` hears a click on it, at where it landed.
 *  Both repaint. Padding and border do not move the coordinates: (0, 0) is
 *  the box's top left. With `onClick` the hand cursor shows over the whole
 *  box, not only over what was drawn; a canvas is never a Tab stop. */
interface CanvasProps extends BaseProps {
  key: string;
  draw: (g: import("./graphics.js").Graphics) => void;
  onPointer?: (x: number, y: number, inside: boolean) => void;
  onClick?: (x: number, y: number) => void;
}

declare namespace JSX {
  type Element = MullionElement;
  interface ElementChildrenAttribute { children: {} }

  interface IntrinsicElements {
    box: BoxProps;
    row: BoxProps;
    text: TextProps;
    button: ButtonProps;
    field: FieldProps;
    scroll: ScrollProps;
    spacer: SpacerProps;
    image: ImageProps;
    video: VideoProps;
    popover: PopoverProps;
    modal: ModalProps;
    canvas: CanvasProps;
  }
}
