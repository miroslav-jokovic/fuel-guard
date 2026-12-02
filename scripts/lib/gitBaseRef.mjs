import { execFileSync } from "node:child_process";

/**
 * The commit a gate compares a change against. Written for `check-migration-ordering.mjs` and moved
 * here unchanged when `lint:api-compat` (INTEGRATION-API-PLAN D-API14) needed the same answer: two
 * gates asking "what was main before this change" must get one answer, and its two hard-won false
 * positives (stale local main, a dirty tree on main) are recorded once, below.
 *
 * `pinnedEnv` names the variable CI sets from the pull request's base sha.
 */

/**
 * What this change adds, against the state main was in before it.
 *
 * Three cases, and the middle one is a hole the first version of this gate had:
 *
 *   1. The pinned variable (`pinnedEnv`, e.g. `MIGRATION_ORDERING_BASE`) — set by CI from the pull request's base sha, and what the
 *      historical check against #430 used. Explicit beats inferred.
 *   2. **HEAD is a merge commit** (a push to main). `merge-base origin/main HEAD` is then HEAD
 *      itself, the diff is empty, and the gate passes everything — silently. Use the first parent,
 *      which is main as it stood before the merge, so the merge that just landed is what gets read.
 *   3. A branch: the point it left main.
 *
 * `origin/main` before `main` because a CI checkout has no local main.
 */
export function baseRef({ root, pinnedEnv }) {
  const git = (args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const pinned = process.env[pinnedEnv]?.trim();
  if (pinned) return pinned;
  const head = git(["rev-parse", "HEAD"]).trim();

  /**
   * `origin/main` is the ONLY branch consulted when it exists, and a stale local `main` is never a
   * fallback for it.
   *
   * That was a real false positive, found 2026-09-01: local main sat two merges behind origin/main,
   * so `merge-base(main, HEAD)` returned an old commit and the diff swallowed migrations that had
   * already shipped — the gate then blamed the current change for a column somebody else had merged
   * a merge earlier. A gate that fires on innocent work is a gate that gets skipped.
   *
   * Local `main` is tried only when there is no `origin/main` at all (a clone with no remote), where
   * a stale answer is better than no answer.
   */
  const baseFrom = (ref) => {
    try {
      const b = git(["merge-base", ref, "HEAD"]).trim();
      return b && b !== head ? b : null;
    } catch {
      return null;
    }
  };
  const hasOrigin = (() => {
    try {
      git(["rev-parse", "--verify", "--quiet", "origin/main"]);
      return true;
    } catch {
      return false;
    }
  })();

  const branchBase = hasOrigin ? baseFrom("origin/main") : baseFrom("main");
  if (branchBase) return branchBase;

  /**
   * Nothing ahead of main, so HEAD IS main.
   *
   * With a CLEAN tree, a merge commit's first parent is main as it stood before — which reads the
   * merge that just landed, and is what a post-merge check wants.
   *
   * With a DIRTY tree it is HEAD, and the difference is a false positive I hit on 2026-09-01: the
   * migration had merged, the reader was uncommitted on top, and the first-parent fallback read the
   * merge and the working tree TOGETHER — reporting the column and its reader "in the same change"
   * when they were in fact two merges apart, exactly as the rule requires. A gate that fires on
   * correct work is a gate that gets skipped, which is the second time this one has taught me that.
   */
  const dirty = git(["status", "--porcelain"]).trim().length > 0;
  if (dirty) return head;
  const parents = git(["rev-list", "--parents", "-n", "1", "HEAD"]).trim().split(/\s+/);
  // A single-parent HEAD on main is a squash or rebase merge: its one parent is main as it stood before,
  // the same answer a merge commit's first parent gives. Returning null here failed every check that
  // asks for a base on such a commit (api-compat on 2026-12-02, three times).
  return parents.length >= 2 ? parents[1] : null;
}
