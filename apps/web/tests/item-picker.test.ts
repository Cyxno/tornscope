import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { activeIndexForKey, itemOptionId, moveActiveIndex } from "../src/lib/item-picker";

/**
 * AUD-32 (G-2): ItemPicker keyboard reachability. Web tests run node-only
 * (no DOM harness in the lockfile — see AUD-36), so the index arithmetic
 * is unit-tested as a pure helper and the component wiring is pinned by
 * source contract: combobox input + listbox options +
 * aria-activedescendant, mouse pick and the 150ms blur-close preserved.
 */

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const picker = read("../src/lib/components/trading/ItemPicker.svelte");

describe("item picker keyboard math (pure)", () => {
  it("ArrowDown from none lands on the first, then advances and wraps", () => {
    expect(moveActiveIndex(-1, 1, 3)).toBe(0);
    expect(moveActiveIndex(0, 1, 3)).toBe(1);
    expect(moveActiveIndex(2, 1, 3)).toBe(0);
  });

  it("ArrowUp from none lands on the last, then retreats and wraps", () => {
    expect(moveActiveIndex(-1, -1, 3)).toBe(2);
    expect(moveActiveIndex(2, -1, 3)).toBe(1);
    expect(moveActiveIndex(0, -1, 3)).toBe(2);
  });

  it("empty result sets have no active option", () => {
    expect(moveActiveIndex(-1, 1, 0)).toBe(-1);
    expect(activeIndexForKey("Home", -1, 0)).toBe(-1);
    expect(activeIndexForKey("End", 0, 0)).toBe(-1);
  });

  it("Home/End jump to the edges; non-navigation keys are ignored", () => {
    expect(activeIndexForKey("Home", 2, 5)).toBe(0);
    expect(activeIndexForKey("End", 1, 5)).toBe(4);
    expect(activeIndexForKey("Enter", 1, 5)).toBeNull();
    expect(activeIndexForKey("Tab", 1, 5)).toBeNull();
    expect(activeIndexForKey("a", 1, 5)).toBeNull();
  });

  it("option ids are stable per listbox + item", () => {
    expect(itemOptionId("item-picker-listbox-7", 123)).toBe("item-picker-listbox-7-option-123");
  });
});

describe("ItemPicker component contract (source)", () => {
  it("input is a combobox tracking the active descendant", () => {
    expect(picker).toContain('role="combobox"');
    expect(picker).toContain("aria-expanded={open}");
    expect(picker).toContain("aria-controls={listboxId}");
    expect(picker).toContain("aria-activedescendant={activeDescendant}");
    expect(picker).toContain('aria-autocomplete="list"');
  });

  it("results are a listbox of options with aria-selected, not tab stops", () => {
    expect(picker).toContain('role="listbox"');
    expect(picker).toContain('role="option"');
    expect(picker).toContain("aria-selected={i === activeIndex}");
    expect(picker).toContain('tabindex="-1"');
    expect(picker).toContain("itemOptionId(listboxId, item.itemId)");
  });

  it("keyboard: arrows via the pure helper, Enter picks, Escape closes", () => {
    expect(picker).toContain("onkeydown={onKeydown}");
    expect(picker).toContain("activeIndexForKey(e.key, activeIndex, results.length)");
    expect(picker).toContain('e.key === "Enter"');
    expect(picker).toContain('e.key === "Escape"');
  });

  it("mouse behaviour preserved: mousedown pick + 150ms blur-close", () => {
    expect(picker).toContain("onmousedown={(e) => { e.preventDefault(); pick(item); }}");
    expect(picker).toContain("onblur={() => setTimeout(() => (open = false), 150)}");
    expect(picker).toContain("onmouseenter={() => (activeIndex = i)}");
  });

  it("superseded searches are aborted (AUD-31 wiring)", () => {
    expect(picker).toContain("searchController?.abort()");
    expect(picker).toContain("{ signal: controller.signal }");
  });
});
