/**
 * `pnpm ci:local --remote <ssh-host>[:<dir>]` — the half of ci:local that runs jobs on a second machine.
 *
 *   pnpm ci:local --remote miroslavjokovic@miroslavs-Mac-mini.local
 *   pnpm ci:local --remote mini:silvicom-ci/fuel-guard --job gates,test-api
 *
 * WHY (CI-FEEDBACK-LOOP-V2-PLAN.md D-CIF7, 2026-12-08). ci:local's wall time is set by cores: every job
 * gets cores ÷ jobs-at-once workers, because seven jobs taking all fourteen cores each failed 75 tests
 * on 5 s timeouts (2026-10-16). A second Mac on a Thunderbolt cable (0.7 ms) doubles the cores without
 * sharing them. This is NOT the self-hosted-runner trial reversed on 2026-09-30 (HANDOFF-2026-09-30-
 * CI-SPEED.md): GitHub stays the authority and the machines stay off GitHub; the second machine only
 * runs, for whoever is at the first, the same `ci:local` on the same commit.
 *
 * How, and why each step:
 *   - The second machine keeps its own clone (default ~/silvicom-ci/fuel-guard). This machine PUSHES
 *     the commit to it over ssh, with its own origin/main, so both sides test the same tree against the
 *     same base (`merge-base HEAD origin/main` is in ci.yml's expressions). Nothing is fetched from
 *     GitHub there, so an unpushed commit works and the result cannot drift with GitHub's main.
 *   - It refuses a dirty tree: the other machine can only test the commit, and a run in which half the
 *     jobs saw the edits and half did not reads green for code nobody tested.
 *   - There it checks the commit out, reinstalls only when the lockfile differs from the installed one
 *     (setupProblems' test), rebuilds @silvicom/shared as CI's setup does, and runs `ci-local.mjs --job`
 *     FROM THE COMMIT — the copy under test, not one installed beside it.
 *   - THIS machine's half runs in a clean copy too: a git worktree at ~/silvicom-ci/fuel-guard-here,
 *     checked out at the same commit. The second real run (2026-12-08) failed three checks on the
 *     MacBook that GitHub and the mini passed, all from files only the working folder had: a draft
 *     .tsx that eslint linted, and expo's generated route types (apps/driver/.expo/types, ignored by
 *     git) from an older checkout. With both halves in clean copies, only the commit is tested.
 *   - The split is measured, not listed, and per machine: each run records every job's seconds (the
 *     sum of its steps) under the machine that ran it, in node_modules/.cache/ci-local-timings.json.
 *     The next run hands jobs out longest-first to whichever machine would finish its load sooner,
 *     estimating a job never run on one machine from the other's time and how much slower that machine
 *     measured on jobs both have run. Seconds alone were not enough: the same run measured test-api at
 *     1,440 s on the busy MacBook and 470 s on the mini, so a job timed on a slow machine looked heavy
 *     and stayed there. With nothing measured yet, the core counts stand in; with no timings, it alternates.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import { lockScript } from "./ci-local-lock.mjs";

export const DEFAULT_DIR = "silvicom-ci/fuel-guard";
export const HERE_DIR = join(homedir(), "silvicom-ci", "fuel-guard-here");

/** "miroslavjokovic@miroslavs-Mac-mini.local" → "miroslavs-Mac-mini"; the label lines and timings carry. */
export const machineLabel = (host) => host.replace(/^.*@/, "").replace(/\.local$/, "");

/** "user@host" or "user@host:dir" (dir relative to that user's home, as in git's scp-like URLs). */
export function parseTarget(text) {
  const m = /^([^:\s]+)(?::(\S+))?$/.exec(String(text ?? ""));
  if (!m) throw new Error(`--remote wants <ssh-host>[:<dir>], got "${text}"`);
  return { host: m[1], dir: m[2] ?? DEFAULT_DIR };
}

/** POSIX single-quoting, for a string that passes through the remote login shell. */
export const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/**
 * Jobs → machines, from each machine's own measured seconds a job (`here`, `there`). Longest first,
 * each to the machine that would finish its load sooner; a tie stays here. A job measured on one
 * machine only is estimated on the other by how much slower that one measured on jobs both have run
 * (the core counts stand in until there is such a job); a job measured nowhere weighs the mean.
 */
