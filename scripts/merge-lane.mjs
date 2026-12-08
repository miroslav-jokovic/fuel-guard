#!/usr/bin/env node
/**
 * The merge lane: merges pull requests into main ONE AT A TIME, and only when the merge GitHub would make
 * right now has exactly the tree a green CI run proved (docs/plans/ship-pipeline/MERGE-LANE-PLAN.md).
 *
 *   pnpm merge-lane 3146 3150 3151            # plan only: what the lane would do with each, in order
 *   pnpm merge-lane --merge 3146 3150 3151    # do it: bring each up to date, wait for its CI, merge
 *   pnpm merge-lane --merge --audit 3146      # also require the `audit` status on the PR's own changes
 *   node scripts/merge-lane.mjs --self-test   # the decision rules against fixtures (lint:merge-lane)
 *
 * WHY. Main's branch protection is `strict: false` and this repository cannot have GitHub's merge queue
 * (it needs an organisation-owned repository; CI-FEEDBACK-LOOP-V2-PLAN D-CIF6). So two PRs that are each
 * green can merge minutes apart and break main together — and a merge to main deploys to staging. The
 * lane is the missing queue: a PR merges only if `ci/tested-tree` on its head (posted by ci.yml's
 * `build`, the tree of the merge that run tested) equals the tree of the merge GitHub would make now.
 * If main has moved, the lane brings the branch up to date and waits for CI again. That equality is the
 * same question `require-ci-green/tested-tree.sh` asks before a deploy, so a lane merge is also one
 * main's own CI and migrate-staging can reuse instead of running everything again.
 *
 * WHY A SCRIPT AND NOT A WORKFLOW. A merge made with a workflow's GITHUB_TOKEN does not trigger other
 * workflows: main's CI, migrate.yml and image.yml would never see it, and staging would silently stop
 * following main. The lane runs with the gh login of whoever runs it, exactly as today's merges do.
 *
 * What it never does: merge a PR that touches a sensitive path (the owner merges those by hand — the list
 * is SENSITIVE below), resolve a conflict, renumber a migration, re-run or skip a check, or squash (a
 * squash commit has no parent carrying the PR's proof, so tested-tree.sh could not reuse it).
 * State lives on GitHub, not here: every step re-reads the PR, so a lane killed at any point is simply
 * run again, and a PR it already merged is reported as merged.
 */
import { execFileSync, spawnSync } from "node:child_process";

export const MAIN = "main";
/** How long the lane waits on one PR (its CI after an update, GitHub computing mergeability). */
const WAIT_LIMIT_MS = 45 * 60_000;
const POLL_MS = 30_000;

/**
 * Paths a lane merge never carries: the rules the work is judged by, and the machinery that ships it.
 * An agent may propose a change to them (CLAUDE.md: a new gate is added to ci.yml in the same PR), but
 * the owner reads and merges it. One GitHub identity runs both the lane and the agents today, so this is
 * the lane's rule, not GitHub's: MERGE-LANE-PLAN Q-ML1 has what would enforce it on GitHub's side.
 */
