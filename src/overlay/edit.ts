/**
 * Editing an as-is page's source file from its preview: the half of the edit
 * notch that runs in the plugin.
 *
 * The browser never sends text. It names an element by where it starts in
 * the file and says what to do to it, and everything that touches the file
 * happens here, against the file as it is now. That keeps the page from
 * being able to write anything but the small, known edits below, and keeps
 * the file's own formatting: an edit replaces exactly the characters it has
 * to and no others, so a diff of the file shows the change and nothing else.
 *
 * **How an element is named.** When the server hands an as-is page to the
 * browser it adds `data-osp-src="<offset>"` to every element under `<body>`
 * whose start tag is in the file, the offset being where that start tag
 * begins. The attribute travels with the node whatever the page's scripts do
 * to the tree, which a path like "third child of the second section" would
 * not. It is added on the way out and never written to disk: the vault file
 * and the preview copy are both untouched by it.
 *
 * **Why parse5.** It builds the tree by the same algorithm the browser does,
 * so its idea of where an element starts and ends is the browser's, implied
 * end tags and all. Elements the parser invented rather than read -- the
 * `<tbody>` every table gets -- have no location, so they get no stamp and
 * cannot be edited, which is right: there is nothing in the file to change.
 *
 * Every edit is checked against a hash of the text it was made against, and
 * refused when the file has changed underneath it. Merging silently into a
 * file an AI just rewrote is the one failure here that would lose work.
 */

import { createHash } from "crypto";
import { parse } from "parse5";
import type { DefaultTreeAdapterMap } from "parse5";
import { addRule, findRule, setDeclarations, setInlineDeclaration } from "./editCss";

type Node = DefaultTreeAdapterMap["node"];
type Element = DefaultTreeAdapterMap["element"];
type Document = DefaultTreeAdapterMap["document"];

/** The attribute that names an element by its offset in the source. */
export const STAMP_ATTR = "data-osp-src";

/** Replace `[start, end)` of the old text with `text`. */
export interface TextEdit {
  start: number;
  end: number;
  text: string;
}

/**
 * What the browser is told about an edit: the range in the *old* text and
 * how long its replacement is. Enough to move every stamp on the page to the
 * new text, and no more.
 */
export interface EditShift {
  start: number;
  end: number;
  length: number;
}

/** One thing the notch asks for, naming elements by their stamps. */
export type EditRequest =
  | { op: "delete" | "hide" | "duplicate"; at: number }
  | { op: "slide"; at: number; like?: number }
  | { op: "replace-slide"; at: number; like: number }
  | { op: "swap"; at: number; like: number }
  | { op: "move"; at: number; target: number; place: "before" | "after" | "inside" }
  | { op: "text"; at: number; text: string }
  | { op: "texts"; at: number; texts: string[] }
  | { op: "inline-style"; at: number; props: StyleProps }
  | { op: "rule-style"; sheet: number | string; path: number[]; selector: string; props: StyleProps }
  | { op: "add-rule"; sheet: number | null; selector: string; props: StyleProps; media?: string }
  | { op: "copy"; at: number; target: number; place: Place }
  | { op: "wrap"; at: number; last: number; props: StyleProps }
  | { op: "unwrap"; at: number }
  | { op: "attr"; at: number; name: string; value: string | null }
  | { op: "insert"; at: number | null; place: Place; kind: InsertKind; src?: string; like?: InsertLike; props?: StyleProps };

export type Place = "before" | "after" | "inside";

/**
 * What Insert can put on a page: Figma's frame, rectangle, text and image,
 * and the pieces a prototype is made of, which can take the look of one
 * already on the page.
 */
export type InsertKind = "frame" | "rect" | "text" | "image" | "heading" | "button" | "link" | "input" | "divider" | "list";

export const INSERT_KINDS: readonly InsertKind[] = ["frame", "rect", "text", "image", "heading", "button", "link", "input", "divider", "list"];

/**
 * The look a new layer borrows from one on the page: its classes, and for a
 * heading its level. Classes rather than copied styles, so the new button
 * follows the page's stylesheet as the old one does.
 */
export interface InsertLike {
  cls?: string;
  tag?: string;
}

/**
 * Declarations to set, in order: a size is several at once (`width` and
 * `flex`, say), and they land together or not at all.
 */
export type StyleProps = Array<[string, string]>;

/**
 * For the two edits that put a whole element somewhere new: each stamp in
 * that element's subtree, old offset to new. The page re-stamps the subtree
 * from this instead of reloading. A list rather than one difference, because
 * a block moved to another depth is re-indented, and each of its lines moves
 * by a different amount.
 */
export type Relocation = Array<[number, number]>;

export type OpResult =
  | {
      ok: true;
      edits: TextEdit[];
      relocated?: Relocation;
      created?: number;
      slide?: NewSlide;
      replaced?: ReplacedSlide;
      swapped?: SwappedComponent;
    }
  | { ok: false; error: string };

/**
 * What the page needs to show a slide whose layout was replaced without
 * reloading: its new contents as the file now has them, the stamp of each
 * element in them in document order, and the class and label changes made
 * to its start tag (made one by one, so classes a deck's script toggles
 * survive). `placed` is how many of the slide's parts went into the new
 * layout's places, `added` how many had none and went at the end.
 */
/**
 * What a component swap did, for the page to show without reloading.
 *
 * "style": the component kept its contents and took the other's look, as
 * class and style changes on it and on its matching parts, each by the
 * element's stamp before the edit. Classes are added and taken away one by
 * one, so classes a page's script toggles survive; `style` is the new
 * inline style, null for none, and missing where it did not change.
 *
 * "replace": a copy of the other component took its place; `relocated` on
 * the result says where the copy's stamps landed.
 */
export type SwappedComponent =
  | { how: "style"; parts: Array<{ at: number; add: string[]; remove: string[]; style?: string | null }> }
  | { how: "replace" };

export interface ReplacedSlide {
  inner: string;
  stamps: number[];
  addClasses: string[];
  removeClasses: string[];
  layout: [string, string | null] | null;
  placed: number;
  added: number;
}

/**
 * What the page needs to build a new slide of its own, without being sent
 * markup: the slide's classes, and its heading's tag, classes and offset.
 * The slide itself starts at the result's `created`.
 */
export interface NewSlide {
  cls: string;
  /** The layout label the copy carries, as [attribute, value]: only on a copy. */
  layout?: [string, string] | null;
  heading: string;
  headingCls: string;
  headingAt: number;
}

/**
 * Elements that can sit among words without changing what the words are:
 * a link, emphasis, a code span. Text holding only these can be retyped
 * with the markup kept around it.
 */
const INLINE = new Set([
  "a", "abbr", "b", "bdi", "bdo", "br", "cite", "code", "data", "dfn", "em", "i", "kbd", "mark",
  "q", "s", "samp", "small", "span", "strong", "sub", "sup", "time", "u", "var", "wbr",
]);

/** Elements whose content is not markup, so not text a person edits here. */
const RAW_TEXT = new Set(["script", "style", "textarea", "title", "template", "xmp", "iframe", "noscript"]);

export function hashText(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 32);
}

function parseSource(source: string): Document {
  return parse(source, { sourceCodeLocationInfo: true });
}

function isElement(node: Node): node is Element {
  return "tagName" in node && typeof (node as Element).tagName === "string";
}

function childElement(node: Node, name: string): Element | null {
  const children = "childNodes" in node ? node.childNodes : [];
  for (const child of children) {
    if (isElement(child) && child.tagName === name) return child;
  }
  return null;
}

/**
 * Every element under `<body>` that the file actually contains, in tree
 * order. Not the body itself, and nothing in `<head>`: neither is something
 * a person selects on the page, and deleting either is not an edit.
 */
export function editableElements(doc: Document): Element[] {
  const html = childElement(doc, "html");
  const body = html && childElement(html, "body");
  if (!body) return [];

  const out: Element[] = [];
  const walk = (node: Element): void => {
    for (const child of node.childNodes) {
      if (!isElement(child)) continue;
      if (child.sourceCodeLocation?.startTag) out.push(child);
      // A <template>'s children live in its content fragment, which this
      // walk does not enter: they are not on the page until a script clones
      // them, and a clone carries no stamp worth trusting.
      walk(child);
    }
  };
  walk(body);
  return out;
}

/**
 * Every `<style>` element in the file, head and body. They are stamped too,
 * so the page can say which one holds a rule; they are never selectable.
 */
export function styleElements(doc: Document): Element[] {
  const out: Element[] = [];
  const walk = (node: Node): void => {
    const children = "childNodes" in node ? node.childNodes : [];
    for (const child of children) {
      if (!isElement(child)) continue;
      if (child.tagName === "style" && child.sourceCodeLocation?.startTag && child.sourceCodeLocation.endTag) {
        out.push(child);
      }
      walk(child);
    }
  };
  walk(doc);
  return out;
}

/** Where to put a script that must run before the page's own. */
function headInsertionPoint(doc: Document): number {
  const html = childElement(doc, "html");
  const head = html && childElement(html, "head");
  const headTag = head?.sourceCodeLocation?.startTag;
  if (headTag) return headTag.endOffset;
  const htmlTag = html?.sourceCodeLocation?.startTag;
  if (htmlTag) return htmlTag.endOffset;
  // After the doctype at the very least: anything before it puts the page
  // into quirks mode, which would change the layout being edited.
  for (const child of doc.childNodes) {
    if (child.nodeName === "#documentType" && child.sourceCodeLocation) {
      return child.sourceCodeLocation.endOffset;
    }
  }
  return 0;
}

/**
 * The page as the browser gets it in an edit session: the source with every
 * editable element stamped, and `inject` placed where it runs first.
 *
 * With `stamp` false only the injection is made, for a page whose preview no
 * longer matches its file: the script still has to run, to say why the page
 * cannot be edited, but no offset into a file that has moved on is worth
 * handing out.
 */