export function splitJobs(names, here, there, hereCores, thereCores) {
  const sum = (t, ns) => ns.reduce((a, n) => a + t[n], 0);
  const both = names.filter((n) => here[n] > 0 && there[n] > 0);
  const slower = both.length ? sum(here, both) / sum(there, both) : thereCores / hereCores;
  const known = names.flatMap((n) => [here[n], there[n]]).filter((t) => t > 0);
  const fallback = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 1;
  const est = {
    here: (n) => (here[n] > 0 ? here[n] : there[n] > 0 ? there[n] * slower : fallback),
    there: (n) => (there[n] > 0 ? there[n] : here[n] > 0 ? here[n] / slower : fallback),
  };
  const size = (n) => Math.max(est.here(n), est.there(n));
  const order = [...names].sort((a, b) => size(b) - size(a) || names.indexOf(a) - names.indexOf(b));
  const out = { local: [], remote: [] };
  const load = { here: 0, there: 0 };
  for (const n of order) {
    const side = load.here + est.here(n) <= load.there + est.there(n) ? "here" : "there";
    load[side] += est[side](n);
    out[side === "here" ? "local" : "remote"].push(n);
  }
  return out;
}

/**
 * The script one half runs, on the other machine's login shell or in this machine's clean copy.
 * Exit 3: no clone; 4: setup failed there; 5: no slot (ci-local-lock.mjs).
 *
 * The slot is taken FIRST, before the checkout: the folder is shared by every run on that machine, and
 * on 2026-12-09 (PR 3238) a second chat checked the MacBook's copy out under a run in progress, which
 * then reported "Cannot find module" for files it had itself just added. Holding slot n, a run uses
 * slot n's folder: slot 1 the clone itself, slot 2 and up a worktree beside it, so two slots never
 * share a checkout. Each folder installs on its own first run (the lockfile check below).
 */
export function remoteScript({ dir, sha, jobs, limit, label = "ci:local" }) {
  const log = "${TMPDIR:-/tmp}/ci-local-setup-slot$CI_LOCAL_SLOT_N.log";
  return [
    lockScript({ label }),
    `_base="$(cd ${shq(dir)} 2>/dev/null && pwd)" || { echo "no clone at ${dir}"; exit 3; }`,
    `_d="$_base"; [ "$CI_LOCAL_SLOT_N" = 1 ] || _d="$_base-$CI_LOCAL_SLOT_N"`,
    `[ -e "$_d/.git" ] || git -C "$_base" worktree add -q --detach -f "$_d" ${sha} || exit 4`,
    `cd "$_d" || exit 4`,
    `git checkout -q --detach -f ${sha} && git clean -fdq || exit 4`,
    `{ cmp -s pnpm-lock.yaml node_modules/.pnpm/lock.yaml || pnpm install --frozen-lockfile --prefer-offline; } >"${log}" 2>&1 \\`,
    `  && pnpm --filter @silvicom/shared build:rn >>"${log}" 2>&1 \\`,
    `  || { tail -30 "${log}"; echo "setup failed on $(hostname): ${log}"; exit 4; }`,
    `exec node scripts/ci-local.mjs --job ${jobs.join(",")} --jobs ${limit}`,
  ].join("\n");
}

/** ci:local's per-step line: "✓ test-api › apps/api unit suites  412.3s". */
export function parseStepLine(line) {
  const m = /^([✓✗]) (\S+) › (.+?)\s+([\d.]+)s$/.exec(line.trim());
  return m ? { job: m[2], label: m[3], code: m[1] === "✓" ? 0 : 1, seconds: Number(m[4]) } : null;
}

const timingsFile = (root) => join(root, "node_modules", ".cache", "ci-local-timings.json");

/** { "<machine>": { "<job>": seconds } }. The first format (one flat map) mixed machines: dropped. */
export function loadTimings(root) {
  try {
    const t = JSON.parse(readFileSync(timingsFile(root), "utf8"));
    return Object.values(t).every((v) => v && typeof v === "object") ? t : {};
  } catch {
    return {};
  }
}

/** Every job's seconds this run (its steps run in sequence, so their sum), under the machine that ran it. */
export function saveTimings(root, steps) {
  const timings = loadTimings(root);
  const run = {};
  for (const s of steps) {
    run[s.where] ??= {};
    run[s.where][s.job] = (run[s.where][s.job] ?? 0) + s.seconds;
  }
  for (const [where, jobs] of Object.entries(run)) {
    timings[where] = { ...timings[where], ...Object.fromEntries(Object.entries(jobs).map(([k, v]) => [k, Math.round(v)])) };
  }
  const file = timingsFile(root);
  if (!existsSync(dirname(file))) mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(timings, null, 2)}\n`);
}

const SSH = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10"];

/** Cores on the other machine; also the check that ssh works without a password. */
export function remoteCores(host) {
  const out = execFileSync("ssh", [...SSH, host, "getconf _NPROCESSORS_ONLN 2>/dev/null || sysctl -n hw.ncpu"], {
    encoding: "utf8",
  });
  const n = Number(out.trim());
  if (!(n > 0)) throw new Error(`could not read ${host}'s core count (got "${out.trim()}")`);
  return n;
}

