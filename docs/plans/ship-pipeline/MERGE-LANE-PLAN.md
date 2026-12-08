# Merge lane — one PR at a time, onto exactly the tree CI proved

**Status:** v1 BUILT 2026-12-08 (`scripts/merge-lane.mjs`, `pnpm merge-lane`), supervised use only:
a person or the coordinator chat runs it by hand. Origin: the Product Factory review of 2026-12-08, whose
finding H1 was that parallel coding has no safe way onto main. Nothing here changes how a release ships.

## 1. Why — the measurements (2026-12-08)

- **Volume.** 25–58 PRs merged a day between 2026-11-30 and 12-07 (GitHub search, `is:merged merged:<day>`),
  from several Claude chats working in parallel.
- **Main does not require an up-to-date branch.** Branch protection requires the `build` check with
  `strict: false` and no reviews, so a PR green on yesterday's main merges onto today's. Two PRs green
  apart can be red together, and a merge to main deploys to STAGING within minutes (`image.yml`,
  `migrate-staging`).
- **No merge queue.** GitHub's needs an organisation-owned repository (CI-FEEDBACK-LOOP-V2-PLAN D-CIF6).
- **Migration numbers collide.** 16 commits renumber a migration after a parallel branch took its number
  ("Renumber the fuel currency migration to 0728, because #3099's briefing settings took 0727 on main").
  `lint:migrations` only sees the duplicate after main is merged into the branch.

## 2. Decisions

- **D-ML1 — Merge only the proven tree.** A PR merges when `ci/tested-tree` on its head (ci.yml's `build`
  posts the tree of the merge it tested) equals the tree of the merge onto main as it is now, computed by
  git (D-ML9). Otherwise main has moved: the lane calls
  GitHub's update-branch and waits for CI on the new head. It is the question `tested-tree.sh` asks before
  a deploy, so every lane merge is also one main's CI and `migrate-staging` reuse instead of re-running.
- **D-ML2 — One at a time, in the order given.** The serial order is the safety: while one PR is being
  re-tested nothing else merges, so its proof cannot go stale under it. Cost: a PR behind main waits for
  one CI run (~9–12 min), so the lane's ceiling is about 5–6 merges an hour when main keeps moving.
- **D-ML3 — A script run with the operator's own gh login, not a workflow.** A merge made with a
  workflow's `GITHUB_TOKEN` does not trigger other workflows: main's CI, `migrate.yml` and `image.yml`
  would never see it and staging would stop following main. Merge commits only (`merge_method=merge`):
  a squash has no parent carrying the PR's proof.
- **D-ML4 — Plan by default.** Without `--merge` the lane reads and reports and writes nothing.
- **D-ML5 — The owner merges what judges or ships the work.** `.github/`, `infra/`, `.claude/`, every
  `CLAUDE.md`, the root `package.json` (the gate list), the gate scripts and the lane itself, the
  gitleaks exemptions; and any migration that alters a role, drops or renames. The lane stops on them and
  says why. Agents may still PROPOSE such changes (a new gate goes into `ci.yml` in the same PR); this only
  moves who merges them.
- **D-ML6 — Migrations above main's, or stop.** A PR adding a migration numbered at or below main's
  highest stops with the next free number. The lane never renumbers: tests and plans cite numbers.
