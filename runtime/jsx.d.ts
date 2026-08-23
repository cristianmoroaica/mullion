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
  /** Clip children to this box. Implied by <scroll>. */
  clip?: boolean;
}

interface BaseProps {
  style?: StyleProps;
  /** Stable identity across renders. Required wherever the runtime must remember
   *  something about the node between frames — focus, press state, scroll. */
  key?: string;
}

interface BoxProps extends BaseProps {
  children?: MullionElement | MullionElement[];
}

/** Interactive controls must carry a key: the arena is rebuilt every render, so
 *  without one the runtime cannot tell that the button you pressed is the same
 *  button you released over. */
interface ButtonProps extends BaseProps {
  key: string;
  onClick: () => void;
  children: string;
}

interface FieldProps extends BaseProps {
  key: string;
  value: string;
  placeholder?: string;
  onInput: (value: string) => void;
}

/** Scroll offset is carried across renders by key. */
interface ScrollProps extends BaseProps {
  key: string;
  children?: MullionElement | MullionElement[];
}

interface TextProps extends BaseProps {
  /** Exactly one string child. There is no inline markup and no rich text: a
   *  text node is a run of characters in one style, which is what the painter
   *  and the layout engine can actually measure. */
  children: string;
}

interface SpacerProps {
  grow?: number;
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
  }
}