/**
 * The other machine's clone, created on first use. The first real run (2026-12-08, the owner's Mac
 * mini) had no clone, and `git push` died with "does not appear to be a git repository" before the
 * remote script's own "no clone" message could run. Making one needs nothing from GitHub: an empty
 * repository there, then the push below fills it over the cable, and the remote script's
 * lockfile check installs the workspace on that first run.
 */
export function ensureClone({ host, dir }) {
  // receive.shallowUpdate: a shallow checkout (a cloud session's depth-50 clone) pushes history whose
  // oldest commits have no parents on record, and git refuses that unless the receiver opts in.
  const make = `test -d ${shq(dir)}/.git || { git init -q ${shq(dir)} && echo created; }`;
  const said = execFileSync("ssh", [...SSH, host, `${make}; git -C ${shq(dir)} config receive.shallowUpdate true`], {
    encoding: "utf8",
  });
  if (said.includes("created")) {
    console.log(`Created ~/${dir} on ${host}; its first run also installs the workspace there (a few minutes).`);
  }
}

/** This machine's clean copy: a worktree of this repository, so it shares objects and origin/main. */
export function ensureWorktree(root, dir, sha) {
  execFileSync("git", ["worktree", "prune"], { cwd: root });
  if (existsSync(join(dir, ".git"))) return;
  mkdirSync(dirname(dir), { recursive: true });
  execFileSync("git", ["worktree", "add", "-q", "--detach", dir, sha], { cwd: root, stdio: ["ignore", "inherit", "inherit"] });
  console.log(`Created ${dir}, a clean worktree for this machine's half; its first run installs the workspace there.`);
}

/** Push HEAD and this machine's origin/main into the other machine's clone. */
export function pushCommit(root, { host, dir }) {
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  // One ref a push. From a shallow checkout (a cloud session's depth-50 clone) into a new clone, a
  // push carrying both refs landed the first and lost the second ("remote failed to report status"),
  // with or without push negotiation; each pushed alone landed. On a cable a second push costs nothing.
  // push.negotiate is off because a cloud session's ~/.gitconfig turns it on and it failed there too.
  for (const refspec of [`${sha}:refs/heads/ci-local`, "refs/remotes/origin/main:refs/remotes/origin/main"]) {
    execFileSync("git", ["-c", "push.negotiate=false", "push", "-q", "--force", "--no-verify", `${host}:${dir}`, refspec], {
      cwd: root,
      stdio: ["ignore", "inherit", "inherit"],
    });
  }
  return sha;
}

/**
 * Runs one machine's jobs in its clean copy — over ssh, or here when `host` is absent — streaming each
 * line prefixed with the machine. Resolves to the steps it reported and the exit code; a run that
 * never started reports no steps and a non-zero code.
 */