export function prepareForEditing(
  source: string,
  inject: string,
  options: { stamp?: boolean } = {},
): string {
  const doc = parseSource(source);
  const insertions: Array<{ at: number; text: string }> = [];

  if (options.stamp !== false) {
    const body = new Set(editableElements(doc));
    for (const element of [...body, ...styleElements(doc).filter((style) => !body.has(style))]) {
      const tag = element.sourceCodeLocation!.startTag!;
      // Straight after the tag name, ahead of the element's own attributes:
      // if the file somehow already carries this attribute, the browser keeps
      // the first one, which is this.
      insertions.push({
        at: tag.startOffset + 1 + element.tagName.length,
        text: ` ${STAMP_ATTR}="${tag.startOffset}"`,
      });
    }
  }
  insertions.push({ at: headInsertionPoint(doc), text: inject });

  // Stable on ties, so two insertions at one offset keep their order.
  insertions.sort((a, b) => a.at - b.at);
  let out = "";
  let cursor = 0;
  for (const insertion of insertions) {
    out += source.slice(cursor, insertion.at) + insertion.text;
    cursor = insertion.at;
  }
  return out + source.slice(cursor);
}

/** The element whose start tag begins at `offset`, if it is editable. */
/** An attribute value as it goes between double quotes. */
function attributeValue(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

/**
 * Sets, changes or takes away one attribute, touching nothing else in the
 * tag: an attribute already there is rewritten where it is, a new one goes
 * at the end of the opening tag.
 */
function attributeEdit(element: Element, source: string, name: string, value: string | null): TextEdit {
  const lower = name.toLowerCase();
  const at = element.sourceCodeLocation!.attrs?.[lower];
  const written = value === null ? "" : `${name}="${attributeValue(value)}"`;
  if (at) {
    if (value !== null) return { start: at.startOffset, end: at.endOffset, text: written };
    let start = at.startOffset;
    while (start > 0 && /[ \t]/.test(source[start - 1])) start--;
    return { start, end: at.endOffset, text: "" };
  }
  if (value === null) return { start: 0, end: 0, text: "" };
  let end = element.sourceCodeLocation!.startTag!.endOffset - 1;
  if (source[end - 1] === "/") end--;
  while (end > 0 && /\s/.test(source[end - 1])) end--;
  return { start: end, end, text: " " + written };
}

/** The markup of the element a stamp names, as the file has it, or null. */
export function elementSource(source: string, at: number): string | null {
  const element = elementAt(parseSource(source), at);
  if (!element) return null;
  const [start, end] = rangeOf(element, source);
  return source.slice(start, end);
}

/**
 * JSON files a page's scripts name in a string (`fetch("plans.json")`), as
 * written: resolved by the caller, against the page, as fetch does.
 */
export function jsonNamed(text: string, ranges: Array<[number, number]>): string[] {
  const out: string[] = [];
  for (const [start, end] of ranges) {
    const pattern = /["'`]([^"'`\s<>]{1,200}\.json)(?:\?[^"'`\s]*)?["'`]/g;
    for (const m of text.slice(start, end).matchAll(pattern)) if (!out.includes(m[1])) out.push(m[1]);
  }
  return out.slice(0, 10);
}

/** A path named in a page, resolved against another file's path. */
export function resolveBeside(href: string, path: string): string | null {
  return resolveLinked(href, path);
}

export function elementAt(doc: Document, offset: number): Element | null {
  for (const element of editableElements(doc)) {
    if (element.sourceCodeLocation!.startTag!.startOffset === offset) return element;
  }
  return null;
}

/**
 * The range to remove for an element, taking its whole line with it when it
 * has a line to itself, so a deleted element does not leave a line of
 * indentation behind.
 */
export function deletionRange(source: string, start: number, end: number): [number, number] {
  let from = start;
  while (from > 0 && (source[from - 1] === " " || source[from - 1] === "\t")) from--;
  let to = end;
  while (to < source.length && (source[to] === " " || source[to] === "\t")) to++;

  const ownsLineStart = from === 0 || source[from - 1] === "\n";
  const ownsLineEnd = to === source.length || source[to] === "\n" || source[to] === "\r";
  if (!ownsLineStart || !ownsLineEnd) return [start, end];

  if (source[to] === "\r") to++;
  if (source[to] === "\n") to++;
  return [from, to];
}

function quoteAttribute(value: string): string {
  // Keep the value readable: a value with double quotes in it (a font name)
  // goes in single quotes rather than being turned into &quot;s.
  if (value.includes('"') && !value.includes("'")) return `'${value}'`;
  return `"${value.replace(/"/g, "&quot;")}"`;
}

/** The text edit that sets properties in an element's style attribute. */
function inlineStyleEdit(element: Element, source: string, props: StyleProps): TextEdit {
  const location = element.sourceCodeLocation!;
  const tag = location.startTag!;
  const existing = location.attrs?.style;
  const current = element.attrs.find((attr) => attr.name === "style");
  const next = props.reduce(
    (style, [prop, value]) => setInlineDeclaration(style, prop, value),
    current?.value ?? "",
  );

  if (existing && current) {
    if (!next.trim()) {
      // Everything in it was taken out: the attribute goes too.
      let from = existing.startOffset;
      while (from > tag.startOffset && /\s/.test(source[from - 1])) from--;
      return { start: from, end: existing.endOffset, text: "" };
    }
    return { start: existing.startOffset, end: existing.endOffset, text: `style=${quoteAttribute(next)}` };
  }
  if (!next.trim()) return { start: tag.endOffset, end: tag.endOffset, text: "" };

  // No style attribute yet: one goes at the end of the start tag, before
  // its `>` or a self-closing `/>`.
  let at = tag.endOffset - 1;
  if (source[at - 1] === "/") at--;
  while (at > tag.startOffset && /\s/.test(source[at - 1])) at--;
  return { start: at, end: at, text: ` style=${quoteAttribute(next)}` };
}

/**
 * Where an element is in the source. An element closed by implication
 * (`<p>one<p>two`) ends where the next tag begins, so it owns the newline and
 * indentation before that tag; those are the file's formatting, not the
 * element, and are left out.
 */
function rangeOf(element: Element, source: string): [number, number] {
  const location = element.sourceCodeLocation!;
  let end = location.endOffset;
  if (!location.endTag) {
    while (end > location.startTag!.endOffset && /\s/.test(source[end - 1])) end--;
  }
  return [location.startOffset, end];
}

/** An element's line, when it has one to itself. */
interface OwnLine {
  /** Where the line starts and where the next one does. */
  lineStart: number;
  lineEnd: number;
  indent: string;
  newline: string;
}

function ownLine(source: string, start: number, end: number): OwnLine | null {
  let from = start;
  while (from > 0 && (source[from - 1] === " " || source[from - 1] === "\t")) from--;
  if (from > 0 && source[from - 1] !== "\n") return null;
  let rest = end;
  while (rest < source.length && (source[rest] === " " || source[rest] === "\t")) rest++;
  if (rest < source.length && source[rest] !== "\n" && source[rest] !== "\r") return null;
  const [, to] = deletionRange(source, start, end);
  const newline = source.slice(end).match(/^[ \t]*(\r?\n)/)?.[1] ?? (source.includes("\r\n") ? "\r\n" : "\n");
  return { lineStart: from, lineEnd: to, indent: source.slice(from, start), newline };
}

/**
 * An element's text placed at `at` in the line form its neighbour uses, or
 * inline. `prefix` is what comes before the element's own first character.
 */
function placed(
  source: string,
  text: string,
  at: number,
  line: OwnLine | null,
): { at: number; text: string; prefix: number } {
  if (!line) return { at, text, prefix: 0 };
  // A line the file does not end with a newline: the newline goes first.
  if (at === source.length && !source.endsWith("\n")) {
    return { at, text: line.newline + line.indent + text, prefix: line.newline.length + line.indent.length };
  }
  return { at, text: line.indent + text + line.newline, prefix: line.indent.length };
}

/** Re-indents an element's inner lines for a new depth. */
function reindent(text: string, from: string, to: string): string {
  if (from === to || !from) return text;
  return text.split("\n" + from).join("\n" + to);
}

/**
 * Where each stamp in `[start, end)` lands when that text is placed at `to`
 * in the new file, with its inner lines re-indented from `fromIndent` to
 * `toIndent`.
 */
function relocate(
  doc: Document,
  source: string,
  start: number,
  end: number,
  to: number,
  fromIndent = "",
  toIndent = "",
): Relocation {
  const marker = "\n" + fromIndent;
  const step = fromIndent && fromIndent !== toIndent ? toIndent.length - fromIndent.length : 0;
  const out: Relocation = [];
  for (const element of editableElements(doc)) {
    const at = element.sourceCodeLocation!.startTag!.startOffset;
    if (at < start || at >= end) continue;
    const local = at - start;
    const lines = step ? source.slice(start, at).split(marker).length - 1 : 0;
    out.push([at, to + local + lines * step]);
  }
  return out;
}

/**
 * A run of lines with an indentation step added to, or taken off, each
 * non-blank one, and where any offset in it ends up.
 */
function shiftLines(text: string, step: string, add: boolean): { text: string; map: (local: number) => number } {
  const lines = text.split("\n");
  const starts: number[] = [];
  const deltas: number[] = [];
  let out = "";
  let at = 0;
  let delta = 0;
  lines.forEach((line, i) => {
    starts.push(at);
    let next = line;
    if (add && line.trim()) next = step + line;
    else if (!add && line.startsWith(step)) next = line.slice(step.length);
    delta += next.length - line.length;
    deltas.push(delta);
    out += next + (i < lines.length - 1 ? "\n" : "");
    at += line.length + 1;
  });
  const map = (local: number): number => {
    let i = starts.length - 1;
    while (i > 0 && starts[i] > local) i--;
    return local + deltas[i];
  };
  return { text: out, map };
}

/** One step of indentation in the file's own style. */
function stepOf(indent: string): string {
  return indent.includes("\t") ? "\t" : "  ";
}

/** A style attribute for new markup, or nothing. */
function styleAttribute(props: StyleProps): string {
  const style = props.filter(([, v]) => v !== "").map(([p, v]) => `${p}: ${v}`).join("; ");
  return style ? ` style=${quoteAttribute(style)}` : "";
}

/** A class attribute for new markup, or nothing. */
function classAttribute(cls: string | undefined): string {
  return cls ? ` class=${quoteAttribute(cls)}` : "";
}

/**
 * Declarations for new markup: the kind's own, with any the request brings
 * (a size drawn on the page) taking the place of the same property. A drawn
 * height on a frame replaces its minimum height as well.
 */
function mergedProps(base: StyleProps, extra: StyleProps | undefined): StyleProps {
  if (!extra?.length) return base;
  const names = new Set(extra.map(([p]) => p));
  if (names.has("height")) names.add("min-height");
  return [...base.filter(([p]) => !names.has(p)), ...extra];
}

/** The markup Insert writes for each kind. */
export function insertMarkup(
  kind: InsertKind,
  options: { src?: string; like?: InsertLike; props?: StyleProps } = {},
): string {
  const cls = classAttribute(options.like?.cls);
  const props = options.props;
  switch (kind) {
    case "frame":
      return `<div${styleAttribute(mergedProps([
        ["display", "flex"],
        ["flex-direction", "column"],
        ["gap", "8px"],
        ["padding", "16px"],
        ["min-height", "80px"],
        ["background-color", "#ffffff"],
      ], props))}></div>`;
    case "rect":
      return `<div${styleAttribute(mergedProps([["width", "100px"], ["height", "100px"], ["background-color", "#d9d9d9"]], props))}></div>`;
    case "text":
      return "<p>Text</p>";
    case "image":
      return `<img src=${quoteAttribute(options.src ?? "")} alt=""${styleAttribute(mergedProps([["width", "240px"], ["height", "auto"]], props))}>`;
    case "heading": {
      const tag = /^h[1-6]$/.test(options.like?.tag ?? "") ? options.like!.tag! : "h2";
      return `<${tag}${cls}>Heading</${tag}>`;
    }
    case "button":
      return `<button type="button"${cls}>Button</button>`;
    case "link":
      return `<a href="#"${cls}>Link</a>`;
    case "input":
      return `<input${cls} placeholder="Placeholder">`;
    case "divider":
      return `<hr${cls}>`;
    case "list":
      return `<ul${cls}><li>Item</li><li>Item</li><li>Item</li></ul>`;
  }
}

/**
 * Where new markup goes inside an element: on a line of its own above the
 * closing tag, one step in, when the element spans lines; just before the
 * closing tag otherwise. Null for an element nothing can go inside.
 */
function insideSpot(source: string, target: Element): { at: number; indent: string | null; newline: string } | null {
  const close = target.sourceCodeLocation?.endTag;
  if (!close || RAW_TEXT.has(target.tagName)) return null;
  let lineStart = close.startOffset;
  while (lineStart > 0 && /[ \t]/.test(source[lineStart - 1])) lineStart--;
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const spans =
    source.slice(target.sourceCodeLocation!.startTag!.endOffset, close.startOffset).includes("\n") &&
    (lineStart === 0 || source[lineStart - 1] === "\n");
  if (!spans) return { at: close.startOffset, indent: null, newline };
  const closeIndent = source.slice(lineStart, close.startOffset);
  return { at: lineStart, indent: closeIndent + stepOf(closeIndent), newline };
}

/**
 * Where a piece of markup goes beside or inside a target: the insertion and
 * how much comes before the piece's own first character. `text` is the
 * piece, `fromIndent` the indentation its inner lines have now.
 */
function placeBeside(
  source: string,
  target: Element,
  place: Place,
  text: string,
  fromIndent: string,
): { edit: TextEdit; prefix: number; indents: [string, string] } | null {
  if (place === "inside") {
    const spot = insideSpot(source, target);
    if (!spot) return null;
    if (spot.indent === null) return { edit: { start: spot.at, end: spot.at, text }, prefix: 0, indents: ["", ""] };
    const indents: [string, string] = fromIndent ? [fromIndent, spot.indent] : ["", ""];
    return {
      edit: { start: spot.at, end: spot.at, text: spot.indent + reindent(text, indents[0], indents[1]) + spot.newline },
      prefix: spot.indent.length,
      indents,
    };
  }
  const [targetStart, targetEnd] = rangeOf(target, source);
  const targetLine = ownLine(source, targetStart, targetEnd);
  const indents: [string, string] = fromIndent && targetLine ? [fromIndent, targetLine.indent] : ["", ""];
  const at = targetLine
    ? place === "before" ? targetLine.lineStart : targetLine.lineEnd
    : place === "before" ? targetStart : targetEnd;
  const put = placed(source, reindent(text, indents[0], indents[1]), at, targetLine);
  return { edit: { start: put.at, end: put.at, text: put.text }, prefix: put.prefix, indents };
}

/**
 * Classes a deck switches on and off to say which slide is up. Never copied
 * onto a new slide, which would otherwise arrive already "showing" beside
 * the one that is.
 */
const SLIDE_STATE = new Set([
  "active", "current", "present", "past", "future", "visible", "show", "shown",
  "selected", "is-active", "is-current", "is-visible", "on",
]);

/**
 * Attributes a deck writes to say which layout a slide is, read in this
 * order. Insert names and groups slides by it, and a slide copied from
 * another keeps it, so the copy is still one of that layout.
 */
export const SLIDE_LAYOUT_ATTRS = ["data-layout", "data-template", "data-slide-layout"];

/** The attribute a page puts on the hidden element that holds its slide library. */
export const SLIDE_LIBRARY_ATTR = "data-slide-library";

function attrOf(element: Element, name: string): string | undefined {
  return element.attrs.find((attr) => attr.name === name)?.value;
}

/** The layout label a slide carries, as [attribute, value], or null. */
function layoutOf(element: Element): [string, string] | null {
  for (const name of SLIDE_LAYOUT_ATTRS) {
    const value = attrOf(element, name)?.trim();
    if (value) return [name, value];
  }
  return null;
}

/** Whether this is one of the layouts in a page's slide library. */
function inLibrary(element: Element): boolean {
  const parent = element.parentNode;
  return !!parent && isElement(parent) && attrOf(parent, SLIDE_LIBRARY_ATTR) !== undefined;
}

function classesOf(element: Element): string[] {
  const value = element.attrs.find((attr) => attr.name === "class")?.value ?? "";
  return value.split(/\s+/).filter(Boolean);
}

function firstHeading(node: Element): Element | null {
  for (const child of node.childNodes) {
    if (!isElement(child) || RAW_TEXT.has(child.tagName)) continue;
    if (/^h[1-6]$/.test(child.tagName)) return child;
    const found = firstHeading(child);
    if (found) return found;
  }
  return null;
}

/**
 * An empty slide after the given one, holding a placeholder heading.
 *
 * It takes the slide's tag and the classes every slide of that tag beside
 * it shares, so the deck's stylesheet styles it like the rest and a class
 * only the first slide carries -- the one marking it as showing -- stays
 * off. No id, no inline style, no `hidden`: those are one slide's own, and
 * a copied id would give two slides the same name. The heading is the
 * slide's first heading's level and classes, or an `h2`.
 */
function newSlide(source: string, element: Element, doc: Document, like?: Element): OpResult {
  if (RAW_TEXT.has(element.tagName) || !element.sourceCodeLocation?.endTag) {
    return { ok: false, error: "That isn't a slide a new one can be modelled on." };
  }
  const parent = element.parentNode;
  const siblings = parent && "childNodes" in parent
    ? parent.childNodes.filter((n): n is Element => isElement(n) && n.tagName === element.tagName)
    : [element];
  const shared = siblings.reduce(
    (common, sibling) => common.filter((c) => classesOf(sibling).includes(c)),
    classesOf(element),
  );
  const cls = shared.filter((c) => !SLIDE_STATE.has(c.toLowerCase())).join(" ");

  const [start, end] = rangeOf(element, source);
  const line = ownLine(source, start, end);
  if (like) return slideLike(source, element, doc, like, shared);
  const open = `<${element.tagName}${classAttribute(cls)}>`;

  const head = firstHeading(element);
  const heading = head?.tagName ?? "h2";
  const headingCls = head ? classesOf(head).join(" ") : "";

  const headingMarkup = `<${heading}${classAttribute(headingCls)}>New slide</${heading}>`;
  const close = `</${element.tagName}>`;

  let markup: string;
  let headingOffset: number;
  if (line) {
    // Indented the way the slide's own first line inside is, where it has one.
    const innerStart = element.sourceCodeLocation.startTag!.endOffset;
    const inner = source.slice(innerStart, element.sourceCodeLocation.endTag.startOffset).match(/\n([ \t]*)\S/);
    const indent = inner && inner[1].length > line.indent.length ? inner[1] : line.indent + stepOf(line.indent);
    const lead = open + line.newline + indent;
    markup = lead + headingMarkup + line.newline + line.indent + close;
    headingOffset = lead.length;
  } else {
    markup = open + headingMarkup + close;
    headingOffset = open.length;
  }

  const put = placeBeside(source, element, "after", markup, "");
  if (!put) return { ok: false, error: "A new slide can't go there." };
  const created = put.edit.start + put.prefix;
  return {
    ok: true,
    edits: [put.edit],
    created,
    slide: { cls, heading, headingCls, headingAt: created + headingOffset },
  };
}

/**
 * A slide after the given one, laid out like another: a slide of the same
 * deck, or a layout from the page's slide library (a direct child of the
 * element marked `data-slide-library`). That slide's contents as they are
 * in the file, words included, go inside the start tag a new slide gets:
 * the deck's shared classes, nothing of one slide's own, and the layout
 * label (`data-layout` and its kin) so the copy is still that layout.
 *
 * A library layout is a layout and not a slide, so its classes come too,
 * less any that say a slide is showing: `two-col` on a template is how
 * that layout is styled. Its tag need not be the deck's; the new slide is
 * always the deck's tag.
 *
 * The contents are copied character for character, so their indentation
 * is the file's already; `relocated` says where each copied element now
 * starts, for the page to re-stamp its copy rather than reload.
 */
function slideLike(source: string, element: Element, doc: Document, like: Element, shared: string[]): OpResult {
  const loc = like.sourceCodeLocation;
  const library = inLibrary(like);
  const sibling = like.tagName === element.tagName && like.parentNode === element.parentNode;
  if (!(sibling || library) || !loc?.startTag || !loc.endTag) {
    return { ok: false, error: "That isn't a slide of this deck or of its library." };
  }
  const classes = library ? shared.concat(classesOf(like).filter((c) => !shared.includes(c))) : shared;
  const cls = classes.filter((c) => !SLIDE_STATE.has(c.toLowerCase())).join(" ");
  const layout = layoutOf(like);
  const open = `<${element.tagName}${classAttribute(cls)}${layout ? ` ${layout[0]}=${quoteAttribute(layout[1])}` : ""}>`;
  const innerStart = loc.startTag.endOffset;
  const innerEnd = loc.endTag.startOffset;
  const markup = open + source.slice(innerStart, innerEnd) + `</${element.tagName}>`;
  const put = placeBeside(source, element, "after", markup, "");
  if (!put) return { ok: false, error: "A new slide can't go there." };
  const created = put.edit.start + put.prefix;
  const inner = created + open.length;
  const head = firstHeading(like);
  const headAt = head?.sourceCodeLocation?.startOffset;
  return {
    ok: true,
    edits: [put.edit],
    created,
    relocated: relocate(doc, source, innerStart, innerEnd, inner),
    slide: {
      cls,
      layout,
      heading: head?.tagName ?? "",
      headingCls: head ? classesOf(head).join(" ") : "",
      headingAt: headAt === undefined ? -1 : inner + (headAt - innerStart),
    },
  };
}

/**
 * One run of words (or a picture) on a slide, as replace-slide moves it:
 * `inner` is what fills a place in the new layout, `outer` the whole thing
 * as written, and `kind` what sort of place it fits.
 */
interface SlidePart {
  kind: "heading" | "text" | "list" | "quote" | "block";
  /** A paragraph, heading or quote of its own, rather than loose words. */
  element: boolean;
  tag: string;
  inner: [number, number];
  outer: [number, number];
  /** The slide's header, footer or aside it sits in, or "body". */
  region: string;
  /** Its first class, for an element: a stat tile goes to a stat tile first. */
  cls: string;
  /** The card it is part of: the nearest classed element holding it below the slide's own columns, or null. */
  box: [number, number] | null;
}

/** Parts of a slide that are its own region: a title band, a source line, a side note. */
const REGIONS = new Set(["header", "footer", "aside"]);

const PART_KIND: Record<string, SlidePart["kind"]> = {
  h1: "heading", h2: "heading", h3: "heading", h4: "heading", h5: "heading", h6: "heading",
  p: "text", ul: "list", ol: "list", dl: "list", blockquote: "quote",
  img: "block", figure: "block", picture: "block", svg: "block", video: "block", audio: "block",
  table: "block", pre: "block", iframe: "block", canvas: "block", object: "block",
};
const WORDS = new Set<SlidePart["kind"]>(["heading", "text", "quote"]);

/**
 * A slide's parts in reading order. A container (a column, a card) is
 * looked inside; a paragraph, heading, list, quote or picture is one part;
 * words outside any of those, or in an inline element (a link, a span), are
 * a part of loose text.
 */
function slideParts(node: Element, source: string): SlidePart[] {
  const out: SlidePart[] = [];
  const walk = (parent: Element, region: string, box: [number, number] | null): void => {
    for (const child of parent.childNodes) {
      const loc = child.sourceCodeLocation;
      if (!loc) continue;
      if (child.nodeName === "#text") {
        const text = source.slice(loc.startOffset, loc.endOffset);
        const lead = text.length - text.trimStart().length;
        const words = text.trim();
        if (!words) continue;
        const start = loc.startOffset + lead;
        out.push({ kind: "text", element: false, tag: "", inner: [start, start + words.length], outer: [start, start + words.length], region, cls: "", box });
        continue;
      }
      if (!isElement(child) || RAW_TEXT.has(child.tagName) || !child.sourceCodeLocation?.startTag) continue;
      const tag = child.tagName;
      const el = child.sourceCodeLocation;
      const outer: [number, number] = [el.startOffset, el.endOffset];
      const kind = PART_KIND[tag];
      const inner: [number, number] = el.endTag ? [el.startTag!.endOffset, el.endTag.startOffset] : outer;
      const within = region === "body" && REGIONS.has(tag) ? tag : region;
      const cls = classesOf(child)[0] ?? "";
      if (kind) {
        out.push({ kind, element: true, tag, inner, outer, region, cls, box });
      } else if (INLINE.has(tag)) {
        out.push({ kind: "text", element: false, tag, inner: outer, outer, region, cls, box });
      } else if (el.endTag && wordsOnly(child, source)) {
        // A container of words and inline marks only (a footer's source
        // line, a stat tile's figure and caption) is one place, kept whole.
        out.push({ kind: "text", element: true, tag, inner, outer, region: within, cls, box });
      } else {
        // A card: a classed element inside one of the slide's columns, not
        // a column itself (the slide's body, its header).
        const card = cls && parent !== node && !REGIONS.has(parent.tagName) && !REGIONS.has(tag);
        walk(child, within, card ? outer : box);
      }
    }
  };
  walk(node, "body", null);
  return out;
}

/**
 * Whether an element holds words and plain inline marks and nothing else,
 * and some words. A classed mark (a badge, a chip) is a part of its own,
 * so what holds one is looked inside instead.
 */
function wordsOnly(node: Element, source: string): boolean {
  if (node.childNodes.some((c) => isElement(c) && INLINE.has(c.tagName) && classesOf(c).length)) return false;
  return inlineWords(node, source) === 1;
}

/** 1: inline marks and words, some of them; 0: inline marks, no words; -1: something else. */
function inlineWords(node: Element, source: string): number {
  let words = 0;
  for (const child of node.childNodes) {
    if (child.nodeName === "#text") {
      const loc = child.sourceCodeLocation;
      if (loc && source.slice(loc.startOffset, loc.endOffset).trim()) words = 1;
      continue;
    }
    if (!isElement(child)) continue;
    if (!INLINE.has(child.tagName)) return -1;
    const inside = inlineWords(child, source);
    if (inside < 0) return -1;
    if (inside > 0) words = 1;
  }
  return words;
}

/** The classes a layout adds to a deck's own: its library template's, less the shared and the showing ones. */
function layoutClasses(template: Element | null, shared: string[]): string[] {
  if (!template) return [];
  return classesOf(template).filter((c) => !shared.includes(c) && !SLIDE_STATE.has(c.toLowerCase()));
}

/** The library template for a layout label, if the page has one. */
function libraryTemplate(doc: Document, label: string): Element | null {
  let found: Element | null = null;
  const walk = (node: Node): void => {
    if (found || !("childNodes" in node)) return;
    for (const child of node.childNodes) {
      if (found || !isElement(child)) continue;
      if (inLibrary(child) && layoutOf(child)?.[1] === label) {
        found = child;
        return;
      }
      walk(child);
    }
  };
  walk(doc);
  return found;
}

/**
 * The slide on screen, laid out like another (a library layout or a slide
 * of the deck), keeping every word it had.
 *
 * The slide keeps its own start tag, so its id, its place in the deck and
 * whatever marks it as showing stay; only its layout's classes and label
 * change. Its contents become the layout's, with the slide's words put
 * into the layout's places: each heading, paragraph, list and quote into
 * the next place of the same kind, then any words still without a place
 * into a heading, paragraph or quote place left over. A slide built of
 * regions (header, body, footer, aside) keeps them: a part goes to the
 * same tag and class in its own region first (a stat tile to a stat
 * tile, the footer's source line to the footer), and a footer's or
 * aside's words go nowhere else. A tile or badge is a place only for its
 * own kind. What has no place at all is still kept, in the body after the
 * layout's last part there: a card none of whose words found a place as
 * the card, other words as a paragraph of body text, a list or a picture
 * as it was. A place the slide had nothing for keeps the layout's own
 * words, as a prompt.
 */
function replaceSlide(source: string, element: Element, doc: Document, like: Element, at: number): OpResult {
  const loc = element.sourceCodeLocation;
  const tpl = like.sourceCodeLocation;
  const library = inLibrary(like);
  const sibling = like.tagName === element.tagName && like.parentNode === element.parentNode;
  if (like === element) return { ok: false, error: "That is the slide on screen already." };
  if (!(sibling || library) || !loc?.startTag || !loc.endTag || !tpl?.startTag || !tpl.endTag) {
    return { ok: false, error: "That isn't a layout of this deck or of its library." };
  }

  // The words, and the layout's places for them. Each part looks for a
  // place of its kind in its own region (the header's heading for the
  // header's, the footer's source line for the footer's), then of its kind
  // anywhere it may go, then any place for words. A footer or aside place
  // takes only what was in a footer or aside: a source line is not where a
  // body's words belong, nor the other way round.
  const parts = slideParts(element, source);
  const all = slideParts(like, source);
  // A tile, a card's caption or a badge (a classed container of words, or
  // a classed inline mark) is a place only for one of its own kind; a
  // paragraph or a heading poured into a stat tile would lose the tile.
  const places = all.filter((p) => (p.element && p.kind !== "block") || (p.tag && p.cls));
  const strict = (p: SlidePart): boolean => !PART_KIND[p.tag] && !REGIONS.has(p.tag);
  const side = (r: string): boolean => r === "footer" || r === "aside";
  const may = (place: SlidePart, part: SlidePart): boolean => place.region === part.region || (!side(place.region) && !side(part.region));
  const filled = new Map<SlidePart, SlidePart>();
  let left = parts.filter((p) => p.kind !== "block");
  const blocks = parts.filter((p) => p.kind === "block");
  const pass = (fits: (place: SlidePart, part: SlidePart) => boolean): void => {
    left = left.filter((part) => {
      const place = places.find((p) => !filled.has(p) && fits(p, part));
      if (place) filled.set(place, part);
      return !place;
    });
  };
  pass((p, part) => !!part.tag && p.kind === part.kind && p.region === part.region && p.tag === part.tag && p.cls === part.cls);
  pass((p, part) => !strict(p) && p.kind === part.kind && p.region === part.region);
  pass((p, part) => !strict(p) && p.kind === part.kind && may(p, part));
  pass((p, part) => !strict(p) && WORDS.has(part.kind) && WORDS.has(p.kind) && may(p, part));
  // What has no place, in the slide's order; a card none of whose words
  // found a place is kept whole, rather than taken apart into paragraphs.
  const unplaced = new Set(left.concat(blocks));
  const added: SlidePart[] = [];
  const kept = new Set<string>();
  for (const part of [...unplaced].sort((a, b) => a.outer[0] - b.outer[0])) {
    const box = part.box;
    if (box && parts.every((p) => !p.box || p.box[0] < box[0] || p.box[1] > box[1] || unplaced.has(p))) {
      // The outermost such card, once.
      const whole = parts
        .map((p) => p.box)
        .filter((b): b is [number, number] => !!b && b[0] <= box[0] && b[1] >= box[1])
        .filter((b) => parts.every((p) => !p.box || p.box[0] < b[0] || p.box[1] > b[1] || unplaced.has(p)))
        .sort((a, b) => a[0] - b[0])[0];
      const key = whole.join(":");
      if (!kept.has(key)) {
        kept.add(key);
        added.push({ kind: "block", element: true, tag: "", inner: whole, outer: whole, region: part.region, cls: "", box: null });
      }
      continue;
    }
    added.push(part);
  }

  const innerStart = tpl.startTag.endOffset;
  const innerEnd = tpl.endTag.startOffset;
  let inner = source.slice(innerStart, innerEnd);
  const splices: Array<{ start: number; end: number; text: string }> = [...filled.entries()].map(([place, part]) => ({
    start: place.inner[0],
    end: place.inner[1],
    text: source.slice(part.inner[0], part.inner[1]),
  }));
  if (added.length) {
    // Kept in the body, after the layout's last part there: inside its
    // content column, not after its footer, where a grid of named areas
    // would put it somewhere of its own. A layout with no body part takes
    // them at its end, as before.
    const anchor = all.filter((p) => p.region === "body").pop();
    const at = anchor ? anchor.outer[1] : innerStart + inner.trimEnd().length;
    const lineStart = source.lastIndexOf("\n", (anchor ? anchor.outer[0] : at) - 1) + 1;
    const lineEnd = source.indexOf("\n", at);
    const endsLine = !source.slice(at, lineEnd < 0 ? source.length : lineEnd).trim();
    const indent = anchor
      ? source.slice(lineStart, anchor.outer[0]).match(/^[ \t]*/)![0]
      : inner.match(/\n([ \t]*)\S/)?.[1];
    const extra = added
      .map((part) => {
        if (part.kind === "list" || part.kind === "block" || (part.element && part.tag === "p")) {
          return source.slice(part.outer[0], part.outer[1]);
        }
        // A tile or card of words keeps its own element; a heading, or a
        // footer's or aside's words, become a paragraph of body text.
        if (part.element && part.kind === "text" && !REGIONS.has(part.tag)) return source.slice(part.outer[0], part.outer[1]);
        return `<p>${source.slice(part.inner[0], part.inner[1])}</p>`;
      })
      .map((text) => (endsLine && indent !== undefined ? "\n" + indent + text : text))
      .join("");
    splices.push({ start: at, end: at, text: extra });
  }
  for (const cut of splices.sort((a, b) => b.start - a.start || b.end - a.end)) {
    inner = inner.slice(0, cut.start - innerStart) + cut.text + inner.slice(cut.end - innerStart);
  }

  // The start tag: the old layout's classes out, the new one's in, the label changed.
  const parent = element.parentNode;
  const siblings = parent && "childNodes" in parent
    ? parent.childNodes.filter((n): n is Element => isElement(n) && n.tagName === element.tagName)
    : [element];
  const shared = siblings.reduce((common, s) => common.filter((c) => classesOf(s).includes(c)), classesOf(element));
  const oldLabel = layoutOf(element);
  const oldExtra = layoutClasses(oldLabel ? libraryTemplate(doc, oldLabel[1]) : null, shared);
  const newExtra = library ? layoutClasses(like, shared) : classesOf(like).filter((c) => !shared.includes(c) && !SLIDE_STATE.has(c.toLowerCase()));
  const had = classesOf(element);
  const removeClasses = oldExtra.filter((c) => !newExtra.includes(c) && had.includes(c));
  const addClasses = newExtra.filter((c) => !had.includes(c));
  const edits: TextEdit[] = [];
  if (removeClasses.length || addClasses.length) {
    const next = had.filter((c) => !removeClasses.includes(c)).concat(addClasses);
    edits.push(attributeEdit(element, source, "class", next.length ? next.join(" ") : null));
  }
  const newLabel = layoutOf(like);
  let layout: [string, string | null] | null = null;
  if (newLabel && oldLabel?.[1] !== newLabel[1]) layout = [oldLabel ? oldLabel[0] : newLabel[0], newLabel[1]];
  else if (!newLabel && oldLabel) layout = [oldLabel[0], null];
  if (layout) {
    const edit = attributeEdit(element, source, layout[0], layout[1]);
    // Two new attributes go at the same spot: one insertion, not two.
    const same = edits.find((e) => e.start === e.end && edit.start === edit.end && e.start === edit.start);
    if (same) same.text += edit.text;
    else if (edit.start !== edit.end || edit.text) edits.push(edit);
  }
  edits.push({ start: loc.startTag.endOffset, end: loc.endTag.startOffset, text: inner });

  // Where each element of the new contents starts, for the page to stamp its copy.
  const after = elementAt(parseSource(applyEdits(source, edits)), at);
  const stamps: number[] = [];
  const collect = (node: Element): void => {
    for (const child of node.childNodes) {
      if (!isElement(child)) continue;
      const start = child.sourceCodeLocation?.startTag?.startOffset;
      if (start !== undefined) stamps.push(start);
      collect(child);
    }
  };
  if (after) collect(after);

  return {
    ok: true,
    edits,
    replaced: { inner, stamps, addClasses, removeClasses, layout, placed: filled.size, added: added.length },
  };
}

/** Text as it may be written between tags. */
/**
 * The element children of a node as the file writes them: one the parser
 * made up (a table's <tbody>, when the file has none) is looked through to
 * the children it holds.
 */
function elementKids(node: Element): Element[] {
  const out: Element[] = [];
  for (const n of node.childNodes) {
    if (!isElement(n)) continue;
    if (n.sourceCodeLocation?.startTag) out.push(n);
    else out.push(...elementKids(n));
  }
  return out;
}

/**
 * Pairs each part of a component with the part of another in the same
 * place: the same tag, the same count among its same-tag siblings, and so
 * on down. A part with no counterpart at that count takes the last of its
 * tag there, so the tenth row of a table looks like the other table's last
 * row; a part with none of its tag at all is left as it is.
 */
function pairParts(a: Element, b: Element, out: Array<[Element, Element]>): void {
  out.push([a, b]);
  if (RAW_TEXT.has(a.tagName)) return;
  const theirs = new Map<string, Element[]>();
  for (const kid of elementKids(b)) {
    const list = theirs.get(kid.tagName) ?? [];
    list.push(kid);
    theirs.set(kid.tagName, list);
  }
  const seen = new Map<string, number>();
  for (const kid of elementKids(a)) {
    const i = seen.get(kid.tagName) ?? 0;
    seen.set(kid.tagName, i + 1);
    const list = theirs.get(kid.tagName);
    if (list) pairParts(kid, list[Math.min(i, list.length - 1)], out);
  }
}

/**
 * One component swapped for another from Insert. Of the same tag, it keeps
 * its contents and takes the other's look: the classes and inline style of
 * it and of each matching part. Of another tag, a copy of the other goes
 * in its place, re-indented to its depth.
 */
function swapComponent(source: string, element: Element, like: Element, doc: Document): OpResult {
  const [start, end] = rangeOf(element, source);
  const [likeStart, likeEnd] = rangeOf(like, source);
  if (like === element) return { ok: false, error: "That is the one selected." };
  if ((likeStart >= start && likeStart < end) || (start >= likeStart && start < likeEnd)) {
    return { ok: false, error: "A component can't be swapped for one inside it, or one it is inside." };
  }

  if (like.tagName === element.tagName) {
    const pairs: Array<[Element, Element]> = [];
    pairParts(element, like, pairs);
    const edits: TextEdit[] = [];
    const parts: Array<{ at: number; add: string[]; remove: string[]; style?: string | null }> = [];
    for (const [mine, theirs] of pairs) {
      const have = classesOf(mine);
      const want = classesOf(theirs);
      const add = want.filter((c) => !have.includes(c));
      const remove = have.filter((c) => !want.includes(c));
      const myStyle = attrOf(mine, "style") ?? null;
      const theirStyle = attrOf(theirs, "style") ?? null;
      if (!add.length && !remove.length && myStyle === theirStyle) continue;
      const part: { at: number; add: string[]; remove: string[]; style?: string | null } = { at: mine.sourceCodeLocation!.startOffset, add, remove };
      if (add.length || remove.length) edits.push(attributeEdit(mine, source, "class", want.length ? want.join(" ") : null));
      if (myStyle !== theirStyle) {
        edits.push(attributeEdit(mine, source, "style", theirStyle));
        part.style = theirStyle;
      }
      parts.push(part);
    }
    if (!parts.length) return { ok: false, error: "It looks like that one already." };
    return { ok: true, edits, swapped: { how: "style", parts } };
  }

  const mine = ownLine(source, start, end);
  const theirs = ownLine(source, likeStart, likeEnd);
  const from = theirs?.indent ?? "";
  const to = mine?.indent ?? "";
  const text = reindent(source.slice(likeStart, likeEnd), from, to);
  return {
    ok: true,
    edits: [{ start, end, text }],
    relocated: relocate(doc, source, likeStart, likeEnd, start, from, to),
    swapped: { how: "replace" },
  };
}

export function escapeText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\u00a0/g, "&nbsp;");
}

