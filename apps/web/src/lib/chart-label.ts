/**
 * Accessible name for a Chart container (AUD-51 / G-4).
 *
 * ECharts renders to a bare <canvas> inside a plain <div>: screen readers
 * got an unlabelled box with no role and no text alternative. The Chart
 * wrapper now exposes role="img" with an aria-label — explicit `label`
 * prop wins, then the option's own title text, then a generic fallback.
 * Pure and runes-free so the root vitest suite can pin it (charts.ts
 * itself reads reactive appearance state and cannot load under node).
 */
export function chartAriaLabel(
  option: Record<string, unknown>,
  label?: string | null,
): string {
  const explicit = label?.trim();
  if (explicit) return explicit;
  const title = option["title"] as { text?: unknown } | undefined;
  if (title && typeof title.text === "string" && title.text.trim()) return title.text.trim();
  return "Chart";
}
