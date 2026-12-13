import { describe, expect, it } from "vitest";
import {
  detectPageKind,
  extractItemIdFromHref,
  extractItemIdFromParams,
  pageSignature,
  parsePage,
} from "../src/parsers/parsers.js";
import { FakeEl, h } from "./fake-dom.js";

const LOC = { hash: "", search: "" };

describe("page detection", () => {
  it("maps Torn paths to kinds and ignores everything else", () => {
    expect(detectPageKind("/imarket.php")).toBe("itemMarket");
    expect(detectPageKind("/itemmarket.php")).toBe("itemMarket");
    expect(detectPageKind("/item.php")).toBe("itemMarket");
    expect(detectPageKind("/bazaar.php")).toBe("bazaar");
    expect(detectPageKind("/trade.php")).toBe("trade");
    expect(detectPageKind("/index.php")).toBeNull();
    expect(detectPageKind("/war.php")).toBeNull();
  });
});

describe("item id extraction", () => {
  it("reads legacy query, hash-router, and path forms", () => {
    expect(extractItemIdFromHref("https://www.torn.com/itemmarket.php?step=shop&item=206")).toBe(206);
    expect(extractItemIdFromHref("imarket.php#/type=321")).toBe(321);
    expect(extractItemIdFromHref("/item/44")).toBe(44);
    expect(extractItemIdFromHref("https://www.torn.com/index.php")).toBeNull();
    expect(extractItemIdFromParams("#/type=206&x=1")).toBe(206);
    expect(extractItemIdFromParams("?item=99")).toBe(99);
    expect(extractItemIdFromParams("")).toBeNull();
  });
});

function imarketFixture(): FakeEl {
  const row = (id: number, name: string, price: string) =>
    h("tr", { class: "row" },
      h("td", {}, h("a", { href: `imarket.php#/type=${id}`, class: "name t-gray-6" }, name)),
      h("td", {}, price));
  return h("div", {},
    h("table", {},
      row(206, "Xanax", "$900,000"),
      row(206, "Xanax dup", "$900,000"),
      row(321, "Donator Pack", "$15,000,000")));
}

describe("item market parsing", () => {
  it("dedupes rows, reads hash single-item focus, and surfaces the .name label", () => {
    const parsed = parsePage("itemMarket", imarketFixture(), { hash: "#/type=321", search: "" });
    expect(parsed.itemIds).toEqual([206, 321]);
    expect(parsed.singleItemId).toBe(321);
  });

  it("falls back to search params when the hash carries no id", () => {
    const parsed = parsePage("itemMarket", imarketFixture(), { hash: "", search: "?item=206" });
    expect(parsed.singleItemId).toBe(206);
  });

  it("recognises data-item-id elements without anchors", () => {
    const root = h("div", {}, h("div", { class: "row", "data-item-id": "555" }, h("span", { class: "name" }, "Widget")));
    const parsed = parsePage("itemMarket", root, LOC);
    expect(parsed.itemIds).toEqual([555]);
  });
});

function bazaarFixture(): FakeEl {
  return h("div", {},
    h("table", {},
      h("tr", { class: "row" },
        h("td", {}, h("a", { href: "bazaar.php?item=206" }, "Xanax")),
        h("td", {}, "x12")),
      h("tr", { class: "row" },
        h("td", {}, h("a", { href: "bazaar.php?item=321" }, "Donator Pack")),
        h("td", {}, h("input", { value: "3", name: "quantity" }))),
      // No quantity anywhere → must be skipped, never guessed as 1.
      h("tr", { class: "row" },
        h("td", {}, h("a", { href: "bazaar.php?item=999" }, "Mystery")))));
}

describe("bazaar parsing", () => {
  it("parses quantities from text and inputs; unparsable rows are skipped and counted", () => {
    const parsed = parsePage("bazaar", bazaarFixture(), LOC);
    expect(parsed.bazaarLines).toEqual([
      { itemId: 206, quantity: 12, name: "Xanax" },
      { itemId: 321, quantity: 3, name: "Donator Pack" },
    ]);
    expect(parsed.skippedLines).toBe(1);
  });
});

function tradeFixture(withHeadings: boolean): FakeEl {
  const line = (id: number, name: string, qty: string) =>
    h("li", { class: "row" }, h("a", { href: `trade.php?item=${id}` }, name), h("span", {}, qty));
  return h("div", {},
    h("div", { class: "side" },
      ...(withHeadings ? [h("h3", {}, "Your items")] : []),
      line(206, "Xanax", "x2")),
    h("div", { class: "side" },
      ...(withHeadings ? [h("h3", {}, "Their items")] : []),
      line(321, "Donator Pack", "x1")));
}

