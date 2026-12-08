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
 *   - The split is measured, not listed: each run records every job's seconds (the sum of its steps,
 *     from both machines) in node_modules/.cache/ci-local-timings.json, and the next run hands jobs
 *     out longest-first to whichever machine is less loaded per core. A first run with no timings
 *     alternates.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const DEFAULT_DIR = "silvicom-ci/fuel-guard";

/** "user@host" or "user@host:dir" (dir relative to that user's home, as in git's scp-like URLs). */
export function parseTarget(text) {
  const m = /^([^:\s]+)(?::(\S+))?$/.exec(String(text ?? ""));
  if (!m) throw new Error(`--remote wants <ssh-host>[:<dir>], got "${text}"`);
  return { host: m[1], dir: m[2] ?? DEFAULT_DIR };
}

/** POSIX single-quoting, for a string that passes through the remote login shell. */
export const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/**
 * Jobs → machines. Longest first, each to the machine whose load per core would be lower; a tie
 * stays here. Jobs without a timing weigh the mean of those with one (1 when none have one), so a
 * first run alternates.
 */
export function splitJobs(names, timings, localCores, remoteCores) {
  const known = names.map((n) => timings[n]).filter((t) => t > 0);
  const fallback = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 1;
  const weight = (n) => (timings[n] > 0 ? timings[n] : fallback);
  const order = [...names].sort((a, b) => weight(b) - weight(a) || names.indexOf(a) - names.indexOf(b));
  const out = { local: [], remote: [] };
  let here = 0;
  let there = 0;
  for (const n of order) {
    if ((here + weight(n)) / localCores <= (there + weight(n)) / remoteCores) {
      out.local.push(n);
      here += weight(n);
    } else {
      out.remote.push(n);
      there += weight(n);
    }
  }
  return out;
}

/** The script the other machine's login shell runs. Exit 3: no clone; 4: setup failed there. */
export function remoteScript({ dir, sha, jobs, limit }) {
  const log = "${TMPDIR:-/tmp}/ci-local-remote-setup.log";
  return [
    `cd ${shq(dir)} || { echo "no clone at ~/${dir}"; exit 3; }`,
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

export function loadTimings(root) {
  try {
    return JSON.parse(readFileSync(timingsFile(root), "utf8"));
  } catch {
    return {};
  }
}

/** Every job's seconds this run (steps run in sequence, so a job's time is their sum), merged in. */
export function saveTimings(root, steps) {
  const timings = loadTimings(root);
  const run = {};
  for (const s of steps) {
    const job = s.job.replace(/ \[[^\]]+\]$/, ""); // "test-api [mac-mini]" is still test-api
    run[job] = (run[job] ?? 0) + s.seconds;
  }
  Object.assign(timings, Object.fromEntries(Object.entries(run).map(([k, v]) => [k, Math.round(v)])));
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
 * Runs the jobs there, streaming each line prefixed with the host. Resolves to the steps it reported
 * and the exit code; a run that never started reports no steps and a non-zero code.
 */
export function runRemote({ host, dir, sha, jobs, limit }) {
  const label = host.replace(/^.*@/, "").replace(/\.local$/, "");
  const script = remoteScript({ dir, sha, jobs, limit });
  // The login shell, interactive, so the PATH a person gets in Terminal (Homebrew, nvm) is the PATH here.
  const child = spawn("ssh", [...SSH, host, `exec "$SHELL" -lic ${shq(script)}`], { stdio: ["ignore", "pipe", "pipe"] });
  const steps = [];
  let partial = "";
  const onData = (chunk) => {
    const lines = (partial + chunk.toString()).split("\n");
    partial = lines.pop();
    for (const line of lines) {
      const step = parseStepLine(line);
      // Its log and failure tail stay on that machine; the tail was just streamed, prefixed, above.
      if (step) steps.push({ ...step, job: `${step.job} [${label}]`, log: `on ${label}, above`, tail: "" });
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

/** Pure checks, run from ci-local.mjs's --self-test (so they are in CI's gates job). */
export function remoteSelfTest() {
  const bad = [];
  const t = parseTarget("me@mini.local");
  if (t.host !== "me@mini.local" || t.dir !== DEFAULT_DIR) bad.push(`parseTarget default gave ${JSON.stringify(t)}`);
  if (parseTarget("mini:ci/fg").dir !== "ci/fg") bad.push("parseTarget dropped an explicit dir");

  const timed = splitJobs(["a", "b", "c", "d"], { a: 600, b: 300, c: 300, d: 100 }, 14, 12);
  if (JSON.stringify(timed) !== JSON.stringify({ local: ["a", "d"], remote: ["b", "c"] })) {
    bad.push(`a timed split gave ${JSON.stringify(timed)}`);
  }
  const names = ["gates", "typecheck", "bundle", "test-api", "test-web", "matrices"];
  const cold = splitJobs(names, {}, 14, 12);
  if (!cold.local.length || !cold.remote.length) bad.push(`a first run kept every job on one side: ${JSON.stringify(cold)}`);
  if ([...cold.local, ...cold.remote].sort().join() !== [...names].sort().join()) bad.push("a split lost or doubled a job");

  const script = remoteScript({ dir: DEFAULT_DIR, sha: "abc123", jobs: ["gates", "test-api"], limit: 3 });
  if (!script.includes("--job gates,test-api --jobs 3")) bad.push("the remote script does not name its jobs");
  if (!script.includes("checkout -q --detach -f abc123")) bad.push("the remote script does not check out the commit");
  if (script.includes("--remote")) bad.push("the remote script would recurse");

  const quoted = execFileSync("bash", ["-c", `printf %s ${shq("it's $HOME \"x\"")}`], { encoding: "utf8" });
  if (quoted !== `it's $HOME "x"`) bad.push(`shq did not survive a shell: ${quoted}`);

  const step = parseStepLine("✗ test-api › apps/api unit suites  412.3s");
  if (step?.job !== "test-api" || step.code !== 1 || step.seconds !== 412.3) bad.push(`parseStepLine gave ${JSON.stringify(step)}`);
  if (parseStepLine("12/48 steps passed in 235s.")) bad.push("parseStepLine took the summary for a step");
  return bad;
}
