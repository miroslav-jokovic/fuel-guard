# Build boards — one coordinator chat, several lane chats, one plan

**Status:** IN USE since 2026-12-09 (repair workers), 2026-12-10 (dispatch workers Build 1). Written down and
made a versioned kit on 2026-12-11 (`tools/build-board/`), the day the MacBook froze with five lanes.
This is how parallel Claude chats build one plan together. It adds no gate and removes none: every rule
in `CLAUDE.md` holds for every chat on a board.

## 1. Why — what each rule below came from

- **2026-11-12, unit notes, 6–7 chats.** Chats took turns to run CI and rebased before every merge ("ON
  DECK"); questions to the coordinator waited until the owner said "check". Work that should have taken
  30 minutes took 4–5 hours; once turn-taking stopped, four PRs merged in 6 minutes. Main's branch
  protection is `strict: false`, so a green PR merges as it is.
- **2026-12-02, operations orchestrator.** Squash merges turned main's CI red and stranded two
  migrations off staging for 2.5 h; parallel lanes raced for migration numbers (process v2).
- **2026-12-09, repair workers.** Lanes reported into one shared file; each write replaced the whole
  file, and reports were lost between one chat's read and another's write.
- **2026-12-09.** The api typecheck was OOM-killed on the MacBook with six chats open, and a second chat
  re-checked-out the shared `ci:local --remote` clean copy under a run in progress (PR 3238).
- **2026-12-11.** Five dispatch lanes on the 24 GB MacBook each started a full `ci:local` when done; two
  or three ran together and the machine froze until a forced restart.

## 2. Roles

- **The owner** starts a board, pastes one prompt into each chat (`new-board.sh` prints them), rules on
  what the plan leaves open, and merges what only the owner merges. After that, nothing is carried by hand.
- **MAIN**, one coordinator chat. It splits the plan into lanes, writes every order, answers every
  question, gives out migration numbers, merges what D-BB6 gives it, and keeps the plan's progress log.
  It does not build lane work itself; a MAIN busy coding is a MAIN nobody can reach.
- **Lanes**, one chat each, named in capitals (PLAT, RSCH…). A lane builds its orders, in order, and
  reports. It never edits the board or another lane's file, and never changes another lane's open PR.

## 3. Decisions

- **D-BB1 — One writer per file.** MAIN alone writes `BOARD.md`; each lane alone writes
  `<YYYY-MM-DD>-<LANE>-status.md`, whole, in one write. The folder works as one shared file without
  any chat overwriting another (the 2026-12-09 loss).
- **D-BB2 — Orders are versioned.** `## ALL` is for every lane, `## <LANE>` for one. Each section carries
  `orders-v <n>`, raised by one on every change; a lane quotes the version it works to in its status
  line, so MAIN can see who has not yet read a change.
- **D-BB3 — Nobody polls by hand, nobody pastes.** A lane that is done or blocked writes its status and
  runs `board-wait.sh lane <LANE>` in the background; it exits with the new orders and re-invokes the
  chat. MAIN runs `board-wait.sh main`, which exits when any status file changes. After a merge, a lane
  also re-reads the board itself: a background job can be killed when memory is low.
- **D-BB4 — The status line is the interface.** First line, always:
  `LANE <NAME>: <step> · PR <n|none> · <state> · migration <n|none> · orders-v <n> · next: <…> · needs MAIN: yes|no`.
  `lane-health.sh` reads only that line, lists the lanes with `needs MAIN: yes` first, and flags a lane
  silent for 90 minutes. `next:` is written for a stranger: what a fresh chat does first if this one dies.
- **D-BB5 — CI: one full run per change, and the machine queues them.** Tier 1 while coding (the
  changed test file, the package's typecheck); ONE `pnpm ci:local` per change once it is written and
  committed, `--remote` to a second machine when one is up; push once; GitHub CI is the full gate.
  The machine takes `CI_LOCAL_SLOTS` full runs at once (CI-FEEDBACK-LOOP-V2-PLAN D-CIF8): a run that
  prints "waiting for a slot … Held by: …" is queued, not stuck. Never kill the holder, never run the
  api typecheck or a test suite outside `ci:local` to get around the queue. Exit 5 (no slot in 2 h):
  push and let GitHub CI gate. MAIN never orders CI turns on the board — that was 2026-11-12's ON DECK.
- **D-BB6 — Who merges.** Always a merge commit (`gh pr merge <n> --merge`), only on green, never
  `--admin`. A lane merges its own green PR when it has no migration and touches no path `merge-lane`
  calls sensitive. Migration PRs and sensitive paths: the lane writes "ready to merge" in its status
  file and MAIN merges them, in migration order — sensitive paths only where the owner has delegated
  them for this build, otherwise the owner. No rebase-before-merge turns; rebase only on a conflict.
- **D-BB7 — Migration numbers come from MAIN.** MAIN runs `next-migration.sh` (origin/main, every open PR,
  every board's claims) and writes the number into `## Migration numbers` before the lane writes the
  file. A lane never picks its own.
- **D-BB8 — A crash costs one paste.** After a restart the owner pastes the SAME prompt into each chat. A
  lane reads its newest status file's `next:` and the board; MAIN reads the board and every status file
  and runs `lane-health.sh`. Nothing that matters lives only in a chat.
- **D-BB9 — Lanes per machine are a memory budget.** Measured 2026-12-11 on the MacBook after the
  restart: 11 Claude processes, 2.0 GB together (~190 MB each), with 7.9 GB already in swap. The chat is
  cheap; what a lane STARTS is not — vitest workers, a package typecheck, and a full `ci:local` (an
  estimated 8–12 GB: the api typecheck alone needs a 4–6 GB heap). The 24 GB MacBook and mini hold at
  most 3 lanes each; the 96 GB Studio up to 6 (Q-BB1). MAIN counts before opening another lane; more lanes than the machine holds is slower,
  not faster. The local model (Qwen) never shares a machine with lanes and CI (Q-BB2).
- **D-BB10 — The board stays short.** Each wake re-reads it. When `BOARD.md` passes ~200 lines, MAIN
  moves answered questions and finished orders to `BOARD-archive.md` in the same folder, leaving each
  section's current orders and every ruling still in force.
- **D-BB11 — Close-out.** A build is finished when MAIN has: every PR merged or closed with a reason; the
  plan's progress log and open questions updated (rulings go INTO the plan, not into the board); each
  lane's merged worktree removed (`git worktree remove`, only when clean and its branch merged); the
  board archived. The board is never committed: the repository is public.
- **D-BB12 — Judgement stays with gates and people.** Merges are decided by green CI and `merge-lane`'s
  rules; data cleanliness by the gates (anonymised fixtures, the secret scan, `lint:*`). A local model
  may summarise a red log or a board for the owner; it never decides a merge, waives a gate, or writes
  the board.

## 4. The kit — `tools/build-board/`

| File | Who runs it | What it does |
|---|---|---|
| `new-board.sh <name> <LANE>…` | the owner, once | creates `~/Projects/<name>-board/` (board, README, the three scripts below) and prints the prompts |
| `board-wait.sh lane <LANE>` · `main` | lanes · MAIN, in the background | exits when the lane's orders, or any status file, change |
| `lane-health.sh` | MAIN, every wake | lanes waiting on MAIN first, silent lanes flagged, this machine's CI slot holders |
| `next-migration.sh` | MAIN, before giving a number | next free migration number across main, open PRs and every board |

Lanes and boards are read from the files (the `## <LANE>` headings; any `~/Projects/*/BOARD.md` outside
git), never listed in a script: the first board's copies named their lanes and boards by hand. A board
in use keeps the copies it was created with; a kit change reaches the next board.

## 5. Open questions

- **Q-BB1 — Lanes on the Studio.** 6 is an estimate. Recommendation: start at 4 with `CI_LOCAL_SLOTS=2`,
  read `memory_pressure` and `lane-health.sh` for a day, then raise one at a time while swap stays at
  zero and no CI run's time grows by more than a third (CI-FEEDBACK-LOOP-V2-PLAN Q-CIF3).
- **Q-BB2 — Where the local model runs.** Candidates: (a) the Studio, beside the lanes, within its
  memory budget; (b) the mini alone, with no lanes and no CI there; (c) split over the MacBook and mini
  (tested 12-09). Recommendation: (a) or (b); never (c) — it takes most of both 24 GB machines and
  llama.cpp's RPC mode is experimental and unauthenticated.
- **Q-BB3 — MAIN merging on a schedule.** MAIN merges when it wakes. A launchd `merge-lane --merge` every
  few minutes would merge faster but acts with nobody reading. Recommendation: not before
  MERGE-LANE-PLAN leaves supervised use.

## 6. Progress log

- 2026-12-11 — Written down from the repair-workers and dispatch-workers boards. Kit generalised from
  the DSW board: lanes read from the board's headings and boards found rather than named;
  `lane-health.sh` now lists the lanes waiting on MAIN first and shows the machine's `ci:local` slot
  holders; `new-board.sh` writes the board, README and prompts. Checked on a throwaway board: a lane
  section edit woke `board-wait.sh lane` in 2 s; an unknown lane exits 2; `next-migration.sh` gave
  0780, the same as the DSW board's own script on the same minute.
