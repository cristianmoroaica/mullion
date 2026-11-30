// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// TSX -> TS lowering.
//
// scriptc has no JSX support of any kind, so this is where the React shape ends.
// Every element becomes a plain call on the runtime builders and every style
// prop becomes a field assignment on a Style instance. Nothing survives to
// runtime that would need a reconciler, a virtual DOM, or a fiber tree — those
// are cyclic pointer structures, and a reference-counted target cannot free them.

import ts from "typescript";

const f = ts.factory;

/** Prefix under which runtime helpers are imported, so they cannot shadow or be
 *  shadowed by anything the app declares. */
export function alias(name: string): string { return "mu$" + name; }

/** `JSX.Element` or the bare `MullionElement` the dialect declares. */
function isElementType(name: ts.EntityName): boolean {
  if (ts.isIdentifier(name)) return name.text === "MullionElement";
  return ts.isIdentifier(name.left) && name.left.text === "JSX" && name.right.text === "Element";
}

/** Runtime helpers the generated module may need; only the used ones are imported. */
const ELEMENT_HELPERS = new Set([
  "box", "scroll", "text", "button", "input", "inputSubmit", "spacer", "image", "imageOnError", "video", "loopVideo", "popover", "modal", "canvas", "styleOf", "kids",
  "alignOf", "justifyOf", "positionOf", "fitOf", "overflowOf", "emptyStyle", "richText", "contextBox", "noSpans"
]);
const DOM_HELPERS = new Set(["rgb", "rgba", "hexColor"]);

export class LowerResult {
  code: string;
  usedElements: Set<string>;
  usedDom: Set<string>;
  constructor(code: string, usedElements: Set<string>, usedDom: Set<string>) {
    this.code = code;
    this.usedElements = usedElements;
    this.usedDom = usedDom;
  }
}

class Diag extends Error {
  node: ts.Node;
  constructor(node: ts.Node, message: string) {
    super(message);
    this.node = node;
  }
}

const ALIGN: Record<string, number> = { start: 0, center: 1, end: 2, stretch: 3 };
const JUSTIFY: Record<string, number> = { start: 0, center: 1, end: 2, between: 3 };
const POSITION: Record<string, number> = { static: 0, absolute: 1 };
const FIT: Record<string, number> = { fill: 0, contain: 1, cover: 2 };
const OVERFLOW: Record<string, number> = { clip: 0, ellipsis: 1 };

/** StyleProps name -> Style field(s). A prop that expands to several fields is
 *  the whole reason this is a compiler and not a property bag: `padding: 12`
 *  costs four integer stores at startup, not four dictionary lookups per frame. */
const STYLE_FIELDS: Record<string, string[]> = {
  width: ["width"], height: ["height"],
  minWidth: ["minWidth"], minHeight: ["minHeight"], maxLines: ["maxLines"],
  grow: ["grow"], gap: ["gap"],
  radius: ["radius"], borderWidth: ["borderWidth"],
  fontSize: ["fontSize"], bold: ["bold"], wrap: ["wrap"], clip: ["clip"], followEnd: ["followEnd"], keepAnchor: ["keepAnchor"],
  left: ["left"], top: ["top"], right: ["right"], bottom: ["bottom"],
  zIndex: ["zIndex"], opacity: ["opacity"],
  padding: ["padTop", "padRight", "padBottom", "padLeft"],
  paddingX: ["padLeft", "padRight"],
  paddingY: ["padTop", "padBottom"],
  paddingTop: ["padTop"], paddingRight: ["padRight"],
  paddingBottom: ["padBottom"], paddingLeft: ["padLeft"]
};

const COLOR_PROPS = new Set(["background", "color", "borderColor"]);

function parseHex(text: string): number[] | null {
  const m = /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8}|[0-9a-fA-F]{3})$/.exec(text);
  if (m === null) return null;
  let h = m[1]!;
  if (h.length === 3) h = h[0]! + h[0]! + h[1]! + h[1]! + h[2]! + h[2]!;
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) : 255;
  return [r, g, b, a];
}

function num(n: number): ts.Expression { return f.createNumericLiteral(n); }

