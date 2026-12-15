// @vitest-environment jsdom
import { describe, expect, it, vi, afterEach } from "vitest";
import { mount, unmount, tick } from "svelte";
import ItemPicker from "../src/lib/components/trading/ItemPicker.svelte";

/**
 * AUD-36 DOM harness: ItemPicker really mounts in jsdom and keyboard
 * navigation (ArrowDown / Enter / Escape) is asserted on real DOM
 * events — the node-env sibling suite (item-picker.test.ts) pins the
 * pure index math and the source contract; this file pins the wiring
 * (aria-activedescendant, aria-selected, pick-on-Enter) end to end.
 * The catalog endpoint is mocked at the $lib/api boundary; everything
 * else (svelte compilation, combobox/listbox rendering, event
 * handling, debounce) is the real component.
 */

const catalog = vi.hoisted(() => ({
  items: [
    { itemId: 11, name: "Alpha Blade", type: "Weapon", marketPrice: 100, priceUpdatedAt: null },
    { itemId: 22, name: "Beta Blade", type: "Melee", marketPrice: null, priceUpdatedAt: null },
  ],
}));

vi.mock("$lib/api", () => ({
  endpoints: {
    tradingCatalog: vi.fn(async () => catalog.items),
  },
  ApiClientError: class ApiClientError extends Error {
    code = "mock";
  },
}));

type Mounted = ReturnType<typeof mount>;

let mounted: Mounted | null = null;
let target: HTMLDivElement | null = null;

afterEach(async () => {
  if (mounted) await unmount(mounted);
  mounted = null;
  target?.remove();
  target = null;
  vi.clearAllMocks();
});

function mountPicker(onchange: (item: unknown) => void) {
  target = document.createElement("div");
  document.body.appendChild(target);
  mounted = mount(ItemPicker, {
    target,
    props: { onchange: onchange as never, label: "Item", placeholder: "Search items…" },
  });
  const input = target.querySelector<HTMLInputElement>('input[role="combobox"]');
  if (!input) throw new Error("combobox input not rendered");
  return input;
}

async function searchAndOpen(input: HTMLInputElement): Promise<HTMLButtonElement[]> {
  input.focus();
  input.value = "blade";
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
  await vi.waitFor(
    () => {
      expect(document.querySelectorAll('[role="option"]').length).toBe(2);
    },
    { timeout: 4000, interval: 25 },
  );
  await tick();
  return [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
}

async function press(input: HTMLInputElement, key: string): Promise<void> {
  input.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  await tick();
}

describe("ItemPicker DOM (jsdom)", () => {
  it("ArrowDown moves aria-activedescendant through the options", async () => {
    const onchange = vi.fn();
    const input = mountPicker(onchange);
    const options = await searchAndOpen(input);

    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(input.getAttribute("aria-activedescendant")).toBeNull();

    await press(input, "ArrowDown");
    expect(input.getAttribute("aria-activedescendant")).toBe(options[0]!.id);
    expect(options[0]!.getAttribute("aria-selected")).toBe("true");
    expect(options[1]!.getAttribute("aria-selected")).toBe("false");
    // APG combobox: focus stays on the input, never moves to options.
    expect(document.activeElement).toBe(input);

    await press(input, "ArrowDown");
    expect(input.getAttribute("aria-activedescendant")).toBe(options[1]!.id);
    expect(options[1]!.getAttribute("aria-selected")).toBe("true");

    // Wraps back to the first option.
    await press(input, "ArrowDown");
    expect(input.getAttribute("aria-activedescendant")).toBe(options[0]!.id);
    expect(onchange).not.toHaveBeenCalled();
  });

  it("Enter picks the active option, reports it and closes the listbox", async () => {
    const onchange = vi.fn();
    const input = mountPicker(onchange);
    await searchAndOpen(input);

    await press(input, "ArrowDown");
    await press(input, "ArrowDown");
    await press(input, "Enter");

    expect(onchange).toHaveBeenCalledTimes(1);
    expect(onchange.mock.calls[0]![0]).toMatchObject({ itemId: 22, name: "Beta Blade" });
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    expect(input.getAttribute("aria-expanded")).toBe("false");
  });

  it("Escape closes the listbox without picking", async () => {
    const onchange = vi.fn();
    const input = mountPicker(onchange);
    await searchAndOpen(input);

    await press(input, "ArrowDown");
    expect(document.querySelector('[role="listbox"]')).not.toBeNull();

    await press(input, "Escape");
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(input.getAttribute("aria-activedescendant")).toBeNull();
    expect(onchange).not.toHaveBeenCalled();
  });
});
