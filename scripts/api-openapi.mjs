#!/usr/bin/env node
/**
 * The `/v1` OpenAPI document and its compatibility promise (INTEGRATION-API-PLAN D-API13, D-API14; API-4a).
 *
 *   node scripts/api-openapi.mjs              write docs/api/openapi.v1.json from the Zod contracts
 *   node scripts/api-openapi.mjs --check      fail when the committed file is stale, or when it breaks
 *                                             main's (scripts/lib/openapiCompat.mjs says what breaks)
 *   node scripts/api-openapi.mjs --self-test  prove every compatibility rule fires
 *
 * The comparison is against MAIN'S COMMITTED SPEC, not against this branch's: a PR regenerates the file
 * with its change in it, so comparing a branch with itself would pass everything. Main's copy is read
 * at the base `scripts/lib/gitBaseRef.mjs` finds (CI pins it to the pull request's base sha). No spec on
 * main yet — the PR that creates it — is nothing to break, and says so.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { baseRef } from "./lib/gitBaseRef.mjs";
import { compatProblems, selfTest } from "./lib/openapiCompat.mjs";

const ROOT = new URL("..", import.meta.url).pathname;
const REL = "docs/api/openapi.v1.json";
const TARGET = join(ROOT, REL);
const CHANGELOG = join(ROOT, "docs/api/CHANGELOG.md");

if (process.argv.includes("--self-test")) {
  const { cases, failures } = selfTest();
  if (failures.length) {
    console.error(`✗ api-compat self-test — ${failures.length} of ${cases} cases wrong:\n  ${failures.join("\n  ")}`);
    process.exit(1);
  }
  console.log(`✓ api-compat self-test — ${cases} cases, every rule fires as intended.`);
  process.exit(0);
}

const freshDir = mkdtempSync(join(tmpdir(), "api-openapi-"));
const fresh = join(freshDir, "openapi.v1.json");
const freshChangelog = join(freshDir, "CHANGELOG.md");
execFileSync("pnpm", ["--silent", "--filter", "@silvicom/api", "exec", "tsx", "src/scripts/apiOpenApi.ts", fresh, freshChangelog], {
  cwd: ROOT,
  stdio: ["ignore", "ignore", "inherit"],
  env: { ...process.env, NODE_ENV: "test" },
});
const next = readFileSync(fresh, "utf8");
const nextChangelog = readFileSync(freshChangelog, "utf8");

if (!process.argv.includes("--check")) {
  mkdirSync(join(ROOT, "docs/api"), { recursive: true });
  writeFileSync(TARGET, next);
  writeFileSync(CHANGELOG, nextChangelog);
  console.log(`✓ wrote ${REL} and docs/api/CHANGELOG.md`);
  process.exit(0);
}

const problems = [];
if (!existsSync(TARGET) || readFileSync(TARGET, "utf8") !== next) {
  problems.push(`${REL} is stale: run \`pnpm gen:api-openapi\` and commit it.`);
}
if (!existsSync(CHANGELOG) || readFileSync(CHANGELOG, "utf8") !== nextChangelog) {
  problems.push("docs/api/CHANGELOG.md is stale or hand-edited: edit packages/shared/src/publicApi/changelog.ts, then `pnpm gen:api-openapi`.");
}

const base = baseRef({ root: ROOT, pinnedEnv: "API_COMPAT_BASE" });
if (!base) {
  console.error("✗ api-compat: cannot find a merge base against origin/main (CI needs fetch-depth: 0; locally, `git fetch origin`).");
  process.exit(1);
}
let mainSpec = null;
try {
  mainSpec = JSON.parse(execFileSync("git", ["show", `${base}:${REL}`], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
} catch {
  console.log(`  note: main has no ${REL} at ${base.slice(0, 9)} yet — nothing published to break.`);
}
if (mainSpec) {
  const today = new Date().toISOString().slice(0, 10);
  const changelog = nextChangelog;
  for (const p of compatProblems(mainSpec, JSON.parse(next), { today, changelog })) problems.push(`breaks /v1 for partners — ${p}`);
}

if (problems.length) {
  console.error(
    `✗ api-compat — ${problems.length} problem(s):\n  ${problems.join("\n  ")}\n` +
      "  /v1 only grows. Deprecate first (deprecated + x-sunset ≥ 6 months + a CHANGELOG line), or build /v2 beside it.",
  );
  process.exit(1);
}
console.log(`✓ api-compat ok — ${REL} is current${mainSpec ? " and keeps every promise main's copy made" : ""}.`);