export class Lowerer {
  private checker: ts.TypeChecker;
  private ctx!: ts.TransformationContext;
  usedElements = new Set<string>();
  usedDom = new Set<string>();

  constructor(checker: ts.TypeChecker) {
    this.checker = checker;
  }

  // Helpers are imported under a reserved prefix. The dialect needs runtime
  // names like `input` and `text`, which are exactly the names an app is likely
  // to use for its own imports; aliasing every one of them means generated code
  // can never collide with the source it was generated from.
  private useElement(name: string): ts.Identifier {
    this.usedElements.add(name);
    return f.createIdentifier(alias(name));
  }

  private useDom(name: string): ts.Identifier {
    this.usedDom.add(name);
    return f.createIdentifier(alias(name));
  }

  private colorExpr(value: ts.Expression): ts.Expression {
    if (ts.isStringLiteral(value)) {
      const parts = parseHex(value.text);
      if (parts === null) throw new Diag(value, `not a hex colour: "${value.text}"`);
      if (parts[3] === 255) {
        return f.createCallExpression(this.useDom("rgb"), undefined, [num(parts[0]!), num(parts[1]!), num(parts[2]!)]);
      }
      return f.createCallExpression(this.useDom("rgba"), undefined,
        [num(parts[0]!), num(parts[1]!), num(parts[2]!), num(parts[3]!)]);
    }
    // Non-literal colours are parsed at runtime; the app pays for the dynamism
    // only where it actually asked for it.
    return f.createCallExpression(this.useDom("hexColor"), undefined, [value]);
  }