- **D-ML7 — An audit is a commit status on what was audited.** With `--audit`, a PR needs an `audit`
  status of `success` on its head, or on an earlier head when every commit since is a merge that only
  brought main in (git's own clean merge of its parents gives exactly its tree). Bound to a commit, an
  audit cannot outlive a change it did not read. Fails closed when the history is not reachable.
- **D-ML8 — State lives on GitHub.** Every step re-reads the PR; a killed lane is simply run again, a
  merged PR reports `done`, and a refused merge is read again, never retried blind.
- **D-ML9 — The merge is computed here, never read from GitHub's PR (2026-12-08, the lane's first run).**
  GitHub recomputes a PR's `merge_commit_sha` lazily: 46 s after #3144 moved main, the API still named
  the merge onto the previous main, with `mergeable: true`, and the lane merged #3146 onto tree `4bc63a4`,
  which no CI had tested (the proven tree was `986df76`, onto `b02afb1`). Now the lane fetches main and
  runs `git merge-tree --write-tree origin/main <head>`; a conflict is git's exit 1. Right before merging
  it fetches main again and starts over if main moved, and after merging it compares the merge commit's
  tree with the proven one and reports a mismatch as a stop, never as done. Replayed on the incident, the
  fixed lane answers `update` (git's merge onto `af5db14` is `4bc63a4`, not `986df76`).
- **D-ML10 — The lane is only as safe as the share of merges that go through it.** A merge made outside it
  (a chat merging its own PR) can still land in the seconds between the lane's last check and its merge;
  D-ML9 then reports it, but cannot undo it. Main's own CI still runs everything on an unproven tree, as
  it did here (`plan` fails closed). **Rule from now:** coding chats open PRs and stop; only the lane
  merges to main.

## 3. Use

```
pnpm merge-lane 3146 3150 3151           # plan: what it would do with each, in order
pnpm merge-lane --merge 3146 3150 3151   # act: update, wait for CI, merge, next
pnpm merge-lane --merge --audit 3146     # and require the `audit` status (D-ML7)
```

Exit 0 when every PR is merged (or, planning, could proceed); 1 when any stopped; 2 on bad usage.
The auditor posts its verdict with
`gh api repos/<owner>/<repo>/statuses/<sha> -f state=success -f context=audit -f description="<summary>"`.

## 4. Open questions

- **Q-ML1 — Who enforces D-ML5?** The lane and the agents use the same GitHub identity today, so an agent
  could merge a sensitive PR without the lane. Candidates: (a) a ruleset requiring a review on those
  paths, which the PR author cannot give themselves; (b) move the repository to an organisation with a
  bot identity for agents (also unlocks merge queue, D-CIF6). **Recommendation: (b)** when the
  private-repository move is decided, since both change the same settings.
- **Q-ML2 — Is the sensitive list too broad?** In the first plan run, 2 of 5 open PRs stopped on it:
  #3145 edits `scripts/check-feature-boundaries.mjs` and #3141 adds a feature's own workflow. Candidates:
  keep it; exempt NEW workflow files; exempt gate scripts when the PR only adds cases. **Recommendation:**
  keep it for two weeks and count the stops before loosening.
- **Q-ML3 — Renumber migrations automatically?** Possible only when nothing else cites the number.
  **Recommendation:** no; the stop names the next free number, which is most of the work.
- **Q-ML4 — Verify staging after each merge?** `pnpm verify:live staging` after the image deploy would add
  ~5 min per merge. **Recommendation:** after a batch, not per merge.
- **Q-ML5 — Where the queue comes from.** v1 takes PR numbers in order. A `merge:ready` label read
  oldest-first would let coding chats enqueue themselves. **Recommendation:** add it once the coordinator
  uses the lane daily.

## 5. Progress log

- 2026-12-08 — v1 built. Self-test: 41 cases (`lint:merge-lane`, CI `gates`); five mutants each fail it
  (stale tree merged, a cancelled build read as green, a duplicate migration number allowed, audit
  ignored, `alter role` missed). First plan run against the open PRs: #3142 merge (proven tree current),
  #3146 and #3144 wait (CI running), #3143 stop (the release PR), #3145 and #3141 stop (sensitive
  paths), #3138 done. No `--merge` run yet. Owed: the first supervised `--merge` run.
- 2026-12-08 — **First supervised `--merge` run, on #3146: merged, but not onto the proven tree.** #3144 was
  merged by a chat at 02:39:52; the lane read the PR at 02:40:38, GitHub still served the merge onto the
  old main, and the lane merged (`aa0568d`, tree `4bc63a4`). Main's CI found no proof for that tree and
  ran everything. Root cause and fix: D-ML9; the gap left: D-ML10. Self-test 42 cases (adds the post-merge
  check).