describe("quantity honesty (review M1)", () => {
  it("ignores unlabelled inputs (bazaar price editors) instead of reading price as quantity", () => {
    const root = h("div", {},
      h("tr", { class: "row" },
        h("td", {}, h("a", { href: "bazaar.php?item=206" }, "Xanax")),
        h("td", {}, h("input", { value: "900000" }))));
    const parsed = parsePage("bazaar", root, LOC);
    expect(parsed.bazaarLines).toEqual([]);
    expect(parsed.skippedLines).toBe(1);
  });

  it("counts a row's quantity once when both a link and a data-item-id exist", () => {
    const root = h("div", {},
      h("tr", { class: "row" },
        h("td", {}, h("a", { href: "bazaar.php?item=206" }, "Xanax")),
        h("td", { "data-item-id": "206" }, "x7")));
    const parsed = parsePage("bazaar", root, LOC);
    expect(parsed.bazaarLines).toEqual([{ itemId: 206, quantity: 7, name: "Xanax" }]);
  });
});

describe("trade parsing", () => {
  it("attributes lines to sides when headings identify them", () => {
    const parsed = parsePage("trade", tradeFixture(true), LOC);
    expect(parsed.tradeOwn?.map((l) => l.itemId)).toEqual([206]);
    expect(parsed.tradeCounterparty?.map((l) => l.itemId)).toEqual([321]);
    expect(parsed.tradeUnlabeled).toBeNull();
  });

  it("falls back to unlabeled (never guesses a side) without headings", () => {
    const parsed = parsePage("trade", tradeFixture(false), LOC);
    expect(parsed.tradeOwn).toBeNull();
    expect(parsed.tradeCounterparty).toBeNull();
    expect(parsed.tradeUnlabeled?.map((l) => l.itemId)).toEqual([206, 321]);
  });

  it("shared heading container attributes overlap items to NEITHER side (review M2)", () => {
    const line = (id: number, name: string, qty: string) =>
      h("li", { class: "row" }, h("a", { href: `trade.php?item=${id}` }, name), h("span", {}, qty));
    // Both headings and all items under ONE shared parent: sideLines for
    // either regex sees the same container; overlap must go unlabeled.
    const root = h("div", { class: "wrap" },
      h("h3", {}, "Your items"), h("h3", {}, "Their items"),
      line(206, "Xanax", "x2"), line(321, "Donator Pack", "x1"));
    const parsed = parsePage("trade", root, LOC);
    const ownIds = (parsed.tradeOwn ?? []).map((l) => l.itemId);
    const counterIds = (parsed.tradeCounterparty ?? []).map((l) => l.itemId);
    const overlap = ownIds.filter((id) => counterIds.includes(id));
    expect(overlap).toEqual([]);
    expect((parsed.tradeUnlabeled ?? []).map((l) => l.itemId).sort()).toEqual([206, 321]);
  });

  it("two same-side headings sharing a container count quantity once (re-review M-new1)", () => {
    const line = (id: number, name: string, qty: string) =>
      h("li", { class: "row" }, h("a", { href: `trade.php?item=${id}` }, name), h("span", {}, qty));
    const root = h("div", { class: "wrap" },
      h("h3", {}, "Your items"), h("h3", {}, "Your offer"),
      line(206, "Xanax", "x2"));
    const parsed = parsePage("trade", root, LOC);
    // Without candidate dedupe the x2 row is picked by BOTH headings and
    // toLines sums it to quantity 4.
    expect(parsed.tradeOwn).toEqual([{ itemId: 206, quantity: 2, name: "Xanax" }]);
  });

  it("partial attribution: recognised side keeps its items, the rest go unlabeled", () => {
    const line = (id: number, name: string, qty: string) =>
      h("li", { class: "row" }, h("a", { href: `trade.php?item=${id}` }, name), h("span", {}, qty));
    const root = h("div", {},
      h("div", { class: "side" }, h("h3", {}, "Your items"), line(206, "Xanax", "x2")),
      h("div", { class: "side" }, line(321, "Donator Pack", "x1")));
    const parsed = parsePage("trade", root, LOC);
    expect(parsed.tradeOwn?.map((l) => l.itemId)).toEqual([206]);
    expect(parsed.tradeCounterparty).toBeNull();
    expect(parsed.tradeUnlabeled?.map((l) => l.itemId)).toEqual([321]);
  });

  it("empty page parses to empty everything (panel shows its empty state)", () => {
    const parsed = parsePage("trade", h("div", {}, "nothing here"), LOC);
    expect(parsed.itemIds).toEqual([]);
  });
});

describe("page signature", () => {
  it("is stable for identical parses and changes when quantities change", () => {
    const a = parsePage("bazaar", bazaarFixture(), LOC);
    const b = parsePage("bazaar", bazaarFixture(), LOC);
    expect(pageSignature(a)).toBe(pageSignature(b));
    const c = parsePage("itemMarket", imarketFixture(), LOC);
    expect(pageSignature(a)).not.toBe(pageSignature(c));
  });
});