const GONE = "That element is not in the file any more. Reload the page to keep editing.";

/** Works out the edits for one request. */
export function planOp(source: string, request: EditRequest): OpResult {
  const doc = parseSource(source);

  if (request.op === "add-rule") {
    const sheets = styleElements(doc);
    const sheet =
      request.sheet === null
        ? sheets[sheets.length - 1]
        : sheets.find((style) => style.sourceCodeLocation!.startTag!.startOffset === request.sheet);
    if (sheet) {
      const from = sheet.sourceCodeLocation!.startTag!.endOffset;
      const to = sheet.sourceCodeLocation!.endTag!.startOffset;
      return { ok: true, edits: [addRule(source, from, to, request.selector, request.props, request.media)] };
    }
    if (request.sheet !== null) return { ok: false, error: GONE };
    // No <style> in the file yet: one goes at the end of the head.
    const html = childElement(doc, "html");
    const head = html && childElement(html, "head");
    const at = head?.sourceCodeLocation?.endTag?.startOffset ?? headInsertionPoint(doc);
    const css = addRule("\n", 0, 1, request.selector, request.props, request.media).text;
    return { ok: true, edits: [{ start: at, end: at, text: `<style>\n${css.replace(/^\n/, "")}</style>\n` }] };
  }

  if (request.op === "rule-style") {
    if (typeof request.sheet === "string") return { ok: false, error: "That rule is in another file." };
    const sheet = styleElements(doc).find(
      (style) => style.sourceCodeLocation!.startTag!.startOffset === request.sheet,
    );
    if (!sheet) return { ok: false, error: GONE };
    const from = sheet.sourceCodeLocation!.startTag!.endOffset;
    const to = sheet.sourceCodeLocation!.endTag!.startOffset;
    const rule = findRule(source, from, to, request.path, request.selector);
    if (!rule) {
      return {
        ok: false,
        error: `Couldn't find the rule for ${request.selector} in the file. Reload the page to keep editing.`,
      };
    }
    return { ok: true, edits: [setDeclarations(source, rule.blockStart, rule.blockEnd, request.props)] };
  }

  if (request.op === "insert") {
    const markup = insertMarkup(request.kind, request);
    let target: Element | null;
    let place = request.place;
    if (request.at === null) {
      // Nothing selected: at the end of the page's body.
      const html = childElement(doc, "html");
      target = html && childElement(html, "body");
      place = "inside";
      if (!target?.sourceCodeLocation?.endTag) {
        const at = source.length;
        const lead = source.endsWith("\n") ? "" : "\n";
        return { ok: true, edits: [{ start: at, end: at, text: lead + markup + "\n" }], created: at + lead.length };
      }
    } else {
      target = elementAt(doc, request.at);
    }
    if (!target) return { ok: false, error: GONE };
    const put = placeBeside(source, target, place, markup, "");
    if (!put) return { ok: false, error: "Nothing can go inside that element." };
    return { ok: true, edits: [put.edit], created: put.edit.start + put.prefix };
  }

  const element = elementAt(doc, request.at);
  if (!element) return { ok: false, error: GONE };
  const [start, end] = rangeOf(element, source);

  switch (request.op) {
    case "delete": {
      const [from, to] = deletionRange(source, start, end);
      return { ok: true, edits: [{ start: from, end: to, text: "" }] };
    }

    case "hide":
      return { ok: true, edits: [inlineStyleEdit(element, source, [["display", "none"]])] };

    case "attr":
      return { ok: true, edits: [attributeEdit(element, source, request.name, request.value)] };

    case "inline-style":
      return { ok: true, edits: [inlineStyleEdit(element, source, request.props)] };

    case "duplicate": {
      const line = ownLine(source, start, end);
      const copy = placed(source, source.slice(start, end), line ? line.lineEnd : end, line);
      return {
        ok: true,
        edits: [{ start: copy.at, end: copy.at, text: copy.text }],
        relocated: relocate(doc, source, start, end, copy.at + copy.prefix),
      };
    }

    case "replace-slide": {
      const like = elementAt(doc, request.like);
      if (!like) return { ok: false, error: GONE };
      return replaceSlide(source, element, doc, like, request.at);
    }

    case "swap": {
      const like = elementAt(doc, request.like);
      if (!like) return { ok: false, error: GONE };
      return swapComponent(source, element, like, doc);
    }

    case "slide": {
      if (request.like === undefined) return newSlide(source, element, doc);
      const like = elementAt(doc, request.like);
      if (!like) return { ok: false, error: GONE };
      return newSlide(source, element, doc, like);
    }

    case "move": {
      const target = elementAt(doc, request.target);
      if (!target) return { ok: false, error: GONE };
      const [targetStart, targetEnd] = rangeOf(target, source);
      if (targetStart >= start && targetStart < end) {
        return { ok: false, error: "An element can't be moved inside itself." };
      }

      const own = ownLine(source, start, end);
      const [removeFrom, removeTo] = own ? [own.lineStart, own.lineEnd] : [start, end];

      if (request.place === "inside") {
        const close = target.sourceCodeLocation!.endTag;
        if (!close || RAW_TEXT.has(target.tagName)) {
          return { ok: false, error: "Nothing can go inside that element." };
        }
        // On a line of its own above the closing tag when the element spans
        // lines, indented one step further than the tag; inline otherwise.
        let lineStart = close.startOffset;
        while (lineStart > 0 && /[ \t]/.test(source[lineStart - 1])) lineStart--;
        const spans =
          source.slice(target.sourceCodeLocation!.startTag!.endOffset, close.startOffset).includes("\n") &&
          (lineStart === 0 || source[lineStart - 1] === "\n");
        let at = close.startOffset;
        let text = source.slice(start, end);
        let prefix = 0;
        let indents: [string, string] = ["", ""];
        if (spans) {
          const closeIndent = source.slice(lineStart, close.startOffset);
          const indent = closeIndent + (closeIndent.includes("\t") ? "\t" : "  ");
          if (own) indents = [own.indent, indent];
          text = indent + reindent(text, indents[0], indents[1]) + (own?.newline ?? (source.includes("\r\n") ? "\r\n" : "\n"));
          at = lineStart;
          prefix = indent.length;
        }
        const shifted = at >= removeTo ? at - (removeTo - removeFrom) : at;
        return {
          ok: true,
          edits: [
            { start: removeFrom, end: removeTo, text: "" },
            { start: at, end: at, text },
          ],
          relocated: relocate(doc, source, start, end, shifted + prefix, indents[0], indents[1]),
        };
      }

      const targetLine = ownLine(source, targetStart, targetEnd);
      const indents: [string, string] = own && targetLine ? [own.indent, targetLine.indent] : ["", ""];
      const text = reindent(source.slice(start, end), indents[0], indents[1]);

      const at = targetLine
        ? request.place === "before" ? targetLine.lineStart : targetLine.lineEnd
        : request.place === "before" ? targetStart : targetEnd;
      const put = placed(source, text, at, targetLine);
      const shifted = put.at >= removeTo ? put.at - (removeTo - removeFrom) : put.at;
      return {
        ok: true,
        edits: [
          { start: removeFrom, end: removeTo, text: "" },
          { start: put.at, end: put.at, text: put.text },
        ],
        relocated: relocate(doc, source, start, end, shifted + put.prefix, indents[0], indents[1]),
      };
    }

    case "copy": {
      const target = elementAt(doc, request.target);
      if (!target) return { ok: false, error: GONE };
      const [targetStart] = rangeOf(target, source);
      if (request.place === "inside" && targetStart >= start && targetStart < end) {
        return { ok: false, error: "A layer can't be pasted inside itself." };
      }
      const own = ownLine(source, start, end);
      const put = placeBeside(source, target, request.place, source.slice(start, end), own?.indent ?? "");
      if (!put) return { ok: false, error: "Nothing can go inside that element." };
      return {
        ok: true,
        edits: [put.edit],
        relocated: relocate(doc, source, start, end, put.edit.start + put.prefix, put.indents[0], put.indents[1]),
      };
    }

    case "wrap": {
      const last = elementAt(doc, request.last);
      if (!last) return { ok: false, error: GONE };
      if (last.parentNode !== element.parentNode || last.sourceCodeLocation!.startOffset < start) {
        return { ok: false, error: "Only layers side by side in the same frame can be framed together." };
      }
      const [, lastEnd] = rangeOf(last, source);
      const open = `<div${styleAttribute(request.props)}>`;
      const firstLine = ownLine(source, start, end);
      const lastLine = ownLine(source, last.sourceCodeLocation!.startOffset, lastEnd);
      const inside = (at: number) => at >= start && at < lastEnd;
      if (firstLine && lastLine) {
        const from = firstLine.lineStart;
        const to = lastLine.lineEnd;
        const shifted = shiftLines(source.slice(from, to), stepOf(firstLine.indent), true);
        const head = firstLine.indent + open + firstLine.newline;
        const body = shifted.text.endsWith("\n") ? shifted.text : shifted.text + firstLine.newline;
        const text = head + body + firstLine.indent + "</div>" + (to === source.length && !source.endsWith("\n") ? "" : firstLine.newline);
        const relocated: Relocation = editableElements(doc)
          .map((el) => el.sourceCodeLocation!.startTag!.startOffset)
          .filter(inside)
          .map((at) => [at, from + head.length + shifted.map(at - from)]);
        return { ok: true, edits: [{ start: from, end: to, text }], relocated, created: from + firstLine.indent.length };
      }
      const relocated: Relocation = editableElements(doc)
        .map((el) => el.sourceCodeLocation!.startTag!.startOffset)
        .filter(inside)
        .map((at) => [at, at + open.length]);
      return {
        ok: true,
        edits: [{ start, end: lastEnd, text: open + source.slice(start, lastEnd) + "</div>" }],
        relocated,
        created: start,
      };
    }

    case "unwrap": {
      const location = element.sourceCodeLocation!;
      if (!location.endTag || RAW_TEXT.has(element.tagName)) {
        return { ok: false, error: "This layer has nothing inside it to keep." };
      }
      const contentStart = location.startTag!.endOffset;
      const contentEnd = location.endTag.startOffset;
      const inner = source.slice(contentStart, contentEnd);
      const own = ownLine(source, start, end);
      const inside = (at: number) => at >= contentStart && at < contentEnd;
      const lead = /^[ \t]*\r?\n/.exec(inner);
      if (own && lead) {
        const bodyStart = contentStart + lead[0].length;
        const body = source.slice(bodyStart, contentEnd).replace(/\r?\n[ \t]*$/, "");
        const firstIndent = /^[ \t]*/.exec(body.split("\n").find((line) => line.trim()) ?? "")![0];
        const step = firstIndent.startsWith(own.indent) ? firstIndent.slice(own.indent.length) : "";
        const shifted = step ? shiftLines(body, step, false) : { text: body, map: (n: number) => n };
        const text = shifted.text.trim() ? shifted.text + own.newline : "";
        const relocated: Relocation = editableElements(doc)
          .map((el) => el.sourceCodeLocation!.startTag!.startOffset)
          .filter(inside)
          .map((at) => [at, own.lineStart + shifted.map(at - bodyStart)]);
        return { ok: true, edits: [{ start: own.lineStart, end: own.lineEnd, text }], relocated };
      }
      const relocated: Relocation = editableElements(doc)
        .map((el) => el.sourceCodeLocation!.startTag!.startOffset)
        .filter(inside)
        .map((at) => [at, start + at - contentStart]);
      return { ok: true, edits: [{ start, end, text: inner }], relocated };
    }

    case "texts": {
      // Every piece of text inside, in order, beside markup that stays put.
      const nodes: Array<{ value: string; start: number; end: number }> = [];
      let plainEnough = !RAW_TEXT.has(element.tagName);
      const walk = (node: Element): void => {
        for (const child of node.childNodes) {
          if (child.nodeName === "#text") {
            const at = child.sourceCodeLocation;
            if (!at) plainEnough = false;
            else nodes.push({ value: (child as { value: string }).value, start: at.startOffset, end: at.endOffset });
          } else if (isElement(child)) {
            if (!INLINE.has(child.tagName) || !child.sourceCodeLocation) plainEnough = false;
            walk(child);
          }
        }
      };
      walk(element);
      if (!plainEnough) {
        return { ok: false, error: "This holds more than words and inline markup. Double-click to go inside." };
      }
      if (nodes.length !== request.texts.length) {
        return {
          ok: false,
          error: "That edit changed the markup around the words, not only the words, so it can't be written. Undo it in the text and try again.",
        };
      }
      const edits: TextEdit[] = [];
      nodes.forEach((node, i) => {
        if (node.value !== request.texts[i]) {
          edits.push({ start: node.start, end: node.end, text: escapeText(request.texts[i]) });
        }
      });
      return { ok: true, edits };
    }

    case "text": {
      const location = element.sourceCodeLocation!;
      const plain = element.childNodes.every((child) => child.nodeName === "#text");
      if (!location.endTag || !plain || RAW_TEXT.has(element.tagName)) {
        return {
          ok: false,
          error: "This holds more than plain text, so its words can't be edited in one go. Double-click to go inside.",
        };
      }
      const contentStart = location.startTag!.endOffset;
      const contentEnd = location.endTag.startOffset;
      const raw = source.slice(contentStart, contentEnd);
      // The file's own spacing around the words is kept; only the words change.
      const lead = raw.match(/^\s*/)![0];
      const trail = raw.length === lead.length ? "" : raw.match(/\s*$/)![0];
      return {
        ok: true,
        edits: [{ start: contentStart, end: contentEnd, text: lead + escapeText(request.text.trim()) + trail }],
      };
    }
  }
}

