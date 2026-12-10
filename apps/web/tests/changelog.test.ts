import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CHANGELOG, CHANGELOG_KINDS, changelogReleases, entriesByKind } from "../src/lib/changelog";

/**
 * Changelog contracts (1.0.1): the page is built from ONE structured source
 * of REAL release history — annotated git tags + docs/RELEASE-NOTES-*.md.
 * These tests pin the data shape (latest first, real versions only), the
 * routing, and the navigation wiring (2.13 editorial masthead + Sections).
 */

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const page = read("../src/routes/changelog/+page.svelte");
const nav = read("../src/lib/nav.ts");
const icon = read("../src/lib/components/Icon.svelte");
/**
 * 2.10.1: derive the running version from the root manifest instead of
 * hardcoding it here. A patch bump should never fail this gate for the sole
 * reason that the changelog correctly gained a new leading entry.
 */
const CURRENT_VERSION = JSON.parse(read("../../../package.json")).version as string;

describe("changelog data source", () => {
  it("represents the real release history — every annotated tag, no inventions", () => {
    const versions = CHANGELOG.map((r) => r.version);
    for (const required of ["v0.1.0-beta.1", "v0.1.1", "v0.1.3", "v1.0.0"]) {
      expect(versions, `missing release ${required}`).toContain(required);
    }
    // latest-first: the running (in-progress, not-yet-tagged) release leads
    expect(versions[0]).toBe(CURRENT_VERSION);
    expect(new Set(versions).size).toBe(versions.length);
  });

  it("marks the running release as current and stages every release", () => {
    expect(CHANGELOG.filter((r) => r.current)).toHaveLength(1);
    expect(CHANGELOG.find((r) => r.current)?.version).toBe(CURRENT_VERSION);
    for (const r of CHANGELOG) {
      expect(r.changes.length).toBeGreaterThan(0);
    }
  });

  it("only uses canonical change kinds, grouped in canonical order", () => {
    for (const release of CHANGELOG) {
      for (const change of release.changes) {
        expect(CHANGELOG_KINDS).toContain(change.kind);
      }
    }
    const grouped = entriesByKind(CHANGELOG[0]!);
    const kinds = grouped.map((g) => g.kind);
    expect(kinds).toEqual([...kinds].sort((a, b) => CHANGELOG_KINDS.indexOf(a) - CHANGELOG_KINDS.indexOf(b)));
  });

  it("exposes the history through the public helper", () => {
    expect(changelogReleases()).toBe(CHANGELOG);
  });
});

describe("changelog page + navigation", () => {
  it("the route renders from the structured source (no duplicated release text)", () => {
    expect(page).toContain("changelogReleases()");
    expect(page).toContain("entriesByKind(release)");
    // Release text lives ONLY in lib/changelog.ts — the page must not
    // hardcode release narratives.
    expect(page).not.toMatch(/v1\.0\.0|v0\.1\.3|beta\.1/);
  });

  it("navigation entry exists for desktop rail and mobile sheet", () => {
    expect(nav).toContain('{ href: "/changelog", label: "Changelog", icon: "changelog", section: "system" }');
    expect(icon).toContain("| \"changelog\"");
    expect(icon).toMatch(/changelog: "M/);
  });

  it("the page fits The Ledger header pattern and is responsive-first", () => {
    expect(page).toContain("<PageHeader");
    // Mobile-first stacking with a two-column grouping from md up.
    expect(page).toContain("md:grid-cols-2");
  });

  // 2.13 Editorial (G6): each release is a dated article — double rule,
  // serif version headline (the version is the dateline; the source has
  // no calendar dates and none are invented), the current release marked
  // in words. Presentation pin only; the data-source pins above stand.
  it("editorial: releases as ruled articles with the current release named", () => {
    expect(page).toContain("rule-double");
    expect(page).toContain("Current release");
    expect(page).toContain("fig-caption");
    expect(page).toContain('<p class="kicker">Release</p>');
  });
});