  /** Builds `styleOf((s) => { s.field = value; ... })` from a style object literal. */
  private styleExpr(attr: ts.JsxAttribute | undefined, forceRow: boolean): ts.Expression {
    const stmts: ts.Statement[] = [];
    const s = f.createIdentifier("s");
    const assign = (field: string, value: ts.Expression) =>
      stmts.push(f.createExpressionStatement(
        f.createAssignment(f.createPropertyAccessExpression(s, field), value)));

    if (forceRow) assign("direction", num(1));

    if (attr !== undefined) {
      const init = attr.initializer;
      if (init === undefined || !ts.isJsxExpression(init) || init.expression === undefined) {
        throw new Diag(attr, "style must be an object literal: style={{ ... }}");
      }
      const obj = init.expression;
      if (!ts.isObjectLiteralExpression(obj)) {
        throw new Diag(obj, "style must be written inline as an object literal so it can be compiled away");
      }
      for (const prop of obj.properties) {
        if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name)) {
          throw new Diag(prop, "style entries must be plain `name: value` pairs");
        }
        const name = prop.name.text;
        const value = prop.initializer;

        if (name === "row") {
          if (value.kind === ts.SyntaxKind.TrueKeyword) assign("direction", num(1));
          else if (value.kind === ts.SyntaxKind.FalseKeyword) assign("direction", num(0));
          else assign("direction", f.createConditionalExpression(
            value, undefined, num(1), undefined, num(0)));
          continue;
        }
        if (name === "align" || name === "justify") {
          const table = name === "align" ? ALIGN : JUSTIFY;
          if (ts.isStringLiteral(value)) {
            const v = table[value.text];
            if (v === undefined) throw new Diag(value, `unknown ${name}: "${value.text}"`);
            assign(name, num(v));
          } else {
            assign(name, f.createCallExpression(
              this.useElement(name === "align" ? "alignOf" : "justifyOf"), undefined, [value]));
          }
          continue;
        }
        if (name === "position" || name === "fit" || name === "overflow") {
          const table = name === "position" ? POSITION : name === "fit" ? FIT : OVERFLOW;
          if (ts.isStringLiteral(value)) {
            const v = table[value.text];
            if (v === undefined) throw new Diag(value, `unknown ${name}: "${value.text}"`);
            assign(name, num(v));
          } else {
            assign(name, f.createCallExpression(
              this.useElement(name === "position" ? "positionOf" : name === "fit" ? "fitOf" : "overflowOf"),
              undefined, [value]));
          }
          continue;
        }
        if (COLOR_PROPS.has(name)) {
          assign(name, this.colorExpr(value));
          continue;
        }
        const fields = STYLE_FIELDS[name];
        if (fields === undefined) throw new Diag(prop, `unknown style property "${name}"`);
        for (const field of fields) assign(field, value);
      }
    }

    if (stmts.length === 0) {
      return f.createCallExpression(this.useElement("emptyStyle"), undefined, []);
    }
    this.usedDom.add("Style");
    const arrow = f.createArrowFunction(
      undefined, undefined,
      [f.createParameterDeclaration(undefined, undefined, "s", undefined,
        f.createTypeReferenceNode(alias("Style"), undefined), undefined)],
      undefined, f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
      f.createBlock(stmts, true));
    return f.createCallExpression(this.useElement("styleOf"), undefined, [arrow]);
  }

  private attrs(el: ts.JsxOpeningLikeElement): Map<string, ts.JsxAttribute> {
    const out = new Map<string, ts.JsxAttribute>();
    for (const a of el.attributes.properties) {
      if (!ts.isJsxAttribute(a)) throw new Diag(a, "spread attributes are not supported: name every prop");
      out.set(a.name.getText(), a);
    }
    return out;
  }

  private attrValue(a: ts.JsxAttribute | undefined): ts.Expression | undefined {
    if (a === undefined) return undefined;
    const init = a.initializer;
    if (init === undefined) return f.createTrue();
    if (ts.isStringLiteral(init)) return f.createStringLiteral(init.text);
    if (ts.isJsxExpression(init) && init.expression !== undefined) return this.expr(init.expression);
    throw new Diag(a, "empty attribute value");
  }

  private requireString(a: ts.JsxAttribute | undefined, el: ts.Node, name: string): ts.Expression {
    const v = this.attrValue(a);
    if (v === undefined) throw new Diag(el, `<${(el as ts.JsxOpeningLikeElement).tagName.getText()}> requires a ${name}`);
    return v;
  }

  /** Meaningful children: JSX elements and expression containers, whitespace-only
   *  text dropped the way JSX itself drops it. */
  private childNodes(children: ts.NodeArray<ts.JsxChild> | undefined): ts.JsxChild[] {
    if (children === undefined) return [];
    const out: ts.JsxChild[] = [];
    for (const c of children) {
      if (ts.isJsxText(c)) {
        if (c.text.trim().length > 0) out.push(c);
        continue;
      }
      if (ts.isJsxExpression(c) && c.expression === undefined) continue;
      out.push(c);
    }
    return out;
  }

  /** Children become `kids([...])`: each entry is an element id array, so a
   *  `.map()` result drops straight in. Whether an entry is already an array is
   *  decided by the type checker, not by guessing. */
  private childrenExpr(children: ts.JsxChild[]): ts.Expression {
    const groups: ts.Expression[] = [];
    for (const c of children) {
      if (ts.isJsxText(c)) throw new Diag(c, "bare text is only allowed inside <text>");
      const e = ts.isJsxExpression(c) ? this.expr(c.expression!) : this.element(c as ts.JsxElement | ts.JsxSelfClosingElement);
      if (ts.isJsxExpression(c) && this.isArrayLike(c.expression!)) groups.push(e);
      else groups.push(f.createArrayLiteralExpression([e], false));
    }
    return f.createCallExpression(this.useElement("kids"), undefined,
      [f.createArrayLiteralExpression(groups, groups.length > 1)]);
  }

  private isArrayLike(node: ts.Expression): boolean {
    const t = this.checker.getTypeAtLocation(node);
    return this.checker.isArrayType(t) || this.checker.isTupleType(t);
  }

  /** The single string child of a <text> element. */
  private textValue(el: ts.JsxElement): ts.Expression {
    const children = this.childNodes(el.children);
    if (children.length === 0) return f.createStringLiteral("");
    if (children.length > 1) {
      throw new Diag(el, "<text> takes exactly one string child; concatenate before passing it in");
    }
    const c = children[0]!;
    if (ts.isJsxText(c)) return f.createStringLiteral(c.text.trim());
    if (ts.isJsxExpression(c) && c.expression !== undefined) return this.expr(c.expression);
    throw new Diag(el, "<text> children must be strings");
  }

  private element(node: ts.JsxElement | ts.JsxSelfClosingElement): ts.Expression {
    const open = ts.isJsxElement(node) ? node.openingElement : node;
    const tag = open.tagName.getText();
    const a = this.attrs(open);
    const children = ts.isJsxElement(node) ? this.childNodes(node.children) : [];

    // Capitalised tags are components: a plain function call returning an id.
    if (/^[A-Z]/.test(tag)) {
      const props: ts.ObjectLiteralElementLike[] = [];
      for (const [name, attr] of a) {
        props.push(f.createPropertyAssignment(name, this.attrValue(attr)!));
      }
      if (children.length > 0) {
        props.push(f.createPropertyAssignment("children", this.childrenExpr(children)));
      }
      // A component used without props is called without an argument, so it can
      // be declared `function Header(): number` rather than taking a dummy bag.
      return f.createCallExpression(f.createIdentifier(tag), undefined,
        props.length === 0 ? [] : [f.createObjectLiteralExpression(props, props.length > 1)]);
    }

    const keyExpr = this.attrValue(a.get("key")) ?? f.createStringLiteral("");
    // <spacer> has no style of its own, so the style must not be built before
    // this point: building it would register a helper import that the emitted
    // code never refers to, and scriptc rejects an unused import.
    if (tag === "spacer") {
      return f.createCallExpression(this.useElement("spacer"), undefined,
        [this.attrValue(a.get("grow")) ?? num(1)]);
    }
    const style = this.styleExpr(a.get("style"), tag === "row");

    if (tag === "box" || tag === "row") {
      const click = a.get("onClick");
      const context = a.get("onContextMenu");
      if (context !== undefined) {
        return f.createCallExpression(this.useElement("contextBox"), undefined,
          [style, keyExpr, this.childrenExpr(children),
           this.attrValue(click) ?? f.createNull(),
           this.attrValue(context)!]);
      }
      if (click !== undefined) {
        return f.createCallExpression(this.useElement("pressable"), undefined,
          [style, keyExpr, this.childrenExpr(children),
           this.requireString(click, open, "onClick handler")]);
      }
      return f.createCallExpression(this.useElement("box"), undefined,
        [style, keyExpr, this.childrenExpr(children)]);
    }
    if (tag === "scroll") {
      return f.createCallExpression(this.useElement("scroll"), undefined,
        [style, keyExpr, this.childrenExpr(children)]);
    }
    if (tag === "text") {
      if (!ts.isJsxElement(node)) throw new Diag(node, "<text> needs a string child");
      const spans = a.get("spans");
      const selectable = a.get("selectable");
      const spanClick = a.get("onSpanClick");
      const context = a.get("onContextMenu");
      if (spans !== undefined || selectable !== undefined || spanClick !== undefined ||
          context !== undefined) {
        return f.createCallExpression(this.useElement("richText"), undefined,
          [style, keyExpr, this.textValue(node),
           this.attrValue(spans) ?? f.createCallExpression(this.useElement("noSpans"), undefined, []),
           this.attrValue(selectable) ?? f.createFalse(),
           this.attrValue(spanClick) ?? f.createNull(),
           this.attrValue(context) ?? f.createNull()]);
      }
      return f.createCallExpression(this.useElement("text"), undefined,
        [style, keyExpr, this.textValue(node)]);
    }
    if (tag === "button") {
      const label = children.length > 0 ? this.textValue(node as ts.JsxElement) : f.createStringLiteral("");
      const args = [style, keyExpr, label, this.requireString(a.get("onClick"), open, "onClick handler")];
      const disabled = this.attrValue(a.get("disabled"));
      if (disabled !== undefined) args.push(disabled);
      return f.createCallExpression(this.useElement("button"), undefined, args);
    }
    if (tag === "field") {
      const onSubmit = a.get("onSubmit");
      if (onSubmit !== undefined) {
        return f.createCallExpression(this.useElement("inputSubmit"), undefined,
          [style, keyExpr,
           this.requireString(a.get("value"), open, "value"),
           this.attrValue(a.get("placeholder")) ?? f.createStringLiteral(""),
           this.requireString(a.get("onInput"), open, "onInput handler"),
           this.requireString(onSubmit, open, "onSubmit handler")]);
      }
      return f.createCallExpression(this.useElement("input"), undefined,
        [style, keyExpr,
         this.requireString(a.get("value"), open, "value"),
         this.attrValue(a.get("placeholder")) ?? f.createStringLiteral(""),
         this.requireString(a.get("onInput"), open, "onInput handler")]);
    }
    if (tag === "image") {
      const onError = a.get("onError");
      if (onError !== undefined) {
        return f.createCallExpression(this.useElement("imageOnError"), undefined,
          [style, keyExpr, this.requireString(a.get("src"), open, "src"),
           this.requireString(onError, open, "onError handler")]);
      }
      return f.createCallExpression(this.useElement("image"), undefined,
        [style, keyExpr, this.requireString(a.get("src"), open, "src")]);
    }
    if (tag === "popover") {
      return f.createCallExpression(this.useElement("popover"), undefined,
        [style, keyExpr,
         this.requireString(a.get("anchor"), open, "anchor"),
         this.attrValue(a.get("place")) ?? f.createStringLiteral("below"),
         this.attrValue(a.get("edge")) ?? f.createStringLiteral("start"),
         this.childrenExpr(children),
         this.requireString(a.get("onDismiss"), open, "onDismiss handler")]);
    }
    if (tag === "modal") {
      return f.createCallExpression(this.useElement("modal"), undefined,
        [style, this.requireString(a.get("key"), open, "key"),
         this.attrValue(a.get("scrim")) ?? f.createStringLiteral("#00000080"),
         this.childrenExpr(children),
         this.requireString(a.get("onDismiss"), open, "onDismiss handler")]);
    }
    if (tag === "canvas") {
      return f.createCallExpression(this.useElement("canvas"), undefined,
        [style, this.requireString(a.get("key"), open, "key"),
         this.requireString(a.get("draw"), open, "draw handler"),
         this.attrValue(a.get("onPointer")) ?? f.createNull(),
         this.attrValue(a.get("onClick")) ?? f.createNull()]);
    }
    if (tag === "video" && a.get("src") !== undefined) {
      return f.createCallExpression(this.useElement("loopVideo"), undefined,
        [style, keyExpr, this.requireString(a.get("src"), open, "src")]);
    }
    if (tag === "video") {
      return f.createCallExpression(this.useElement("video"), undefined,
        [style, keyExpr, this.requireString(a.get("player"), open, "player")]);
    }
    throw new Diag(open, `<${tag}> is not part of the dialect`);
  }

  /** Recursively lowers any JSX inside an arbitrary expression. */
  expr(node: ts.Expression): ts.Expression {
    return this.visit(node) as ts.Expression;
  }

  private visit(node: ts.Node): ts.Node {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) return this.element(node);
    if (ts.isJsxFragment(node)) {
      throw new Diag(node, "fragments are not part of the dialect: wrap children in <box>");
    }
    // `JSX.Element` is the natural return type to write on a component, and it
    // type-checks here — but scriptc has no JSX namespace, so the annotation
    // has to become what an element actually is: a node id.
    if (ts.isTypeReferenceNode(node) && isElementType(node.typeName)) {
      return f.createKeywordTypeNode(ts.SyntaxKind.NumberKeyword);
    }
    return ts.visitEachChild(node, (c) => this.visit(c), this.ctx);
  }

  /** Runs inside a real transformation context: `visitEachChild` needs the
   *  lexical-environment hooks that only ts.transform provides. */
  transform(source: ts.SourceFile): ts.SourceFile {
    const result = ts.transform(source, [(ctx: ts.TransformationContext) => {
      this.ctx = ctx;
      return (node: ts.SourceFile) => ts.visitEachChild(node, (c) => this.visit(c), ctx);
    }]);
    const out = result.transformed[0]!;
    result.dispose();
    return out;
  }
}

export { Diag, ELEMENT_HELPERS, DOM_HELPERS };