/** Edits in order, an insertion ahead of a removal that starts where it does. */
function ordered(edits: TextEdit[]): TextEdit[] {
  return [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
}

/** Applies edits given in the old text's coordinates, which must not overlap. */
export function applyEdits(source: string, edits: TextEdit[]): string {
  let out = "";
  let cursor = 0;
  for (const edit of ordered(edits)) {
    out += source.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  return out + source.slice(cursor);
}

/** The edits that take the edited text back to `source`. */
export function invertEdits(source: string, edits: TextEdit[]): TextEdit[] {
  const out: TextEdit[] = [];
  let delta = 0;
  for (const edit of ordered(edits)) {
    const start = edit.start + delta;
    out.push({ start, end: start + edit.text.length, text: source.slice(edit.start, edit.end) });
    delta += edit.text.length - (edit.end - edit.start);
  }
  return out;
}

export function shiftsOf(edits: TextEdit[]): EditShift[] {
  return ordered(edits).map((edit) => ({ start: edit.start, end: edit.end, length: edit.text.length }));
}

/**
 * Where a stamp moves to after `shifts`, or null when the element it named
 * was inside text that was replaced. The same rule the browser runs over
 * every stamp on the page after an edit; kept here so it can be tested.
 */
export function shiftStamp(offset: number, shifts: EditShift[]): number | null {
  let delta = 0;
  for (const shift of shifts) {
    if (offset >= shift.end) delta += shift.length - (shift.end - shift.start);
    else if (offset >= shift.start) return null;
  }
  return offset + delta;
}

/** The edit to a rule in a stylesheet file, named the way the page names it. */
export function planCssRule(
  css: string,
  path: number[],
  selector: string,
  props: StyleProps,
): OpResult {
  const rule = findRule(css, 0, css.length, path, selector);
  if (!rule) {
    return { ok: false, error: `Couldn't find the rule for ${selector} in the stylesheet. Reload the page to keep editing.` };
  }
  return { ok: true, edits: [setDeclarations(css, rule.blockStart, rule.blockEnd, props)] };
}

/**
 * A link in a page resolved to a path beside the page, or null for a remote
 * file or one that climbs out of the site.
 */
function resolveLinked(href: string, pagePath: string): string | null {
  if (!href || /^[a-z][a-z0-9+.-]*:|^\/\//i.test(href)) return null;
  const base = pagePath.includes("/") ? pagePath.slice(0, pagePath.lastIndexOf("/") + 1) : "";
  const clean = href.split(/[?#]/)[0];
  const joined = clean.startsWith("/") ? clean.slice(1) : base + clean;
  const parts: string[] = [];
  for (const part of joined.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(part);
  }
  if (!parts.length) return null;
  try {
    return decodeURIComponent(parts.join("/"));
  } catch {
    // A broken escape names nothing we can find.
    return null;
  }
}

/** Every element of the page with this tag, in document order. */
function elementsNamed(source: string, tag: string): Element[] {
  const out: Element[] = [];
  const walk = (node: Node): void => {
    const children = "childNodes" in node ? node.childNodes : [];
    for (const child of children) {
      if (!isElement(child)) continue;
      if (child.tagName === tag) out.push(child);
      walk(child);
    }
  };
  walk(parseSource(source));
  return out;
}

/**
 * The stylesheets a page links, as paths beside the page: `href`s of
 * `<link rel="stylesheet">` resolved against the page's own path. Remote
 * sheets and anything that climbs out are left out.
 */
export function linkedStylesheets(source: string, pagePath: string): string[] {
  const out: string[] = [];
  for (const link of elementsNamed(source, "link")) {
    const rel = link.attrs.find((a) => a.name === "rel")?.value.toLowerCase().split(/\s+/) ?? [];
    const path = rel.includes("stylesheet") ? resolveLinked(link.attrs.find((a) => a.name === "href")?.value ?? "", pagePath) : null;
    if (path) out.push(path);
  }
  return out;
}

/** The scripts a page loads from files beside it, by `<script src>`, as paths. */
export function linkedScripts(source: string, pagePath: string): string[] {
  const out: string[] = [];
  for (const script of elementsNamed(source, "script")) {
    const path = resolveLinked(script.attrs.find((a) => a.name === "src")?.value ?? "", pagePath);
    if (path && !out.includes(path)) out.push(path);
  }
  return out;
}

/** The bodies of a page's own `<script>` blocks, as [start, end) offsets. */
export function inlineScripts(source: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const script of elementsNamed(source, "script")) {
    if (script.attrs.some((a) => a.name === "src")) continue;
    const loc = script.sourceCodeLocation;
    if (!loc?.startTag || !loc.endTag) continue;
    out.push([loc.startTag.endOffset, loc.endTag.startOffset]);
  }
  return out;
}

/** What is known of a layer the page's script made: its words and its classes. */
export interface ScriptClue {
  text?: string;
  classes?: string[];
}

/** A place in a script that probably makes the layer, and what matched there. */
export interface ScriptSpot {
  /** Index into the files searched. */
  file: number;
  offset: number;
  by: "text" | "class";
  what: string;
}

const MAX_SPOTS = 5;

/**
 * The words to look for, longest first: the whole text, then the runs
 * between its numbers, since a script usually fills those in
 * (`${n} items left`) and the rest is written out.
 */
function textNeedles(text: string): string[] {
  const whole = text.replace(/\s+/g, " ").trim().slice(0, 200);
  if (whole.length < 3) return [];
  const out = [whole];
  const runs = whole
    .split(/[\s$\u20ac\u00a3%+\-.,:/]*\d[\d\s$\u20ac\u00a3%+\-.,:/]*/)
    .map((run) => run.trim())
    .filter((run) => run.length >= 6)
    .sort((a, b) => b.length - a.length);
  for (const run of runs) if (!out.includes(run)) out.push(run);
  return out.slice(0, 4);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The words as a script may spell them: any run of white space, a quote
 * escaped or not, an ampersand or apostrophe as an HTML entity.
 */
function textPattern(needle: string): RegExp {
  let out = "";
  for (const ch of needle) {
    if (/\s/.test(ch)) out += "\\s+";
    else if (ch === "'" || ch === '"') out += "\\\\?" + ch;
    else if (ch === "&") out += "(?:&|&amp;)";
    else if (ch === "\u2019") out += "(?:\u2019|\\\\u2019|&rsquo;|&#8217;)";
    else out += escapeRegExp(ch);
  }
  return new RegExp(out, "g");
}

/** A string literal in a script: where its contents are, and its quote. */
interface StringSpan {
  start: number;
  end: number;
  quote: string;
}

/**
 * The string literals between start and end, by a small scan that knows
 * quotes, template literals with `${}` in them, and comments. Regular
 * expression literals are not told apart, which a quote inside one can
 * throw off until the end of its line at worst.
 */
function stringSpans(text: string, start: number, end: number): StringSpan[] {
  const out: StringSpan[] = [];
  // Brace depths of the `${` we are inside, innermost last.
  const holes: number[] = [];
  let depth = 0;
  let i = start;
  const readString = (quote: string): void => {
    const from = i;
    while (i < end) {
      const ch = text[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === quote) {
        out.push({ start: from, end: i, quote });
        i++;
        return;
      }
      if (quote === "`" && ch === "$" && text[i + 1] === "{") {
        out.push({ start: from, end: i, quote });
        holes.push(depth);
        i += 2;
        return;
      }
      if (quote !== "`" && ch === "\n") {
        i++;
        return;
      }
      i++;
    }
    out.push({ start: from, end: Math.min(i, end), quote });
  };
  while (i < end) {
    const ch = text[i];
    if (ch === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i);
      i = nl < 0 || nl > end ? end : nl + 1;
    } else if (ch === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2);
      i = close < 0 || close > end ? end : close + 2;
    } else if (ch === "'" || ch === '"' || ch === "`") {
      i++;
      readString(ch);
    } else if (ch === "{") {
      depth++;
      i++;
    } else if (ch === "}") {
      i++;
      if (holes.length && holes[holes.length - 1] === depth) {
        holes.pop();
        readString("`");
      } else depth--;
    } else i++;
  }
  return out;
}

/** The string a span of a script sits wholly inside, or null. */
function stringAround(spans: StringSpan[], start: number, end: number): StringSpan | null {
  let lo = 0;
  let hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = spans[mid];
    if (s.end < start) lo = mid + 1;
    else if (s.start > start) hi = mid - 1;
    else return end <= s.end ? s : null;
  }
  return null;
}

type ScriptFile = { text: string; ranges: Array<[number, number]> };

/** Every match of a pattern in a file's script ranges that sits inside one string. */
function matchesInStrings(
  file: ScriptFile,
  pattern: RegExp,
  spansOf: (range: [number, number]) => StringSpan[],
): Array<{ start: number; end: number; quote: string }> {
  const out: Array<{ start: number; end: number; quote: string }> = [];
  for (const range of file.ranges) {
    pattern.lastIndex = range[0];
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(file.text)) && match.index < range[1] && out.length < 50) {
      const stop = match.index + match[0].length;
      if (!match[0].length) pattern.lastIndex++;
      if (stop > range[1]) break;
      const around = stringAround(spansOf(range), match.index, stop);
      if (around) out.push({ start: match.index, end: stop, quote: around.quote });
    }
  }
  return out;
}

