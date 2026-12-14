/**
 * Pure keyboard-navigation logic for the ItemPicker combobox (AUD-32 / G-2).
 *
 * The picker renders results as a listbox; the text input keeps focus and
 * tracks the active option via `aria-activedescendant` (the APG combobox
 * pattern), so arrow keys move the active descendant without moving DOM
 * focus — blur behaviour (the 150ms close) is untouched.
 *
 * Kept free of runes so the root vitest suite (node env, no DOM harness)
 * can unit-test the index arithmetic directly; the component test pins
 * the wiring by source contract.
 */

/** Move the active option by one (wrapping). From "none" (-1) ArrowDown
 *  lands on the first option, ArrowUp on the last. */
export function moveActiveIndex(current: number, delta: 1 | -1, count: number): number {
  if (count <= 0) return -1;
  if (current < 0 || current >= count) return delta === 1 ? 0 : count - 1;
  return (current + delta + count) % count;
}

/** Resolve an index for a navigation key; null = not a navigation key
 *  (the caller leaves index and default behaviour alone). */
export function activeIndexForKey(
  key: string,
  current: number,
  count: number,
): number | null {
  switch (key) {
    case "ArrowDown":
      return moveActiveIndex(current, 1, count);
    case "ArrowUp":
      return moveActiveIndex(current, -1, count);
    case "Home":
      return count > 0 ? 0 : -1;
    case "End":
      return count > 0 ? count - 1 : -1;
    default:
      return null;
  }
}

/** DOM id for the option at `index` — the input's aria-activedescendant. */
export function itemOptionId(listboxId: string, itemId: number): string {
  return `${listboxId}-option-${itemId}`;
}