export function runPart({ label, host, dir, sha, jobs, limit, owner }) {
  const script = remoteScript({ dir, sha, jobs, limit, label: owner });
  // There: the login shell, interactive, so the PATH a person gets in Terminal (Homebrew, nvm) is the
  // PATH the jobs get. Here: this process's own environment, which already found node and pnpm.
  const child = host
    ? spawn("ssh", [...SSH, host, `exec "$SHELL" -lic ${shq(script)}`], { stdio: ["ignore", "pipe", "pipe"] })
    : spawn("bash", ["-c", script], { stdio: ["ignore", "pipe", "pipe"] });
  const steps = [];
  let partial = "";
  const onData = (chunk) => {
    const lines = (partial + chunk.toString()).split("\n");
    partial = lines.pop();
    for (const line of lines) {
      const step = parseStepLine(line);
      if (step) steps.push({ ...step, where: label });
      process.stdout.write(`[${label}] ${line}\n`);
    }
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  return new Promise((resolve) => {
    child.on("close", (code) => {
      if (partial) onData("\n");
      resolve({ label, code: code ?? 1, steps });
    });
    child.on("error", (err) => resolve({ label, code: 1, steps, error: err.message }));
  });
}

/**
 * `ci:local --remote`: both halves in clean copies at HEAD, split by measured time, run at once.
 * Each half prints its own failures (prefixed) as it ends; this prints the one verdict.
 */
export async function runShared({ root, names, limit, target, hereCores }) {
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const thereCores = remoteCores(target.host);
  const me = machineLabel(hostname());
  const them = machineLabel(target.host);
  const timings = loadTimings(root);
  const split = splitJobs(names, timings[me] ?? {}, timings[them] ?? {}, hereCores, thereCores);
  const parts = [];
  if (split.local.length) {
    ensureWorktree(root, HERE_DIR, sha);
    parts.push({ label: me, dir: HERE_DIR, jobs: split.local });
  }
  if (split.remote.length) {
    ensureClone(target);
    pushCommit(root, target);
    parts.push({ label: them, host: target.host, dir: target.dir, jobs: split.remote });
  }
  for (const p of parts) console.log(`${p.label}: ${p.jobs.join(", ")}`);
  console.log(`Testing ${sha.slice(0, 9)} in clean copies.\n`);
  const started = Date.now();
  // Who holds a slot, as a waiting run on either machine prints it: this machine, branch, commit.
  const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const owner = `${me} ${branch} ${sha.slice(0, 9)}`;
  const results = await Promise.all(parts.map((p) => runPart({ ...p, sha, limit, owner })));
  const steps = results.flatMap((r) => r.steps);
  saveTimings(root, steps);
  const failed = steps.filter((s) => s.code !== 0).map((s) => `${s.job} [${s.where}] › ${s.label}`);
  for (const r of results) {
    if (r.code !== 0 && !r.steps.some((s) => s.code !== 0)) failed.push(`${r.label}: did not run (exit ${r.code}${r.error ? `, ${r.error}` : ""})`);
  }
  const wall = ((Date.now() - started) / 1000).toFixed(0);
  console.log(`\n${steps.length - steps.filter((s) => s.code !== 0).length}/${steps.length} steps passed in ${wall}s.`);
  if (failed.length) console.log(`FAILED: ${failed.join("; ")}`);
  return failed.length ? 1 : 0;
}

/** Pure checks, run from ci-local.mjs's --self-test (so they are in CI's gates job). */
export function remoteSelfTest() {
  const bad = [];
  const t = parseTarget("me@mini.local");
  if (t.host !== "me@mini.local" || t.dir !== DEFAULT_DIR) bad.push(`parseTarget default gave ${JSON.stringify(t)}`);
  if (parseTarget("mini:ci/fg").dir !== "ci/fg") bad.push("parseTarget dropped an explicit dir");

  const timed = splitJobs(["a", "b", "c", "d"], { a: 600, b: 300, c: 300, d: 100 }, {}, 14, 12);
  if (JSON.stringify(timed) !== JSON.stringify({ local: ["a", "d"], remote: ["b", "c"] })) {
    bad.push(`a split timed on one machine gave ${JSON.stringify(timed)}`);
  }
  // The 2026-12-08 run: test-api took 1,440 s on the busy MacBook and 470 s on the mini, so the mini
  // is ~3× faster, and test-web (timed only on the MacBook) belongs there too.
  const slow = splitJobs(["test-api", "test-web"], { "test-api": 1440, "test-web": 1220 }, { "test-api": 470 }, 14, 12);
  if (JSON.stringify(slow) !== JSON.stringify({ local: [], remote: ["test-api", "test-web"] })) {
    bad.push(`a machine measured 3× slower was still given work: ${JSON.stringify(slow)}`);
  }
  const names = ["gates", "typecheck", "bundle", "test-api", "test-web", "matrices"];
  const cold = splitJobs(names, {}, {}, 14, 12);
  if (!cold.local.length || !cold.remote.length) bad.push(`a first run kept every job on one side: ${JSON.stringify(cold)}`);
  if ([...cold.local, ...cold.remote].sort().join() !== [...names].sort().join()) bad.push("a split lost or doubled a job");

  const script = remoteScript({ dir: DEFAULT_DIR, sha: "abc123", jobs: ["gates", "test-api"], limit: 3 });
  if (!script.includes("--job gates,test-api --jobs 3")) bad.push("the remote script does not name its jobs");
  if (!script.includes("checkout -q --detach -f abc123")) bad.push("the remote script does not check out the commit");
  if (script.includes("--remote")) bad.push("the remote script would recurse");
  const taken = script.indexOf('mkdir "$_s"');
  if (taken < 0 || taken > script.indexOf("checkout -q")) bad.push("the remote script checks out before it holds a slot");
  if (!script.includes('_d="$_base-$CI_LOCAL_SLOT_N"')) bad.push("two slots would share one checkout");

  const quoted = execFileSync("bash", ["-c", `printf %s ${shq("it's $HOME \"x\"")}`], { encoding: "utf8" });
  if (quoted !== `it's $HOME "x"`) bad.push(`shq did not survive a shell: ${quoted}`);

  const step = parseStepLine("✗ test-api › apps/api unit suites  412.3s");
  if (step?.job !== "test-api" || step.code !== 1 || step.seconds !== 412.3) bad.push(`parseStepLine gave ${JSON.stringify(step)}`);
  if (parseStepLine("12/48 steps passed in 235s.")) bad.push("parseStepLine took the summary for a step");
  if (machineLabel("me@miroslavs-Mac-mini.local") !== "miroslavs-Mac-mini") bad.push("machineLabel kept the user or .local");
  return bad;
}
