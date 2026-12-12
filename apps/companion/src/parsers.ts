/**
 * Torn.com page parsers (defensive by design).
 *
 * Torn's frontend is a frequently-changing SPA; no selector here is
 * load-bearing on its own. Item identity is recovered from multiple
 * independent signals (link hrefs carrying item/type ids, data-item-id
 * attributes, hash-router params), quantities from row-local patterns,
 * and trade sides from heading text — with an explicit `unlabeled`
 * fallback instead of guessing ownership. Anything unrecognized yields
 * empty results (the panel then says so) rather than wrong data. All
 * money figures come from the TornScope server; parsers extract only
 * identity + quantity, never prices for valuation.
 */
import { attrOf, parseQuantityText, qs, qsa, rowOf, textOf, type DomNodeLike } from "./dom.js";

export type CompanionPageKind = "itemMarket" | "bazaar" | "trade";

export interface ParsedLine {
  itemId: number;
  quantity: number;
  name: string | null;
}

export interface ParsedPage {
  kind: CompanionPageKind;
  /** Item Market: distinct item ids visible on the page (≤100 sent). */
  itemIds: number[];
  /** Item Market single-item focus (hash/search param), when present. */
  singleItemId: number | null;
  /** Bazaar: own-stock lines with a parsed quantity. */
  bazaarLines: ParsedLine[];
  tradeOwn: ParsedLine[] | null;
  tradeCounterparty: ParsedLine[] | null;
  tradeUnlabeled: ParsedLine[] | null;
  /** Rows seen but skipped (no parseable quantity) — surfaced in the UI. */
  skippedLines: number;
}

export function detectPageKind(pathname: string): CompanionPageKind | null {
  const p = pathname.toLowerCase();
  if (p.endsWith("/imarket.php") || p.endsWith("/itemmarket.php") || p.endsWith("/item.php")) return "itemMarket";
  if (p.endsWith("/bazaar.php")) return "bazaar";
  if (p.endsWith("/trade.php")) return "trade";
  return null;
}

