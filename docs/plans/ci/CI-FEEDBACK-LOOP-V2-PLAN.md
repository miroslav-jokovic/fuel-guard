# CI feedback loop v2 — every PR run exhaustive, and under four minutes

**Status:** adopted 2026-10-16. Step 1 built in `claude/ci-sharded-suites`; steps 2–5 follow as their own PRs.
**Goal:** cut the wait on a PR's CI from ~9 minutes to ~3½–4, **without** any run that reports
green having skipped a test. Predecessor: `HANDOFF-2026-09-30-CI-SPEED.md` (native skip, the
`ci/tested-tree` shortcut, main's concurrency fix), which named sharding as "the next wall-time
lever, not built".

## 1. Baseline (measured 2026-10-16)

Ten successful PR runs, per job (seconds):

| Job | Range | What it is |
| --- | --- | --- |
| `test-web` | 357–540 (most ~530) | 417 files, one runner |
| `test-api` | 340–551 | 546 files, one runner |
| `matrices` | 299–459 | 153 PGlite matrices, one runner, 4 at a time |
| `typecheck-build` | 258–391 | typecheck 123 s → build 105 s → Chromium 11 s → e2e 60 s, in sequence |
| `gates` | 129–274 | ~35 gates |
| `test-packages` | 84–146 | |
| `native-android` | 10–16 (330–400 when native inputs change) | |

- Setup (checkout + `./.github/actions/setup`) costs **15–24 s** per job, which makes fanning out cheap.
- Queue time before a job starts: **3–4 s** in 25 recent runs. Runners are not the constraint today.
- Where the web suite's time goes (local, all 417 files, 41 s wall): import 321 s, jsdom environment
  107 s, transform 34 s, **tests 62 s**. It is per-file overhead, not assertions. CI's 4-core runner
  is ~7× slower than the 14-core Mac on it.
- **How PRs actually iterate** (last 200 PR runs, 119 branches): **100 branches ran CI once**,
  17 twice, one 3 times. Iteration happens locally; CI is run once, just before merge.
- 25 of those 200 runs failed and 25 were cancelled. A red run costs a full extra cycle.

## 2. Decisions

- **D-CIF1 — Every PR run stays exhaustive.** No draft lane, no affected-test selection as a
  substitute. Rejected (proposal of 2026-10-16): with 84% of branches running CI once, a draft
  lane speeds up a loop that barely exists, and it needs `build` to report success on a run that
  tested nothing plus a dependency planner whose miss is a silent production risk. The real fast
  lane is local (D-CIF4).
- **D-CIF2 — Shard what is slow, and let the thing that owns the list do the splitting.**
  vitest `--shard` splits the unit suites over the files it collects; `scripts/run-tests.mjs
  --shard=i/n` splits the matrices it discovers (positions mod n, self-tested in `gates`). `i` and
  `n` come from GitHub's `strategy.job-index` / `strategy.job-total`, never from a second
  hand-written number. The plan of 2026-10-16 ruled the matrices unshardable for fear of a
  hand-written file list; with the runner splitting its own discovered list that fear does not
  apply, and without it the matrices (~400 s) would become the new critical path.
- **D-CIF3 — Typecheck and the bundle run side by side.** Neither needs the other's output. The
  duplicate type analysis inside `pnpm build` stays for now (see step 4).
- **D-CIF4 — The fast lane is the developer's machine.** `pnpm ci:local` runs exactly the `run:`
  lines of `ci.yml` (derived, not restated) so a push is preceded by the same gates CI will run.
- **D-CIF6 — Stop tuning the test runner (2026-10-16).** Researched what has worked elsewhere
  and measured each option here (step 5). Remote build caches, affected-only testing, merge queue
  and larger runners don't fit: our time is tests, not builds; affected-only can't be the merge
  authority; merge queue needs an org-owned repo; bigger runners are paid even on public repos.
  The only large proven win, `isolate: false`, needs ~120 test files' mocks fixed and has a known
  vitest leak bug, so it is parked as optional step 6.
- **D-CIF7 — A second machine shares `ci:local`'s jobs; it never becomes a runner (2026-12-08).**
  `pnpm ci:local --remote <ssh-host>` pushes the commit (and this machine's `origin/main`) into a
  clone on the other machine and runs its share of the jobs there with that machine's own cores;
  this machine's share runs in a clean worktree (`~/silvicom-ci/fuel-guard-here`), never in the
  working folder. Jobs are split longest-first from each machine's own measured job times
  (`scripts/ci-local-remote.mjs`). It refuses an uncommitted tree, since only the commit is tested.
  The 2026-09-30 runner trial is not reopened: GitHub stays the authority, the Macs stay off it.
- **D-CIF8 — One machine takes a fixed number of full `ci:local` runs at once; the rest wait
  (2026-12-11).** With five build-board lanes on the 24 GB MacBook, each lane started its own full
  run when its work was done; two or three ran together and the machine froze until a forced
  restart (the 2026-12-09 OOM kill of the api typecheck was the same overload, one step earlier).
  Turn-taking between chats was tried on 2026-11-12 and cost ~2 hours, so the machine enforces it:
  `CI_LOCAL_SLOTS` per machine (default 1; the Studio may take 2 — Q-CIF3), a slot held by a live
  process and freed by its exit or death, the waiting run printing who holds it
  (`scripts/ci-local-lock.mjs`). Each `--remote` half takes its slot BEFORE its checkout, and slot n
  uses its own folder, which also closes the shared-clean-copy race of 2026-12-09 (PR 3238).
  Not a queue service and not a runner: one shell lock, written once, run by every entry point.
- **D-CIF5 — Main reuses a proven tree.** When main's merge commit carries the exact tree a PR's
  green `build` recorded in `ci/tested-tree`, main's run skips the heavy jobs and says so; anything
  else runs everything. A nightly full run of main stays as the independent safety net.

## 3. Steps

1. **Shard the slow suites + split typecheck/bundle** — BUILT (`claude/ci-sharded-suites`).
   `test-api` ×3, `test-web` ×3, `matrices` ×3, `typecheck` ∥ `bundle`. 15 jobs per run.
   - Local proof: web shards 139/139/139 = 417 unique files; api 182/182/182 = 546 unique; matrix
     shard 3/3 = 51 of 153; runner self-test + two mutants (ownership `<=`, index ≥ 0) both caught.
   - Owed: CI wall time on the PR itself, then 3 vs 4 shards for api/web (step 1b).
2. **Main reuses the PR's proof (D-CIF5)** + nightly exhaustive run. Required before going above
   ~15 jobs per run: the free plan allows 20 concurrent jobs per account, so a PR run and a main run
   together would queue. Reuse `.github/actions/require-ci-green/tested-tree.sh`; fail closed (no
   proof / tree differs / API error → full run). `require-ci-green` keeps polling main's `build`,
   which now concludes success with a "proof reused" summary.
3. **`pnpm ci:local` (D-CIF4)** — `scripts/ci-local.mjs`. Reads every job and step from `ci.yml`
   (Ruby parses the YAML, as in `check-ci-verdict.sh`). It skips only `plan`, `build`,
   `native-android` and toolchain installs, and runs matrix jobs once as shard 1/1. Jobs run a few at
   a time, each with its share of the cores; every step reports, not just the first failure. It
   refuses an `if:` or `${{ }}` it cannot evaluate, and its `--self-test` in `gates` keeps that true.
4. **Remove the duplicate type analysis.** Make workspace `build` scripts bundle-only where they are
   `tsc --noEmit` today, keeping `pnpm typecheck` as the sole type gate. Needs Railway's build
   command checked first (it may rely on `build` typechecking). Saves ~100 s in `bundle`, which is
   then the likely critical path.
5. **Per-file overhead — CLOSED for now (D-CIF6).** Every cheap option was measured on the web
   suite at 4 workers (CI's core count), against a 106–108 s baseline, 2026-10-16:
   - `deps.optimizer`: 41 → 43 s (14 workers). `pool: threads`: 41 → 60 s.
   - `pool: vmThreads`: crashed both times, "Worker exited unexpectedly", after 153–159 s.
   - `NODE_COMPILE_CACHE`: cold 113 s, warm 112 s. No gain.
   - Only 120 of 417 web files avoid the DOM, so giving jsdom only to the DOM tests saves ~7%.
   - `--no-isolate`: **15 s, but 122–125 of 417 files fail.** `vi.mock` stubs (vue-router, the
     query client) leak between files, the known vitest #11152.
6. **Optional, not scheduled: the isolated/non-isolated split (D-CIF6).** The one proven large win
   (ekino: ~6× on a jsdom-heavy suite). Two vitest `projects`: a file joins the non-isolated one only
   after `--no-isolate --sequence.shuffle.files` passes five runs in a row, and shared resets live in
   the setup file. Not scheduled because the PR critical path is now spread across several ~200 s
   jobs, so even 6× on web alone barely moves the wait. Revisit only if web becomes the pole again.

## 4. Open questions

- **Q-CIF1 — shards per suite.** 3 is the starting point (15 jobs per run, under the 20-job limit).
  4 only if the measured run shows api/web as the critical path and step 2 has landed.
  Recommendation: decide from step 1's numbers.
- **Q-CIF2 — rebalance the matrices by time?** Round-robin by name is blind to duration. Each
  shard's summary now prints per-matrix seconds; rebalance only if shards differ by > 60 s.

- **Q-CIF3 — slots per machine.** 1 everywhere until measured. The Studio (96 GB) likely takes 2;
  the MacBook and the mini (24 GB each) stay at 1. Recommendation: on the Studio, run two full runs
  side by side with the lanes working and watch `memory_pressure`; set `CI_LOCAL_SLOTS=2` in its
  `~/.zshrc` only if it stays out of swap and neither run's time grows by more than a third.

## 5. Not doing

New CI provider · self-hosted Mac runners (tried and reversed 2026-09-30) · affected tests as merge
authority · draft-deferred full CI · merge queue (needs an organization-owned repo).

## 6. Progress log

- 2026-10-16 — Plan rewritten from the Codex proposal: kept sharding and main-tree reuse, dropped
  the draft lane and affected-test preflight (D-CIF1), added matrix sharding (D-CIF2) and
  `ci:local` (D-CIF4). Step 1 built and proven locally; CI measurement owed.
- 2026-10-16 — **Step 1 measured on its own PR run (38916104315): 345 s wall, all green**, against
  443–580 s. Per job: test-web 161/195/192, test-api 188/146/132, matrices 158/179/122, typecheck
  157, bundle 212, gates 134, test-packages 122; queue 2–4 s with 15 jobs. That run's pole was
  native-android (332 s), which built in full because `ci.yml` is one of its `NATIVE_INPUTS`; on an
  ordinary PR the pole is now **`bundle` at ~212 s**, so a typical run should finish in ~3½–4 min.
  The shards are already below `bundle`, so a 4th shard buys nothing until step 4 shortens it
  (answers Q-CIF1: stay at 3). Next lever in order: step 4 (bundle), then step 2.
- 2026-10-16 — **Step 1 merged (#1585, `277d722`). Step 4 built** (`claude/ci-bundle-only-builds`):
  the `build` script is deleted from the nine workspaces where it equalled `typecheck`
  (`tsc --noEmit`: api, admin-api, shared, qr, sms-engine, capture-engine, hazmat data/engine/
  placards), and web/admin `build` is `vite build` alone. Railway was checked first: web's
  `railway.json` already ran `vite build` directly (DEPLOYMENT.md §"does NOT typecheck"); admin's
  calls `build` and now skips `vue-tsc` on the same reasoning. Nothing else calls a removed script
  (one stale setup-guide line fixed). Local `pnpm build`: 2.6 s, web + admin + tokens produced;
  all 39 gate commands from ci.yml, `typecheck`, `build` and `lint:light-dark` green.
- 2026-10-16 — **Step 4 merged (#1587, `7fce904`): `bundle` 212 → 107 s** (its Build step 105 → 5 s)
  on run 38918926831, 359 s wall with native-android building (ci.yml changed). No single pole left
  on an ordinary PR: test shards 130–220 s, gates 130–245 s, typecheck ~160 s.
- 2026-10-16 — **Step 2 built** (`claude/ci-main-reuses-proof`). A `plan` job, push only, runs
  `tested-tree.sh` on main's commit; on a yes the seven heavy jobs skip (`!cancelled() && reuse !=
  'true'`), native-android still builds, and `build` accepts `skipped` only from a SUCCESSFUL plan
  that said reuse, never for native-android. A plan that breaks is ignored, not a verdict: the heavy
  jobs ran, so they decide. Nightly `schedule` 09:30 UTC (clear of the 01:07 CT train) and
  `workflow_dispatch` run everything; the concurrency key now includes the event so neither shares
  a push run's group. Proof: `scripts/check-ci-verdict.sh` (new step in `gates`) extracts the
  verdict step from ci.yml and runs 15 `needs` fixtures; four mutants each turn a case WRONG, and
  an unparseable ci.yml exits 2 rather than passing. Real data: `tested-tree.sh` on the last six
  main merges → 5 reuse, 1 full run (`277d722`, main moved during its PR run). Owed: the first real
  reused push on main, and the first nightly.
- 2026-10-16 — **Step 2 merged (#1589, `b01320c`).** Its own main run (38922358021) was the
  fail-closed case: main had moved during the PR run, so `plan` found no proof and all 15 jobs ran,
  green, 394 s. Still owed: a merge that reuses, and the first nightly.
- 2026-10-16 — **Step 3 built** (`claude/ci-local`). `pnpm ci:local` passed 49/49 runnable steps
  (50 once its own self-test joined `gates`) at 2, 3 and 4 jobs at once. Two findings set its
  design. (1) With all 7 jobs at once and no cap, 3 suites failed (75 vitest 5 s timeouts, and a
  Playwright server that never started in 60 s): each job took all 14 cores. So each job now gets
  `VITEST_MAX_WORKERS`/`MATRIX_CONCURRENCY` = cores ÷ jobs, and with that every run passed, even at
  load 60–73 while another session ran its own suite on the same Mac. (2) Wall times on a shared
  laptop are noise (258–651 s for the same work), so the default of 3 jobs is chosen for headroom,
  not speed. Self-test: four mutants are caught (an unknown expression or `if:` skipped instead of
  refused, an unknown job dropped, a new ci.yml step it cannot read).
- 2026-10-16 — **D-CIF6: research closed step 5.** See step 5's measurements; step 6 parked.
- 2026-12-08 — **`test-api` had become the pole again, and one FILE was why.** A PR run now takes 12–13 min
  (run 47925253806: 12 m 35 s). Its `test-api` shards ran 472 / 484 / **698 s**; the api suite is now 1,105
  files (546 on 2026-10-16), and shard 3 held `document-reading/ocr/prepareOcrView.test.ts` at **473 s**: two
  property sweeps (54 + 64 photographs, ~2 s of single-threaded opencv.js each) in one file, which vitest
  never splits across workers or shards. No shard count could have helped. Fix: the sweeps moved to
  `prepareOcrView.fixture.ts` and run as `prepareOcrView.photographed-{1,2,3}.test.ts` +
  `prepareOcrView.twoSheets-{1,2}.test.ts`, one part per file; every scenario still runs, and
  `prepareOcrView.test.ts` fails if the part files on disk are not exactly parts 1..n (two mutants caught:
  a part file deleted, a count bumped). Local, 4 cores: the six files 240 s → 97 s wall, test-seconds
  unchanged (247 s). Expected on CI: `test-api` shards near-equal at ~8 min, the run ~9 min. **Owed:** the
  measured run on this PR; then Q-CIF1 again — a 4th api shard only if `test-api` is still the pole by more
  than a minute. Next largest single files, for whoever looks next: `ads/compose/creativePictures.test.ts`
  249 s, `ads/compose/creativeMotion.test.ts` 93 s.
- 2026-12-08 — **#3146 measured, and Q-CIF1 answered: `test-api` gets a 4th shard.** #3146's own run took
  9 m 40 s (12 m 35 s before), shards 553 / 570 / 505 s. Over the next PR runs `test-api` stayed the pole by
  3–6 min: shards up to 649 and 777 s, against ≤ 400 s for any other job. Same disease, different files: vitest
  shards by the sha1 of each file's path, so the ads image suites (`creativePictures` 258–305 s, `creativeMotion`
  121–140 s, `composeCreative` 53–63 s) always land together, and that shard ran 624–743 s of tests against
  239–407 s for its siblings. vitest 4.1.9's `BaseSequencer.shard` was replayed over main's 1,114 api test files,
  each with its time measured on runs 47972975572 and 47976818298 (4 workers, +3.6 s import a file). Slowest
  shard: **3 → 506 s, 4 → 357 s, 5 → 307 s, 6 → 285 s** (the floor is `creativePictures` alone). Four, because
  five buys ~15 % more for one more runner a run. Jobs a run: 16 → 17. Owed: this PR's measured run. If the ads
  suites are the pole again, the lever is `creativePictures.test.ts` itself (13–38 s a test: three real pictures
  through the real overlay, every pairing rendered), which is the ads module's to split, not CI's.

- 2026-12-08 — **#3149's measured run, and the ffmpeg install was the pole, not the tests.** The four shards'
  test steps took 306 / 404 / 425 / 288 s (three shards: 505–570 s; simulated: 357 s at worst), so the split did
  what it was for. The run still took 19 m 30 s: shard 4's `apt-get update && apt-get install ffmpeg` sat silent
  on Azure's Ubuntu mirror for 13 m 51 s, then unpacked in ~15 s. Not a one-off: over the 55 newest successful
  `test-api` jobs that step took a median 19 s, a p90 of 126 s and 846 / 1,118 / 1,348 s at the tail, and every
  shard rolls those dice, so a fourth shard rolls them a fourth time. Retrying does not help (a slow mirror is
  slow for every attempt, `install-chromium.sh`'s lesson). So the job now caches the `.deb` files by runner
  image version and installs them with dpkg, offline (`scripts/install-ffmpeg.sh`): ~0.5 s here, and a miss or a
  cache that does not install falls back to the mirror. Checked in a container: miss (9 packages, 14 MB, cached),
  hit (network pointed at a dead port), and a corrupted `.deb` (falls back, no half-configured package left,
  after a first try showed `apt-get install -f ffmpeg` refuses until `-f` runs alone). The nightly run on main
  saves the cache that PRs restore, so a new runner image costs a day of mirror fetches.
- 2026-12-08 — **D-CIF7 built: `ci:local --remote`** (the owner's Mac mini on a Thunderbolt Bridge
  to the M4 Pro MacBook, 0.7 ms; 12 + 14 cores, 24 GB each). Checked in a container whose second
  "machine" was a stand-in `ssh` running a separate clone in a separate home: 50/50 steps with
  `gates` here and `test-packages` there, the far clone on the same commit and `origin/main`; a dirty
  tree refused (exit 2); a missing clone reported as exit 3 instead of a silent pass. With the CI
  job times above, the split gives each Mac ~177 s of work per core (`test-api`, `bundle`,
  `test-packages`, `gates` here; `test-web`, `matrices`, `typecheck` there). Owed: the first real
  run on the two Macs, timed against `ci:local` on the MacBook alone. A real ssh server could not be
  used in the container (the session's permission check refused it).
- 2026-12-08 — **D-CIF7's first real run, on the owner's Macs, found the far side had no clone**, and
  `git push` died ("does not appear to be a git repository") before ci:local's own message could run.
  So `--remote` now makes the clone on first use (`git init` there, then the push fills it over the
  cable, and the lockfile check installs the workspace). Building that from this cloud session's
  depth-50 clone found two more: git refuses a shallow push unless the receiver sets
  `receive.shallowUpdate`, and a push carrying both refs into a new clone landed one and lost the
  other ("remote failed to report status"), with or without push negotiation. Each ref is now pushed
  alone. Checked from an empty far side: clone made, installed, `test-packages` run there, 50/50.
- 2026-12-08 — **The owner's two real runs, and what they changed.** Run 1 (no timings, so an even
  split): the mini made its clone, installed in ~2 min and passed `typecheck`, `test-api` (470 s) and
  `test-packages`; the MacBook failed Lint, the browser tests and `test-web`. Run 2 (split by run 1's
  times): the mini ran `gates`, `matrices` and `bundle` in 204 s, 54/55 (3 training-film video tests in
  `e2e-apply/trainingLink.spec.ts` fail on the Mac's Chromium and pass on GitHub's Linux — open); the
  MacBook took 1,441 s and failed four checks. Every MacBook failure was the MacBook's: a draft
  `today-preview.tsx` only its folder had (eslint), expo's stale generated route types in
  `apps/driver/.expo/types` (typecheck), Node 26 where CI and the mini run 22 (one `ops/routes` test,
  409 vs 404), and load: `test-api` took 1,440 s there against 470 s on the mini, and `test-web` hit
  30 timeouts. Two changes followed. This machine's half now runs in a clean worktree, so only the
  commit is tested (checked: a draft with a `require()` that fails eslint in the working folder left
  the clean run green, 50/50). And timings are kept per machine, the split estimating a job on the
  machine that never ran it from the speed both measured on shared jobs — on run 2's numbers that sends
  both `test-api` and `test-web` to the mini. Mutants caught: an inverted speed estimate, and a split
  that ignores the measured speed. Owed: run 3 on the Macs, with the MacBook on Node 22.
- 2026-12-11 — **D-CIF8 built: machine-wide `ci:local` slots.** Cause: the MacBook froze with five
  lanes and needed a forced restart. The lock is a `mkdir` slot holding the pid and its start time
  (a recycled pid has a different one), cleared only under a per-slot reclaim directory so two
  waiters cannot clear a live slot between them. Self-test (in the gates job) runs it under bash, sh
  and zsh: a second run waits, names the holder and gives up with exit 5; with two slots it gets
  slot 2; a SIGKILLed holder's slot is reclaimed. Found while building: `read` strips the trailing
  spaces `ps -o lstart=` prints, so every live holder first read as dead — `IFS= read` keeps the
  line exact. Checked end to end on the MacBook: a held slot made a real re-run wait, print
  "Held by: MacBook claude/other-lane 1234abcd", and exit 5; freed, the same re-run went through.
