/**
 * Minimal fake DOM for parser tests. Implements ONLY the DomNodeLike
 * surface the parsers use, with a small selector engine for the subset
 * the production code relies on: tag, .class, tag.class, [attr],
 * [attr="v"], [attr*="v"], descendant combinators, comma groups.
 * Deliberately NOT a general DOM — if a parser starts using richer
 * selectors, this helper failing loudly is the correct signal.
 */
import type { DomNodeLike } from "../src/dom.js";

interface SimpleSelector {
  tag: string | null;
  classes: string[];
  attrs: Array<{ name: string; op: "=" | "*=" | null; value: string | null }>;
}

function parseSimple(part: string): SimpleSelector {
  const sel: SimpleSelector = { tag: null, classes: [], attrs: [] };
  let rest = part.trim();
  const tagMatch = rest.match(/^([a-zA-Z][a-zA-Z0-9]*|\*)/);
  if (tagMatch?.[1]) {
    sel.tag = tagMatch[1].toLowerCase();
    rest = rest.slice(tagMatch[1].length);
  }
  while (rest.length > 0) {
    const cls = rest.match(/^\.([a-zA-Z0-9_-]+)/);
    if (cls?.[1]) {
      sel.classes.push(cls[1]);
      rest = rest.slice(cls[0].length);
      continue;
    }
    const attr = rest.match(/^\[\s*([a-zA-Z0-9_-]+)\s*(?:(\*?=)\s*"([^"]*)")?\s*\]/);
    if (attr?.[1]) {
      sel.attrs.push({ name: attr[1], op: attr[2] === "*=" ? "*=" : attr[2] === "=" ? "=" : null, value: attr[3] ?? null });
      rest = rest.slice(attr[0].length);
      continue;
    }
    throw new Error(`fake-dom: unsupported selector part "${rest}"`);
  }
  return sel;
}

function parseSelector(selector: string): SimpleSelector[][] {
  return selector.split(",").map((group) => group.trim().split(/\s+/).filter(Boolean).map(parseSimple));
}

function matchesSimple(el: FakeEl, sel: SimpleSelector): boolean {
  if (sel.tag && sel.tag !== "*" && el.tagName !== sel.tag) return false;
  const classes = (el.getAttribute("class") ?? "").split(/\s+/);
  for (const c of sel.classes) if (!classes.includes(c)) return false;
  for (const a of sel.attrs) {
    const v = el.getAttribute(a.name);
    if (v === null) return false;
    if (a.op === "=" && v !== a.value) return false;
    if (a.op === "*=" && !(a.value !== null && v.includes(a.value))) return false;
  }
  return true;
}

function matchesChain(el: FakeEl, chain: SimpleSelector[]): boolean {
  if (!matchesSimple(el, chain[chain.length - 1]!)) return false;
  let cursor: FakeEl | null = el.parentElement;
  for (let i = chain.length - 2; i >= 0; i--) {
    let found: FakeEl | null = null;
    while (cursor) {
      if (matchesSimple(cursor, chain[i]!)) {
        found = cursor;
        break;
      }
      cursor = cursor.parentElement;
    }
    if (!found) return false;
    cursor = found.parentElement;
  }
  return true;
}

export class FakeEl implements DomNodeLike {
  readonly tagName: string;
  parentElement: FakeEl | null = null;
  private readonly attrs = new Map<string, string>();
  private readonly children: FakeEl[] = [];
  private ownText = "";

  constructor(tag: string, attrs: Record<string, string> = {}, children: FakeEl[] = [], text = "") {
    this.tagName = tag.toLowerCase();
    for (const [k, v] of Object.entries(attrs)) this.attrs.set(k, v);
    this.ownText = text;
    for (const c of children) this.append(c);
  }

  append(child: FakeEl): this {
    child.parentElement = this;
    this.children.push(child);
    return this;
  }

  get textContent(): string {
    return this.ownText + this.children.map((c) => c.textContent).join(" ");
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  private descendants(out: FakeEl[] = []): FakeEl[] {
    for (const c of this.children) {
      out.push(c);
      c.descendants(out);
    }
    return out;
  }

  querySelectorAll(selector: string): FakeEl[] {
    const groups = parseSelector(selector);
    return this.descendants().filter((el) => groups.some((g) => matchesChain(el, g)));
  }

  querySelector(selector: string): FakeEl | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  closest(selector: string): FakeEl | null {
    const groups = parseSelector(selector);
    const walk = (el: FakeEl | null): FakeEl | null =>
      el === null ? null : groups.some((g) => matchesSimple(el, g[g.length - 1]!)) ? el : walk(el.parentElement);
    return walk(this);
  }
}

export function h(tag: string, attrs: Record<string, string> = {}, ...children: Array<FakeEl | string>): FakeEl {
  const kids = children.filter((c): c is FakeEl => typeof c !== "string");
  const text = children.filter((c): c is string => typeof c === "string").join(" ");
  return new FakeEl(tag, attrs, kids, text);
}
