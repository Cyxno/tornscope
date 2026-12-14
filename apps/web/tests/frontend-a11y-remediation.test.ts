import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chartAriaLabel } from "../src/lib/chart-label";
import { fieldErrorProps, focusFirstInvalidField } from "../src/lib/form-errors";

/**
 * AUD-51 (G-4/G-5/G-6) + AUD-11 UI contract. Web tests are node-only —
 * there is no DOM harness in the lockfile (jsdom/happy-dom appear only
 * as uninstalled optional peers; AUD-36/WS9 owns the harness decision) —
 * so pure helpers are unit-tested directly and component/page wiring is
 * pinned by source contract, the established style of
 * system-page.test.ts / overview-live-status.test.ts.
 */

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

describe("chart accessible name (pure)", () => {
  it("explicit label wins, then option title text, then generic fallback", () => {
    expect(chartAriaLabel({ title: { text: "Energy" } }, "Daily energy")).toBe("Daily energy");
    expect(chartAriaLabel({ title: { text: "Energy" } })).toBe("Energy");
    expect(chartAriaLabel({})).toBe("Chart");
    expect(chartAriaLabel({ title: { text: "  " } }, "  ")).toBe("Chart");
    expect(chartAriaLabel({ title: "Energy" })).toBe("Chart");
  });
});

describe("field error pattern (pure)", () => {
  it("invalid fields get aria-invalid + describedby; valid fields get neither", () => {
    expect(fieldErrorProps(true, "err-1")).toEqual({ "aria-invalid": true, "aria-describedby": "err-1" });
    expect(fieldErrorProps(false, "err-1")).toEqual({ "aria-invalid": undefined, "aria-describedby": undefined });
  });

  it("focus lands on the first [aria-invalid] field, and only there", () => {
    const focus = vi.fn();
    const root = {
      querySelector: (sel: string) => (sel === '[aria-invalid="true"]' ? { focus } : null),
    } as unknown as ParentNode;
    expect(focusFirstInvalidField(root)).toBe(true);
    expect(focus).toHaveBeenCalledTimes(1);

    const empty = { querySelector: () => null } as unknown as ParentNode;
    expect(focusFirstInvalidField(empty)).toBe(false);
  });
});

describe("layout skip-link + main landmark (G-4)", () => {
  const layout = read("../src/routes/+layout.svelte");

  it("skip link is the first focusable element and targets main", () => {
    expect(layout).toContain('href="#main-content"');
    expect(layout).toContain("Skip to main content");
    expect(layout.indexOf('href="#main-content"')).toBeLessThan(layout.indexOf("<Masthead"));
  });

  it("<main> carries the skip target id and tabindex", () => {
    expect(layout).toContain('<main id="main-content" tabindex="-1"');
  });
});

describe("Chart + StateMessage semantics (G-4)", () => {
  it("chart container is role=img with an accessible name, label prop overridable", () => {
    const chart = read("../src/lib/components/Chart.svelte");
    expect(chart).toContain('role="img"');
    expect(chart).toContain("aria-label={ariaLabel}");
    expect(chart).toContain("chartAriaLabel(option, label)");
    expect(chart).toContain("label?: string");
  });

  it("StateMessage error variant announces via role=alert; others stay quiet", () => {
    const msg = read("../src/lib/components/StateMessage.svelte");
    expect(msg).toContain('role={state === "error" ? "alert" : undefined}');
  });
});

describe("dashboard clock hidden-pause (G-6)", () => {
  const clock = read("../src/lib/dashboard-clock.svelte.ts");

  it("ticker pauses while hidden and resumes (reanchored) on return", () => {
    expect(clock).toContain("visibilitychange");
    expect(clock).toContain("document.hidden");
    expect(clock).toContain("stopTicker()");
    expect(clock).toContain("clearInterval(ticker)");
    expect(clock).toContain("startTicker()");
  });
});

describe("LiveStatusStrip polling (G-5)", () => {
  const strip = read("../src/lib/components/editorial/LiveStatusStrip.svelte");

  it("polls on an interval, resumes on visibility, cleans up both", () => {
    expect(strip).toContain("POLL_MS = 60_000");
    expect(strip).toContain("setInterval");
    expect(strip).toContain("visibilitychange");
    expect(strip).toContain("clearInterval(poll)");
    expect(strip).not.toContain("never polls");
  });

  it("overlapping loads are skipped in-flight", () => {
    expect(strip).toContain("if (loadInFlight) return;");
    expect(strip).toContain("loadStrip");
  });
});

