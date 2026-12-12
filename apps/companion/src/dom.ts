/**
 * Minimal structural DOM surface used by the parsers. Real Torn.com
 * Elements satisfy this interface; unit tests drive the same code with a
 * tiny fake DOM implementing only these operations (no jsdom dependency).
 * Parsers deliberately use a narrow selector vocabulary (tag, .class,
 * [attr], [attr="v"], [attr*="v"], descendant combinators, comma groups)
 * so the fake and the browser agree.
 */

export interface DomNodeLike {
  readonly textContent: string | null;
  getAttribute(name: string): string | null;
  querySelectorAll(selector: string): ArrayLike<DomNodeLike>;
  querySelector(selector: string): DomNodeLike | null;
  closest?(selector: string): DomNodeLike | null;
  parentElement?: DomNodeLike | null;
}

export function qsa(root: DomNodeLike, selector: string): DomNodeLike[] {
  try {
    const list = root.querySelectorAll(selector);
    const out: DomNodeLike[] = [];
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (item) out.push(item);
    }
    return out;
  } catch {
    return [];
  }
}

export function qs(root: DomNodeLike, selector: string): DomNodeLike | null {
  try {
    return root.querySelector(selector);
  } catch {
    return null;
  }
}

export function textOf(node: DomNodeLike | null | undefined): string {
  return (node?.textContent ?? "").replace(/\s+/g, " ").trim();
}

export function attrOf(node: DomNodeLike | null | undefined, name: string): string | null {
  try {
    return node?.getAttribute(name) ?? null;
  } catch {
    return null;
  }
}

/** Nearest row-ish ancestor: table row, list item, or up to 4 parents. */
export function rowOf(node: DomNodeLike): DomNodeLike {
  const viaClosest = node.closest?.("tr") ?? node.closest?.("li");
  if (viaClosest) return viaClosest;
  let cur: DomNodeLike | null = node;
  for (let i = 0; i < 4 && cur.parentElement; i++) {
    cur = cur.parentElement;
    const cls = attrOf(cur, "class") ?? "";
    if (/\b(row|item|listing|entry)\b/.test(cls)) return cur;
  }
  return cur ?? node;
}

/** Parse a Torn money string ("$1,234,567") to integer dollars, or null. */
export function parseMoneyText(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const m = raw.replace(/,/g, "").match(/-?\d+(?:\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) ? Math.round(Math.abs(n)) : null;
}

/** Parse a quantity cell ("x1,234", "1,234 in stock", input value). */
export function parseQuantityText(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const m = raw.replace(/,/g, "").match(/\d+/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}