const HREF_ID_PATTERNS: RegExp[] = [
  /[?&#](?:item|type)=(\d+)/,
  /\/item\/(\d+)\b/,
  /#\/type=(\d+)/,
];

export function extractItemIdFromHref(href: string | null | undefined): number | null {
  if (!href) return null;
  for (const re of HREF_ID_PATTERNS) {
    const m = href.match(re);
    if (m?.[1]) {
      const n = Number(m[1]);
      if (Number.isSafeInteger(n) && n > 0) return n;
    }
  }
  return null;
}

/** Item id from a `?item=`/`#/type=` style parameter string (hash or search). */
export function extractItemIdFromParams(raw: string): number | null {
  if (!raw) return null;
  const m = raw.match(/(?:^|[?&#/])(?:item|type)=(\d+)/) ?? raw.match(/\/item\/(\d+)/);
  if (!m?.[1]) return null;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

interface Candidate {
  itemId: number;
  name: string | null;
  row: DomNodeLike;
  el: DomNodeLike;
}

function nameOf(row: DomNodeLike, el: DomNodeLike): string | null {
  const named = qs(row, ".name") ?? qs(el, ".name");
  const fromClass = textOf(named);
  if (fromClass) return fromClass.slice(0, 120);
  const aria = attrOf(el, "aria-label") ?? attrOf(el, "title");
  if (aria?.trim()) return aria.trim().slice(0, 120);
  const t = textOf(el);
  return t ? t.slice(0, 120) : null;
}

const QTY_LABEL = /qty|quantity|amount|count|stock/i;

function quantityOf(row: DomNodeLike, el: DomNodeLike): number | null {
  // Inputs count ONLY when labelled as quantity fields (name/id/
  // placeholder/aria-label). Review M1: an unlabelled first input in a
  // bazaar row is usually the PRICE editor — reading it as quantity
  // would silently fabricate wrong valuations, so it is ignored.
  for (const input of qsa(row, "input")) {
    const labelText = [
      attrOf(input, "name"),
      attrOf(input, "id"),
      attrOf(input, "placeholder"),
      attrOf(input, "aria-label"),
    ]
      .filter(Boolean)
      .join(" ");
    if (!QTY_LABEL.test(labelText)) continue;
    const q = parseQuantityText(attrOf(input, "value"));
    if (q !== null) return q;
  }
  const rowText = textOf(row);
  const patterns = [
    /(?:^|\s)x\s*([\d,]+)/i,
    /([\d,]+)\s*(?:in stock|available|qty|quantity|units?)\b/i,
    /(?:quantity|qty)[:\s]*([\d,]+)/i,
  ];
  for (const re of patterns) {
    const m = rowText.match(re);
    if (m?.[1]) {
      const q = parseQuantityText(m[1]);
      if (q !== null) return q;
    }
  }
  void el;
  return null;
}

function collectCandidates(root: DomNodeLike): Candidate[] {
  const out: Candidate[] = [];
  const seenEl = new Set<DomNodeLike>();
  // Dedupe per (row, itemId): a Torn row often contains BOTH a link and a
  // data-item-id icon for the same item — counting both would double the
  // quantity downstream (review M1). First element per row+item wins.
  const seenRowItem = new Map<DomNodeLike, Set<number>>();
  const consider = (el: DomNodeLike, itemId: number | null) => {
    if (itemId === null || seenEl.has(el)) return;
    seenEl.add(el);
    const row = rowOf(el);
    const forRow = seenRowItem.get(row) ?? new Set<number>();
    if (forRow.has(itemId)) return;
    forRow.add(itemId);
    seenRowItem.set(row, forRow);
    out.push({ itemId, name: nameOf(row, el), row, el });
  };
  for (const a of qsa(root, "a[href]")) {
    consider(a, extractItemIdFromHref(attrOf(a, "href")));
  }
  for (const el of qsa(root, "[data-item-id]")) {
    consider(el, parseQuantityText(attrOf(el, "data-item-id")));
  }
  return out;
}

function toLines(candidates: Candidate[]): { lines: ParsedLine[]; skipped: number } {
  const byId = new Map<number, ParsedLine>();
  let skipped = 0;
  for (const c of candidates) {
    const qty = quantityOf(c.row, c.el);
    if (qty === null) {
      skipped++;
      continue;
    }
    const existing = byId.get(c.itemId);
    // Cap at the server schema maximum so an absurd summed quantity can
    // never turn the whole request into a 400 (re-review m3).
    if (existing) existing.quantity = Math.min(existing.quantity + qty, 2_147_483_647);
    else byId.set(c.itemId, { itemId: c.itemId, quantity: qty, name: c.name });
  }
  return { lines: [...byId.values()], skipped };
}

const OWN_HEADING = /your (items|offer|side)|you are offering|offering:/i;
const COUNTER_HEADING = /their (items|offer|side)|other (player|trader)|counterparty/i;

function sideLines(root: DomNodeLike, all: Candidate[], headingRe: RegExp): ParsedLine[] | null {
  const matches = (el: DomNodeLike): boolean => {
    const t = textOf(el);
    return t.length > 0 && t.length <= 80 && headingRe.test(t);
  };
  // Innermost headings only: an ancestor container's aggregated text also
  // contains the heading strings, and picking it would attribute BOTH
  // sides' items to whichever regex ran first.
  const headings = qsa(root, "h1, h2, h3, h4, div, span, legend").filter(
    (el) => matches(el) && !qsa(el, "h1, h2, h3, h4, div, span, legend").some(matches)
  );
  if (headings.length === 0) return null;
  // Dedupe by candidate identity (re-review M-new1): two same-side
  // headings ("Your items" + "Your offer") whose containers both hold the
  // same elements must not count any quantity twice.
  const picked = new Set<Candidate>();
  for (const h of headings) {
    const container = h.parentElement ?? h;
    const ids = new Set(qsa(container, "a[href], [data-item-id]").map((el) => el as DomNodeLike));
    for (const c of all) {
      if (ids.has(c.el) || ids.has(c.row)) picked.add(c);
    }
    // Include matches whose row sits inside the heading container subtree.
    if (picked.size === 0) {
      for (const c of all) {
        if (qsa(container, "a[href]").some((el) => (el as DomNodeLike) === c.el)) picked.add(c);
      }
    }
  }
  return picked.size > 0 ? toLines([...picked]).lines : null;
}

export function parsePage(
  kind: CompanionPageKind,
  root: DomNodeLike,
  locationLike: { hash: string; search: string }
): ParsedPage {
  const candidates = collectCandidates(root);
  const base: ParsedPage = {
    kind,
    itemIds: [],
    singleItemId: null,
    bazaarLines: [],
    tradeOwn: null,
    tradeCounterparty: null,
    tradeUnlabeled: null,
    skippedLines: 0,
  };
  try {
    if (kind === "itemMarket") {
      base.itemIds = [...new Set(candidates.map((c) => c.itemId))].slice(0, 100);
      base.singleItemId =
        extractItemIdFromParams(locationLike.hash) ?? extractItemIdFromParams(locationLike.search);
      if (base.singleItemId !== null && !base.itemIds.includes(base.singleItemId)) {
        base.itemIds = [base.singleItemId, ...base.itemIds].slice(0, 100);
      }
      return base;
    }
    if (kind === "bazaar") {
      const { lines, skipped } = toLines(candidates);
      base.bazaarLines = lines.slice(0, 100);
      base.skippedLines = skipped;
      base.itemIds = lines.map((l) => l.itemId);
      return base;
    }
    // trade
    const own = sideLines(root, candidates, OWN_HEADING);
    const counter = sideLines(root, candidates, COUNTER_HEADING);
    if (own || counter) {
      // Disjointness (review M2): if both headings resolve to a shared
      // container, the same items match both sides. Overlapping items are
      // attributed to NEITHER side — they fall through to unlabeled.
      const ownIds = new Set((own ?? []).map((l) => l.itemId));
      const counterIds = new Set((counter ?? []).map((l) => l.itemId));
      const overlap = new Set([...ownIds].filter((id) => counterIds.has(id)));
      base.tradeOwn = own ? own.filter((l) => !overlap.has(l.itemId)) : null;
      base.tradeCounterparty = counter ? counter.filter((l) => !overlap.has(l.itemId)) : null;
      const attributed = new Set(
        [...(base.tradeOwn ?? []), ...(base.tradeCounterparty ?? [])].map((l) => l.itemId)
      );
      const rest = candidates.filter((c) => !attributed.has(c.itemId));
      if (rest.length > 0) base.tradeUnlabeled = toLines(rest).lines;
    } else if (candidates.length > 0) {
      base.tradeUnlabeled = toLines(candidates).lines;
    }
    const allLines = [...(base.tradeOwn ?? []), ...(base.tradeCounterparty ?? []), ...(base.tradeUnlabeled ?? [])];
    base.itemIds = allLines.map((l) => l.itemId);
    return base;
  } catch {
    return base;
  }
}

/** Change signature for the MutationObserver: refetch only on real changes. */
export function pageSignature(p: ParsedPage): string {
  const parts = [p.kind, `s:${String(p.singleItemId ?? "")}`];
  const pushLines = (label: string, lines: ParsedLine[] | null) => {
    if (lines) for (const l of lines) parts.push(`${label}:${l.itemId}x${l.quantity}`);
  };
  if (p.kind === "itemMarket") parts.push(...p.itemIds.map((id) => `i:${id}`));
  pushLines("b", p.bazaarLines);
  pushLines("o", p.tradeOwn);
  pushLines("c", p.tradeCounterparty);
  pushLines("u", p.tradeUnlabeled);
  return parts.sort().join("|");
}