describe("settings busy-guards + field errors (G-4/G-5)", () => {
  const settings = read("../src/routes/settings/+page.svelte");

  it("remove() is busy-guarded (re-entry + disabled button + label)", () => {
    expect(settings).toContain("removingKey");
    expect(settings).toContain("if (removingKey) return;");
    expect(settings).toContain("disabled={removingKey}");
    expect(settings).toContain("Disconnecting…");
  });

  it("API key errors couple to the field and move focus to it", () => {
    expect(settings).toContain('fieldErrorProps(keyFieldError !== null, "api-key-field-error")');
    expect(settings).toContain('id="api-key-field-error" role="alert"');
    expect(settings).toContain("focusFirstInvalidField(document)");
  });

  it("failed decision-prefs save rolls back instead of silently keeping the unsaved value", () => {
    expect(settings).toContain("were not saved");
    expect(settings).toContain("decisionsPrefs = previous");
  });
});

describe("discord channel form field errors (G-4 generic pattern)", () => {
  const channels = read("../src/lib/components/alerts/AlertsChannels.svelte");

  it("webhook URL errors couple to the input and move focus", () => {
    expect(channels).toContain('fieldErrorProps(urlError !== null, "discord-webhook-error")');
    expect(channels).toContain("focusFirstInvalidField(document)");
  });
});

describe("companion token form (AUD-11) + revoke busy-guard (G-5)", () => {
  const companion = read("../src/lib/components/settings/CompanionSettings.svelte");

  it("expiry defaults to 90 days explicitly, with a labelled never-expires opt-out", () => {
    expect(companion).toContain('let expiresDays = $state("90")');
    expect(companion).toContain('<option value="90">Expires in 90 days (default)</option>');
    expect(companion).toContain('<option value="never">Never expires (explicit opt-out)</option>');
    expect(companion).toContain("90 days by default");
    expect(companion).not.toContain('<option value="">Never expires</option>');
  });

  it("opt-out is sent as explicit null", () => {
    expect(companion).toContain('expiresDays === "never" ? null');
  });

  it("revoke is busy-guarded and the error summary announces", () => {
    expect(companion).toContain("revokingId");
    expect(companion).toContain("if (revokingId !== null) return;");
    expect(companion).toContain("Revoking…");
    expect(companion).toContain('<p role="alert"');
  });
});

describe("overlapping-load guards (G-5)", () => {
  it("insights: seq guard + abort signal + keep-data on failed refresh", () => {
    const page = read("../src/routes/insights/+page.svelte");
    expect(page).toContain("createLoadGuard()");
    expect(page).toContain("guard.begin()");
    expect(page).toContain("guard.signal(seq)");
    expect(page).toContain("Promise.allSettled");
    expect(page).toContain("if (!data) error = errText(err)");
  });

  it("sync: poll skips while in-flight and keeps loaded data on poll failure", () => {
    const page = read("../src/routes/sync/+page.svelte");
    expect(page).toContain("if (loadInFlight) return;");
    expect(page).toContain("if (!health) error =");
  });

  it("system: poll skips while in-flight and keeps loaded data on poll failure", () => {
    const page = read("../src/routes/system/+page.svelte");
    expect(page).toContain("if (loadInFlight) return;");
    expect(page).toContain("if (!health) error =");
    expect(page).toContain("sync.finalFailureLine");
  });

  it("AUD-31 restant: every createLoadGuard page threads its signal into its endpoint calls", () => {
    // Range-switch cancellation: begin() aborts the previous controller,
    // so a superseded request dies on the wire instead of only being
    // discarded on arrival. Money has two guards (summary/events),
    // Overview's is todayGuard; the rest share the `guard` name.
    const plain = ["activity", "casino", "combat", "crimes", "drugs", "education", "energy", "faction", "hunting", "progression", "rewards", "timeline", "travel"];
    for (const route of plain) {
      const src = read(`../src/routes/${route}/+page.svelte`);
      expect(src, route).toContain("guard.signal(seq)");
      expect(src, route).toContain("{ signal }");
    }
    const money = read("../src/routes/money/+page.svelte");
    expect(money).toContain("summaryGuard.signal(seq)");
    expect(money).toContain("eventsGuard.signal(seq)");
    const overview = read("../src/routes/overview/+page.svelte");
    expect(overview).toContain("todayGuard.signal(seq)");
    expect(overview).toContain("endpoints.dashboard({");
    expect(overview).toContain("{ signal }");
    const logs = read("../src/routes/logs/+page.svelte");
    expect(logs).toContain("guard.signal(seq)");
    expect(logs).toContain("guard.signal()"); // loadMore borrows the current signal
  });

  it("today: concurrent calls coalesce into one follow-up load", () => {
    const page = read("../src/routes/today/+page.svelte");
    expect(page).toContain("if (loadInFlight) {");
    expect(page).toContain("loadAgain = true;");
    expect(page).toContain("void load();");
  });
});