/** The string spans of each range, worked out once and only when asked. */
function spanCache(file: ScriptFile): (range: [number, number]) => StringSpan[] {
  const known = new Map<[number, number], StringSpan[]>();
  return (range) => {
    let spans = known.get(range);
    if (!spans) known.set(range, (spans = stringSpans(file.text, range[0], range[1])));
    return spans;
  };
}

/**
 * Where in a page's scripts a layer they made probably comes from: its
 * words, written out in the script, or failing that its class, set in a
 * string. A guess to go and look at, not something to write to.
 */
export function findInScripts(files: ScriptFile[], clue: ScriptClue): ScriptSpot[] {
  const caches = files.map(spanCache);
  const search = (pattern: RegExp, by: ScriptSpot["by"], what: string) => {
    const found: ScriptSpot[] = [];
    files.forEach((file, index) => {
      for (const m of matchesInStrings(file, pattern, caches[index])) {
        if (found.length < MAX_SPOTS) found.push({ file: index, offset: m.start, by, what });
      }
    });
    return found;
  };
  for (const needle of textNeedles(clue.text ?? "")) {
    const found = search(textPattern(needle), "text", needle);
    if (found.length) return found;
  }
  for (const name of clue.classes ?? []) {
    if (!/^-?[A-Za-z_][\w-]*$/.test(name)) continue;
    const found = search(new RegExp("(?<![\\w-])" + escapeRegExp(name) + "(?![\\w-])", "g"), "class", name);
    if (found.length) return found;
  }
  return [];
}

