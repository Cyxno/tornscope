/**
 * Theme resolution (extracted from the 2.14.3 bootstrap, F5-hardened):
 * explicit user choice wins; `auto` follows a Torn light-mode hint on
 * the document/body class, then the OS preference. All document access
 * is null-guarded — theme resolution must never throw, even before
 * <body> exists.
 */

export type CompanionTheme = "graphite" | "paper" | "ink";

export function resolveTheme(setting: string, doc: Document = document): CompanionTheme {
  if (setting === "paper" || setting === "ink" || setting === "graphite") return setting;
  const classNames = `${doc.documentElement?.className ?? ""} ${doc.body?.className ?? ""}`;
  if (/\blight\b/i.test(classNames)) return "paper";
  try {
    return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "paper" : "graphite";
  } catch {
    return "graphite";
  }
}
