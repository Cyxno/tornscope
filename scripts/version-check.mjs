#!/usr/bin/env node
/**
 * TornScope version + toolchain coherence check (V1.0 hardening).
 *
 * One authoritative validator so release tooling (release-preflight.sh) and
 * humans check the same things:
 *
 *   1. VERSION COHERENCE — the root package.json version is canonical; every
 *      workspace package must match it exactly. (The actual release version
 *      bump happens during release engineering; this check only proves the
 *      tree is internally consistent whatever the version is.)
 *
 *   2. PACKAGE-MANAGER COHERENCE — the root package.json `packageManager`
 *      field is the single pnpm pin. Dockerfiles (corepack prepare) and the
 *      GitHub Actions workflow must use the same version, so a lockfile can
 *      never be resolved by two different pnpm majors.
 *
 *   3. DOCS VERSION CLAIMS (AUD-29) — the version claims operators read
 *      first must name the canonical root version: README's "Current
 *      production release" line and its `/releases/tag/v…` links,
 *      docs/README.md's "Latest release notes", and the active
 *      TORNSCOPE_VERSION pin in .env.example. (Historical release-notes
 *      files/links elsewhere are evidence, not claims, and stay exempt.)
 *
 * Usage: node scripts/version-check.mjs [--json]
 * Exits 0 when coherent; 1 with a human-readable problem list otherwise.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (p) => JSON.parse(readFileSync(join(root, p), "utf8"));

const problems = [];
const info = [];

// ---- 1. Version coherence -------------------------------------------------
const rootPkg = read("package.json");
// The Companion userscript is versioned independently of the TornScope app
// (its own release line: 2.15.x while the app stays on its own version).
// It is therefore excluded from app coherence below and instead checked
// for presence + semver shape here; banner==manifest coherence for the
// built bundle is enforced by scripts/ci/companion-bundle-check.mjs.
const workspacePaths = [
  "apps/api",
  "apps/web",
  "apps/worker",
  "packages/shared",
  "packages/analytics",
  "packages/database",
  "packages/torn-api",
];
const mismatched = workspacePaths.filter((p) => read(`${p}/package.json`).version !== rootPkg.version);
if (mismatched.length > 0) {
  problems.push(`version mismatch with root ${rootPkg.version}: ${mismatched.join(", ")}`);
} else {
  info.push(`all ${workspacePaths.length + 1} app package versions == ${rootPkg.version}`);
}
const companionVersion = read("apps/companion/package.json").version;
if (!/^\d+\.\d+\.\d+$/.test(companionVersion ?? "")) {
  problems.push(`apps/companion version ${JSON.stringify(companionVersion)} is not a plain x.y.z version`);
} else {
  info.push(`companion independently versioned: ${companionVersion}`);
}

// ---- 2. Package-manager coherence ------------------------------------------
const packageManager = rootPkg.packageManager ?? "";
const pinMatch = /^pnpm@(\d+\.\d+\.\d+)(\+.*)?$/.exec(packageManager);
if (!pinMatch) {
  problems.push(`root package.json missing a "packageManager": "pnpm@<exact-version>" pin (found: ${JSON.stringify(packageManager)})`);
}
const pnpmPin = pinMatch?.[1];

if (pnpmPin) {
  const dockerfiles = ["docker/api.Dockerfile", "docker/web.Dockerfile", "docker/worker.Dockerfile"];
  for (const df of dockerfiles) {
    const text = readFileSync(join(root, df), "utf8");
    if (!text.includes(`pnpm@${pnpmPin}`)) {
      problems.push(`${df} does not prepare pnpm@${pnpmPin} (packageManager pin drift)`);
    }
  }

  const ciPath = join(root, ".github", "workflows", "ci.yml");
  const ci = readFileSync(ciPath, "utf8");
  // Tolerates comment lines between `with:` and the `version:` key.
  const ciVersion = /pnpm\/action-setup@[^\s#]+[^\n]*[\s\S]*?version:\s*(\S+)/.exec(ci)?.[1];
  if (!ciVersion) {
    problems.push(".github/workflows/ci.yml does not pin a pnpm version for pnpm/action-setup");
  } else if (ciVersion !== pnpmPin) {
    problems.push(`CI pnpm ${ciVersion} != packageManager pin ${pnpmPin}`);
  }

  // Lockfile must be readable by the pinned major.
  const lockfileMajor = parseInt(readFileSync(join(root, "pnpm-lock.yaml"), "utf8").match(/lockfileVersion:\s*'([^'.]+)/)?.[1] ?? "0", 10);
  const pnpmMajor = parseInt(pnpmPin.split(".")[0], 10);
  if (!(pnpmMajor >= 9 && lockfileMajor === 9)) {
    problems.push(`pnpm-lock.yaml lockfileVersion ${lockfileMajor} is not known to work with pnpm ${pnpmMajor}`);
  }
  if (problems.length === 0) info.push(`pnpm ${pnpmPin} coherent across package.json, Dockerfiles and CI (lockfile v${lockfileMajor})`);
}

// ---- 3. Docs version claims -------------------------------------------------
const readme = readFileSync(join(root, "README.md"), "utf8");
const prodClaim = /Current production release:\s*\*\*(\d+\.\d+\.\d+)\*\*/.exec(readme)?.[1];
if (!prodClaim) {
  problems.push("README.md has no 'Current production release: **x.y.z**' claim for the version check to verify");
} else if (prodClaim !== rootPkg.version) {
  problems.push(`README.md production-release claim ${prodClaim} != root version ${rootPkg.version} (AUD-29: stale claim)`);
}
for (const tag of readme.matchAll(/\/releases\/tag\/v(\d+\.\d+\.\d+)/g)) {
  if (tag[1] !== rootPkg.version) {
    problems.push(`README.md release link v${tag[1]} != root version ${rootPkg.version} (AUD-29: stale claim)`);
  }
}
const docsReadme = readFileSync(join(root, "docs", "README.md"), "utf8");
const latestNotes = /Latest release notes:\s*\[(\d+\.\d+\.\d+)/.exec(docsReadme)?.[1];
if (!latestNotes) {
  problems.push("docs/README.md has no 'Latest release notes: [x.y.z' claim for the version check to verify");
} else if (latestNotes !== rootPkg.version) {
  problems.push(`docs/README.md latest-release-notes claim ${latestNotes} != root version ${rootPkg.version} (AUD-29: stale claim)`);
}
const envExample = readFileSync(join(root, ".env.example"), "utf8");
const envPin = /^TORNSCOPE_VERSION=(\S+)/m.exec(envExample)?.[1];
if (!envPin) {
  problems.push(".env.example has no active TORNSCOPE_VERSION= pin for the version check to verify");
} else if (envPin !== "latest" && envPin !== rootPkg.version) {
  problems.push(`.env.example TORNSCOPE_VERSION=${envPin} != root version ${rootPkg.version} (AUD-29: stale claim)`);
}
if (problems.length === 0) info.push(`docs version claims (README, docs/README, .env.example) == ${rootPkg.version}`);

if (process.argv.includes("--json")) {
  console.log(JSON.stringify({ ok: problems.length === 0, version: rootPkg.version, pnpm: pnpmPin, problems, info }, null, 2));
} else {
  for (const line of info) console.log(`  ok: ${line}`);
  for (const line of problems) console.error(`  FAIL: ${line}`);
}

if (problems.length > 0) process.exit(1);