/** Why the words of a layer the page's script made can't be changed from the page. */
export const RETYPE_WHY = {
  data:
    "Its words aren't in the page's scripts or the JSON files they load, so the script gets them from somewhere else, " +
    "such as a server, or works them out. Change them there.",
  pieces:
    "The script puts these words together from pieces, such as a number and the words around it, so there's no one place " +
    "to change them. Code shows where the pieces are.",
  many: (n: number) =>
    `These words are in the page's scripts ${n} times, so which one makes this layer can't be told. Pick the place in Code.`,
  nested: "This layer has other layers inside it. Double-click to select the words inside it.",
  tags: "Angle brackets can't go into a script's words from here. Change them in the script itself.",
};

/** Whether a script-made layer's words can be changed, and where they are if so. */
export interface ScriptMatch {
  file: number;
  start: number;
  end: number;
  quote: string;
}

export type ScriptRetype =
  | ({ ok: true } & ScriptMatch)
  | { ok: false; why: string; many?: ScriptMatch[] };

/**
 * Where a script-made layer's words can be changed: exactly one string in
 * the page's scripts that holds all of them. Anything else says why not.
 */
export function retypeInScripts(files: ScriptFile[], text: string): ScriptRetype {
  const whole = text.replace(/\s+/g, " ").trim();
  if (!whole || whole.length > 2000) return { ok: false, why: RETYPE_WHY.data };
  const caches = files.map(spanCache);
  const found: Array<{ file: number; start: number; end: number; quote: string }> = [];
  files.forEach((file, index) => {
    for (const m of matchesInStrings(file, textPattern(whole), caches[index])) found.push({ file: index, ...m });
  });
  if (found.length === 1) return { ok: true, ...found[0] };
  if (found.length > 1) return { ok: false, why: RETYPE_WHY.many(found.length), many: found.slice(0, 10) };
  const pieces = findInScripts(files, { text: whole }).length > 0;
  return { ok: false, why: pieces ? RETYPE_WHY.pieces : RETYPE_WHY.data };
}

