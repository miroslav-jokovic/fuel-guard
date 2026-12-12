# Machines — the Studio at the office, the MacBook at home, and keeping both clean

**Status:** decided 2026-12-12 with the owner; kit in `tools/machine/`. The Mac Studio (M5 Ultra, 96 GB)
becomes the main machine at the office; the MacBook (24 GB) works at home "in smaller capacity"; the Mac
mini (24 GB) is the second CI machine (`ci:local --remote`, CI-FEEDBACK-LOOP-V2-PLAN D-CIF7). Build
boards and their lane limits: BUILD-BOARD-PRACTICE.md.

## 1. Why

- **Work left on one machine.** On 2026-12-12, the evening after a forced restart, `sync.sh check` found
  four lane worktrees on the MacBook with commits on no remote, and the main checkout with 3 uncommitted
  and 35 untracked files. On a machine left at the office, that work is out of reach from home.
- **Two things are not on GitHub on purpose.** The repository is public, so the build boards and
  Claude's memory folder never go there — and Claude's memory is per machine.
- **Disk.** A worktree is ~0.4 GB plus its `node_modules`. The MacBook needed four manual cleanups in a
  month (2026-10-23: 158 worktrees, 47 GB) until a scheduled cleanup ran from 2026-11-19 — on the MacBook
  only, from a script outside the repository, so the Studio would not have had it. GitHub kept every
  merged branch (`delete_branch_on_merge` was off; 629 branches on 2026-12-11).

## 2. Decisions

- **D-MP1 — GitHub is the only carrier of code.** No copying folders between Macs. Before leaving a Mac,
  `tools/machine/sync.sh check` must say "every worktree's work is on GitHub"; unfinished work is
  committed and pushed on its branch (a draft PR is fine). On arriving, `sync.sh pull` moves the main
  checkout to the latest main, installs if the lockfile changed, and lists your open PRs, each with
  the `git worktree add` line that continues it on this Mac.
- **D-MP2 — Boards and memory travel by `sync.sh notes <other-mac>`**, over ssh, while both Macs are
  on the office network: each file goes both ways, the newer copy wins, and every replaced copy is
  kept in `~/.silvicom-sync-backup/<time>/`. Run it on the MacBook before going home and again on
  arriving. It needs the same user name and `~/Projects/FuelGuard` on both Macs (Claude names the
  memory folder after that path) and refuses otherwise.
- **D-MP3 — At home, the MacBook takes the small work.** At most 2 lanes and a MAIN, and no full
  `ci:local` locally: push and let GitHub CI gate, or `--remote` to the mini when it is reachable. A
  build board runs on ONE machine at a time; moving it means MAIN writes "paused" on the board, the
  lanes write their status files, `sync.sh notes`, and the same prompts resume the chats on the other Mac.
- **D-MP4 — Merged work is deleted, automatically, on every Mac.**
  - GitHub deletes a PR's branch when it merges (`delete_branch_on_merge`, on from 2026-12-12).
    `production` cannot be deleted (its ruleset's `deletion` rule) and `main` is the default branch, so
    the release train's `main → production` and hotfix `production → main` PRs are unaffected.
  - On each Mac, `tools/machine/install.sh` schedules `cleanup-merged.sh` at 07:30 and 13:30. It removes a
    worktree only when its commit is in main (or is exactly what a merged PR merged), nothing is
    uncommitted or unpushed, and it has been quiet for 6 hours; untracked files are copied out first.
    A merged PR is green on `build` — branch protection requires it — so "merged" means "CI passed".
  - A chat whose PR merged removes its own worktree at once: `tools/machine/cleanup-merged.sh --only
    <its worktree>` (same rules, without the quiet period, since the chat knows it is done).
- **D-MP5 — Reach the Studio from home rather than copy to the MacBook** when the work needs the big
  machine (Q-MP1).

## 3. Open questions

- **Q-MP1 — Remote access to the Studio from home.** Candidates: (a) Tailscale + ssh into the Studio,
  chats running there in tmux; (b) Apple Screen Sharing over Tailscale; (c) none, the MacBook works
  alone. Recommendation: (a) — the Studio keeps the heavy work, the MacBook stays light, nothing needs
  syncing; it needs Tailscale on both Macs and the owner's sign-in.
- **Q-MP2 — The 600+ merged branches already on GitHub.** `delete_branch_on_merge` acts only on new
  merges. Recommendation: delete a branch when a merged PR's head commit equals its tip (GitHub can
  restore each from its PR page); owner's go first, as it acts on the public repository.
- **Q-MP3 — claude-mem's database** (`~/.claude-mem`) is per machine too, and `sync.sh` does not carry it.
  Recommendation: claude-mem's own cloud sync, or accept separate histories; never rsync a live database.

## 4. Progress log

- 2026-12-12 — Kit built. `cleanup-merged.sh` moved into the repository from `~/.local/bin` and
  tightened: a branch NAME with a merged PR no longer counts as merged; the commit must be. Dry run on
  the MacBook's 21 worktrees: the same decisions as the old script (4 removed, 17 kept, 3 branches),
  and `--only` kept an unmerged worktree. `sync.sh check` found the work in §1. `sync.sh notes` tested
  against a second home folder through a stand-in ssh (the mini was offline, Remote Login off here):
  memory went both ways, newer won, the older copy was kept; a board on one side only first failed
  ("No such file") — the folder is now created on the other side first — then synced.