export const SENSITIVE = [
  [/^\.github\//, "CI, deploy and release workflows"],
  [/^infra\//, "servers and their settings"],
  [/^\.claude\//, "agent permissions and hooks"],
  [/(^|\/)CLAUDE\.md$/, "the rules agents work by"],
  [/^package\.json$/, "the gate list (every lint:* script)"],
  [/^scripts\/(check-[^/]+|scan-secrets\.mjs|ci-local\.mjs|merge-lane\.mjs)$/, "a gate or the merge lane itself"],
  [/^\.gitleaks\.toml$/, "the secret scanner's exemptions"],
];
/**
 * Migration statements the owner reads before they merge. `alter role`: production's PostgREST rejected
 * a role setting staging accepted (INCIDENT-2026-11-15-WORK-MEM.md). Drops and renames: the deploy
 * window (MIGRATION-DISCIPLINE.md) makes them multi-release work that no single PR can show is safe.
 */
export const SENSITIVE_SQL = [
  [/\balter\s+role\b/i, "changes a database role (tested against production, CLAUDE.md)"],
  [/\bdrop\s+(table|column)\b/i, "drops a table or column"],
  [/\brename\s+(column|to)\b/i, "renames a table or column"],
];
const MIGRATION = /^supabase\/migrations\/(\d+)_[^/]+\.sql$/;

/** The files of a PR the owner must merge, each with why. A migration whose patch GitHub withheld is one. */
export function sensitiveFiles(files) {
  const out = [];
  for (const f of files) {
    const path = SENSITIVE.find(([re]) => re.test(f.filename));
    if (path) { out.push({ file: f.filename, why: path[1] }); continue; }
    if (!MIGRATION.test(f.filename) || f.status === "removed") continue;
    if (typeof f.patch !== "string") { out.push({ file: f.filename, why: "a migration GitHub shows no diff for" }); continue; }
    const added = f.patch.split("\n").filter((l) => l.startsWith("+")).join("\n");
    const sql = SENSITIVE_SQL.find(([re]) => re.test(added));
    if (sql) out.push({ file: f.filename, why: sql[1] });
  }
  return out;
}

/**
 * Migrations the PR adds whose number is not above every migration on main — a duplicate makes one file
 * invisible to the ledger (lint:migrations), and an older number is applied out of order. The lane does
 * not renumber: tests and plans cite migration numbers, so the coder renumbers and the lane re-checks.
 */
export function migrationClash(files, mainNumbers) {
  const top = mainNumbers.length ? Math.max(...mainNumbers) : 0;
  const added = files.filter((f) => f.status === "added" || f.status === "renamed")
    .map((f) => f.filename.match(MIGRATION)).filter(Boolean).map((m) => Number(m[1]));
  const clash = added.filter((n) => n <= top);
  return clash.length ? { clash, next: top + 1 } : null;
}

/**
 * What the lane does with one PR now. Pure: every fact is read from GitHub by the caller.
 *   done   — already merged;      stop   — the lane cannot merge it (why says who acts);
 *   wait   — GitHub or CI is still working;    update — main moved since CI proved it: bring it up to date;
 *   merge  — the merge now is the tree CI proved.
 */
export function decide(f) {
  const { pr } = f;
  if (pr.merged) return { act: "done", why: `already merged as ${short(pr.mergeCommitSha)}` };
  if (pr.state !== "open") return { act: "stop", why: "closed without merging" };
  if (pr.baseRef !== MAIN) return { act: "stop", why: `targets ${pr.baseRef}, not ${MAIN} (releases go through release.yml)` };
  if (!pr.sameRepo) return { act: "stop", why: "comes from a fork: its CI posts no tested tree" };
  if (pr.draft) return { act: "stop", why: "is a draft" };
  if (f.sensitive.length) return { act: "stop", why: `owner merges by hand: ${f.sensitive.map((s) => `${s.file} (${s.why})`).join("; ")}` };
  if (f.migrations) return { act: "stop", why: `coder renumbers: migration ${f.migrations.clash.join(", ")} is not above main's; next free is ${String(f.migrations.next).padStart(4, "0")}` };
  if (pr.mergeable === null) return { act: "wait", why: "whether it merges cleanly is not known yet" };
  if (pr.mergeable === false) return { act: "stop", why: "coder resolves the conflicts with main" };
  if (!f.build || f.build.status !== "completed") return { act: "wait", why: `CI is running on ${short(pr.headSha)}` };
  if (f.build.conclusion !== "success") return { act: "stop", why: `coder fixes CI: build is ${f.build.conclusion} on ${short(pr.headSha)}` };
  if (!f.testedTree) return { act: "stop", why: `build is green on ${short(pr.headSha)} but posted no ci/tested-tree, so there is nothing to compare` };
  if (f.requireAudit && !f.audited) return { act: "stop", why: "auditor reviews it: no `audit` success on the PR's own changes" };
  if (f.testedTree !== f.mergeTree) return { act: "update", why: `main moved since CI tested ${short(pr.headSha)}` };
  return { act: "merge", why: `the merge now is tree ${short(f.mergeTree)}, the one CI proved` };
}

/** After a merge: whether main got the tree CI proved. If not, main moved during the merge (D-ML9). Pure. */
export function mergedOnto(testedTree, mergedTree, mergeSha) {
  if (mergedTree === testedTree) return { act: "done", why: `merged as ${short(mergeSha)}, tree ${short(mergedTree)} as CI proved` };
  return { act: "stop", why: `merged as ${short(mergeSha)}, but main moved during the merge: tree ${short(mergedTree)} is not the proven ${short(testedTree)}, so main's CI runs in full — watch it` };
}

const short = (sha) => (sha ? String(sha).slice(0, 7) : "?");

// ── GitHub and git (everything below reads or writes; the rules above do not) ──────────────────────────

const gh = (args) => execFileSync("gh", ["api", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const ghJson = (path) => JSON.parse(gh([path]));
const git = (...a) => execFileSync("git", a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function repoSlug() {
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
  const m = git("remote", "get-url", "origin").match(/github\.com[/:]([^/]+\/[^/]+?)(\.git)?$/);
  if (!m) throw new Error("cannot tell the repository from origin; set GITHUB_REPOSITORY=owner/repo");
  return m[1];
}

function prFiles(repo, n) {
  const all = [];
  for (let page = 1; page <= 30; page++) {
    const batch = ghJson(`repos/${repo}/pulls/${n}/files?per_page=100&page=${page}`);
    all.push(...batch);
    if (batch.length < 100) return all;
  }
  throw new Error(`PR #${n} lists over 3,000 files; GitHub stops there, so the lane cannot see all of them`);
}

/** Main's migration numbers, from main as it is on GitHub now. */
function mainMigrationNumbers() {
  git("fetch", "--quiet", "origin", MAIN);
  return git("ls-tree", "--name-only", `origin/${MAIN}`, "supabase/migrations/")
    .split("\n").map((p) => p.match(MIGRATION)).filter(Boolean).map((m) => Number(m[1]));
}

/** The newest `build` check run on a commit, from GitHub Actions. */
function buildCheck(repo, sha) {
  const runs = ghJson(`repos/${repo}/commits/${sha}/check-runs?check_name=build&per_page=100`).check_runs
    .filter((r) => r.app?.slug === "github-actions").sort((a, b) => b.id - a.id);
  return runs[0] ? { status: runs[0].status, conclusion: runs[0].conclusion } : null;
}

/** The newest status of `context` on a commit (GitHub lists newest first), optionally from one creator. */
function status(repo, sha, context, creator) {
  const all = ghJson(`repos/${repo}/commits/${sha}/statuses?per_page=100`);
  return all.find((s) => s.context === context && (!creator || s.creator?.login === creator)) ?? null;
}

const treeOf = (repo, sha) => ghJson(`repos/${repo}/git/commits/${sha}`).tree.sha;

/**
 * The merge of `head` into main as main is on GitHub NOW, computed here by git: its tree, or null when it
 * conflicts. NOT the PR's `merge_commit_sha`: GitHub recomputes that lazily, and on 2026-12-08 it still
 * named the merge onto the previous main 46 s after #3144 had moved main, with `mergeable: true` — the
 * lane's first run merged #3146 onto a tree no CI had tested (MERGE-LANE-PLAN D-ML9). A clean three-way
 * merge is deterministic, so git's tree is the tree GitHub's merge commit gets if main does not move.
 */
function mergeNow(n, head) {
  git("fetch", "--quiet", "origin", MAIN, `pull/${n}/head`);
  const main = git("rev-parse", `origin/${MAIN}`);
  const r = spawnSync("git", ["merge-tree", "--write-tree", main, head], { encoding: "utf8" });
  if (r.status === 0) return { main, tree: r.stdout.split("\n")[0].trim() };
  if (r.status === 1) return { main, tree: null }; // conflicts
  throw new Error(`git merge-tree failed: ${(r.stderr || "").trim().split("\n")[0]}`);
}

/**
 * Whether the auditor's `audit` success covers the PR's own changes at `sha`: it is on `sha`, or `sha` is a
 * merge that only brought main in — git's own clean merge of its two parents gives exactly its tree, so
 * it changed nothing the auditor did not read — and the audit is on its first parent. Fails closed: a
 * history this clone cannot reach reads as not audited.
 */
function audited(repo, n, sha) {
  try { git("fetch", "--quiet", "origin", `pull/${n}/head`, MAIN); } catch { return false; }
  for (let at = sha, depth = 0; depth < 20; depth++) {
    if (status(repo, at, "audit")?.state === "success") return true;
    const parents = git("rev-list", "--parents", "-n", "1", at).split(" ").slice(1);
    if (parents.length !== 2) return false;
    let clean;
    try { clean = git("merge-tree", "--write-tree", parents[0], parents[1]).split("\n")[0]; } catch { return false; }
    if (clean !== git("rev-parse", `${at}^{tree}`)) return false;
    at = parents[0];
  }
  return false;
}

function facts(repo, n, requireAudit) {
  const p = ghJson(`repos/${repo}/pulls/${n}`);
  const pr = {
    number: n, state: p.state, merged: p.merged, draft: p.draft, baseRef: p.base.ref, headSha: p.head.sha,
    sameRepo: p.head.repo?.full_name === repo, mergeable: null, mergeCommitSha: p.merge_commit_sha,
  };
  const f = { pr, sensitive: [], migrations: null, build: null, testedTree: null, mergeTree: null, requireAudit, audited: false };
  if (pr.merged || pr.state !== "open") return f;
  const files = prFiles(repo, n);
  f.sensitive = sensitiveFiles(files);
  f.migrations = migrationClash(files, mainMigrationNumbers());
  f.build = buildCheck(repo, pr.headSha);
  f.testedTree = status(repo, pr.headSha, "ci/tested-tree", "github-actions[bot]")?.description ?? null;
  const now = mergeNow(n, pr.headSha);
  f.main = now.main;
  f.mergeTree = now.tree;
  pr.mergeable = now.tree !== null;
  if (requireAudit) f.audited = audited(repo, n, pr.headSha);
  return f;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (n, d) => console.log(`${new Date().toISOString().slice(11, 19)}  #${n}  ${d.act.padEnd(6)} ${d.why}`);

/** One PR through the lane. Returns its last decision. */
async function runOne(repo, n, { write, requireAudit }) {
  const started = Date.now();
  let lastHead = null;
  for (;;) {
    const f = facts(repo, n, requireAudit);
    const d = decide(f);
    say(n, d);
    if (!write || d.act === "done" || d.act === "stop") return d;
    if (Date.now() - started > WAIT_LIMIT_MS) return { act: "stop", why: `still not mergeable after ${WAIT_LIMIT_MS / 60_000} min; last: ${d.why}` };
    if (d.act === "update") {
      if (lastHead === f.pr.headSha) { await sleep(POLL_MS); continue; } // asked already; GitHub has not moved the head yet
      gh(["-X", "PUT", `repos/${repo}/pulls/${n}/update-branch`, "-f", `expected_head_sha=${f.pr.headSha}`]);
      lastHead = f.pr.headSha;
    } else if (d.act === "merge") {
      // Main must still be the main the tree was computed on. Merges outside the lane can move it at any
      // moment, so this narrows the race to the seconds between here and GitHub's merge; mergedOnto() below
      // reports if it was lost anyway. `sha` makes GitHub refuse if the HEAD moved; a refusal is read again.
      git("fetch", "--quiet", "origin", MAIN);
      if (git("rev-parse", `origin/${MAIN}`) !== f.main) { console.log("          main moved while deciding; reading again"); continue; }
      let merged;
      try {
        merged = JSON.parse(gh(["-X", "PUT", `repos/${repo}/pulls/${n}/merge`, "-f", "merge_method=merge", "-f", `sha=${f.pr.headSha}`]));
      } catch (e) {
        console.log(`          GitHub refused the merge (${String(e.stderr || e.message).trim().split("\n")[0]}); reading the PR again`);
        continue;
      }
      const result = mergedOnto(f.testedTree, treeOf(repo, merged.sha), merged.sha);
      say(n, result);
      return result;
    }
    await sleep(POLL_MS);
  }
}

// ── Self-test (lint:merge-lane, run in CI's gates job) ──────────────────────────────────────────────────

function selfTest() {
  const base = {
    pr: { number: 1, state: "open", merged: false, draft: false, baseRef: "main", headSha: "a".repeat(40), sameRepo: true, mergeable: true, mergeCommitSha: "m".repeat(40) },
    sensitive: [], migrations: null, build: { status: "completed", conclusion: "success" },
    testedTree: "t1", mergeTree: "t1", requireAudit: false, audited: false,
  };
  const at = (patch) => ({ ...base, ...patch, pr: { ...base.pr, ...(patch.pr ?? {}) } });
  const cases = [
    ["the merge now is the proven tree", at({}), "merge"],
    ["main moved since CI", at({ mergeTree: "t2" }), "update"],
    ["already merged", at({ pr: { merged: true, state: "closed" } }), "done"],
    ["closed", at({ pr: { state: "closed" } }), "stop"],
    ["the release PR", at({ pr: { baseRef: "production" } }), "stop"],
    ["a fork", at({ pr: { sameRepo: false } }), "stop"],
    ["a draft", at({ pr: { draft: true } }), "stop"],
    ["a sensitive file", at({ sensitive: [{ file: ".github/workflows/ci.yml", why: "x" }] }), "stop"],
    ["a migration clash", at({ migrations: { clash: [700], next: 741 } }), "stop"],
    ["mergeability unknown", at({ pr: { mergeable: null }, mergeTree: null }), "wait"],
    ["conflicts", at({ pr: { mergeable: false }, mergeTree: null }), "stop"],
    ["no build yet", at({ build: null }), "wait"],
    ["build running", at({ build: { status: "in_progress", conclusion: null } }), "wait"],
    ["build red", at({ build: { status: "completed", conclusion: "failure" } }), "stop"],
    ["build cancelled is not green", at({ build: { status: "completed", conclusion: "cancelled" } }), "stop"],
    ["green but no tested tree", at({ testedTree: null }), "stop"],
    ["audit required, absent", at({ requireAudit: true }), "stop"],
    ["audit required, absent, even when stale", at({ requireAudit: true, mergeTree: "t2" }), "stop"],
    ["audit required, present", at({ requireAudit: true, audited: true }), "merge"],
    ["conflicts outrank a stale tree", at({ pr: { mergeable: false }, mergeTree: null, testedTree: "t1" }), "stop"],
  ];
  let bad = 0;
  for (const [name, f, want] of cases) {
    const got = decide(f).act;
    if (got !== want) { bad++; console.error(`✗ decide: ${name}: wanted ${want}, got ${got}`); }
  }
  const file = (filename, patch, st = "added") => ({ filename, status: st, patch });
  const sens = [
    [[file(".github/workflows/ci.yml", "+x", "modified")], 1],
    [[file("apps/api/CLAUDE.md", "+x", "modified")], 1],
    [[file("CLAUDE.md", "+x", "modified")], 1],
    [[file("package.json", "+x", "modified")], 1],
    [[file("apps/api/package.json", "+x", "modified")], 0],
    [[file("scripts/check-rls.mjs", "+x", "modified")], 1],
    [[file("scripts/release-train.mjs", "+x", "modified")], 0],
    [[file("supabase/migrations/0741_a.sql", "+create table x (id int);\n+alter table x enable row level security;")], 0],
    [[file("supabase/migrations/0741_a.sql", "+ALTER ROLE authenticator SET work_mem = '16MB';")], 1],
    [[file("supabase/migrations/0741_a.sql", "+alter table x drop column y;")], 1],
    [[file("supabase/migrations/0741_a.sql", "-alter table x drop column y;\n+select 1;")], 0],
    [[file("supabase/migrations/0741_a.sql", undefined)], 1],
    [[file("supabase/migrations/0700_old.sql", undefined, "removed")], 0],
    [[file("apps/api/src/x.ts", "+// drop table is just a comment here")], 0],
  ];
  for (const [files, want] of sens) {
    const got = sensitiveFiles(files).length;
    if (got !== want) { bad++; console.error(`✗ sensitiveFiles(${files[0].filename}, ${JSON.stringify(files[0].patch)}): wanted ${want}, got ${got}`); }
  }
  const main = [1, 2, 740];
  const mig = [
    [[file("supabase/migrations/0741_a.sql", "")], null],
    [[file("supabase/migrations/0740_a.sql", "")], [740]],
    [[file("supabase/migrations/0739_a.sql", "")], [739]],
    [[file("supabase/migrations/0742_a.sql", ""), file("supabase/migrations/0740_b.sql", "", "renamed")], [740]],
    [[file("supabase/migrations/0700_a.sql", "", "modified")], null],
    [[file("supabase/tests/0700_a.sql", "")], null],
  ];
  for (const [files, want] of mig) {
    const got = migrationClash(files, main);
    if (JSON.stringify(got?.clash ?? null) !== JSON.stringify(want)) { bad++; console.error(`✗ migrationClash(${files.map((f) => f.filename).join(", ")}): wanted ${JSON.stringify(want)}, got ${JSON.stringify(got)}`); }
  }
  if (migrationClash([file("supabase/migrations/0740_a.sql", "")], main)?.next !== 741) { bad++; console.error("✗ migrationClash: next free number is not main's highest + 1"); }
  if (mergedOnto("t1", "t1", "s").act !== "done" || mergedOnto("t1", "t2", "s").act !== "stop") { bad++; console.error("✗ mergedOnto: a merged tree other than the proven one must be reported"); }
  const total = cases.length + sens.length + mig.length + 2;
  if (bad) { console.error(`merge-lane self-test: ${bad} of ${total} failed`); process.exit(1); }
  console.log(`✓ merge-lane self-test: ${total} cases`);
}

async function main(argv) {
  if (argv.includes("--self-test")) return selfTest();
  const write = argv.includes("--merge");
  const requireAudit = argv.includes("--audit");
  const unknown = argv.filter((a) => a.startsWith("-") && !["--merge", "--audit"].includes(a));
  const prs = argv.filter((a) => !a.startsWith("-")).map(Number);
  if (unknown.length || !prs.length || prs.some((n) => !Number.isInteger(n) || n <= 0)) {
    console.error("usage: pnpm merge-lane [--merge] [--audit] <pr> [<pr> ...]   (without --merge it only plans)");
    process.exit(2);
  }
  const repo = repoSlug();
  console.log(`${write ? "Merging" : "Planning (no writes; add --merge to act)"}: ${prs.map((n) => `#${n}`).join(" → ")} into ${repo} ${MAIN}, one at a time${requireAudit ? ", audit required" : ""}`);
  const results = [];
  for (const n of prs) {
    try {
      results.push([n, await runOne(repo, n, { write, requireAudit })]);
    } catch (e) {
      const d = { act: "stop", why: `could not read or write GitHub: ${String(e.stderr || e.message).trim().split("\n")[0]}` };
      say(n, d);
      results.push([n, d]);
    }
  }
  console.log("\n" + results.map(([n, d]) => `#${n}: ${d.act} — ${d.why}`).join("\n"));
  const ok = write ? ["done"] : ["done", "merge", "update", "wait"];
  process.exit(results.every(([, d]) => ok.includes(d.act)) ? 0 : 1);
}

if (import.meta.url === `file://${process.argv[1]}`) await main(process.argv.slice(2));