/**
 * New words, written the way the string they replace is: its quote and
 * backslashes escaped, entities kept if it used them. A string, or the
 * reason they can't go in.
 */
export function scriptWords(old: string, next: string, quote: string): { ok: true; text: string } | { ok: false; why: string } {
  let out = next.replace(/\s*\n\s*/g, " ");
  if (/[<>]/.test(out)) return { ok: false, why: RETYPE_WHY.tags };
  if (/&(?:amp|rsquo|#8217);/.test(old)) out = out.replace(/&/g, "&amp;");
  out = out.replace(/\\/g, "\\\\");
  if (quote === "`") out = out.replace(/`/g, "\\`").replace(/\$\{/g, "\\${");
  else out = out.split(quote).join("\\" + quote);
  return { ok: true, text: out };
}

/** The 1-based line and column of an offset in a file. */
export function lineAt(text: string, offset: number): { line: number; column: number } {
  const before = text.slice(0, Math.max(0, Math.min(offset, text.length)));
  const lines = before.split("\n");
  return { line: lines.length, column: lines[lines.length - 1].length + 1 };
}

/**
 * Where a rule starts in a page's own <style> block, named the way the page
 * names it for an edit: the block's stamp, the CSSOM path, the selector.
 */
export function ruleStart(source: string, sheet: number, path: number[], selector: string): number | null {
  const doc = parseSource(source);
  const style = styleElements(doc).find((s) => s.sourceCodeLocation!.startTag!.startOffset === sheet);
  if (!style) return null;
  const rule = findRule(
    source,
    style.sourceCodeLocation!.startTag!.endOffset,
    style.sourceCodeLocation!.endTag!.startOffset,
    path,
    selector,
  );
  return rule ? rule.preludeStart : null;
}

/** The same for a rule in a stylesheet file. */
export function cssRuleStart(css: string, path: number[], selector: string): number | null {
  const rule = findRule(css, 0, css.length, path, selector);
  return rule ? rule.preludeStart : null;
}
