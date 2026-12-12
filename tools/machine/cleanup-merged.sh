#!/bin/bash
# Removes worktrees and local branches whose work is already on GitHub's main, so parallel Claude chats
# stop filling the disk (MACHINE-PRACTICE.md D-MP4). Four manual cleanups in a month before it ran on
# a schedule (2026-10-23: 158 worktrees, 47 GB; 2026-11-19: 8 GB free); ~0.4 GB a worktree.
#
#   tools/machine/cleanup-merged.sh                 every worktree and branch (launchd runs this twice a day)
#   tools/machine/cleanup-merged.sh --only <path>   just that worktree and its branch, now — the step a chat
#                                                   runs after ITS PR merged (it knows it is done, so the
#                                                   6-hour quiet rule is skipped; every other rule holds)
#   DRY_RUN=1 …                                     says what it would do and does nothing
#
# A worktree is removed only when ALL hold; anything else is logged KEEP with the reason:
#   1. MERGED: its HEAD is inside origin/main, or is exactly the commit a merged PR merged. A merged PR
#      is green on `build` (branch protection requires it), so "merged" already means "CI passed".
#      A branch NAME with a merged PR is not enough: the name may have been reused for new work.
#   2. no modified or staged tracked file;
#   3. no commit that exists on no remote;
#   4. (not with --only) no git activity and no file written in the last 6 hours: a chat may be mid-task.
# Untracked, not-ignored files are COPIED to <repo>-worktree-leftovers/<date>/ first. A branch is deleted
# under rule 1, when nothing has it checked out. Every deletion is logged with its sha:
# `git branch <name> <sha>` brings it back.
set -uo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

# The repository's MAIN checkout, wherever this copy runs from (a worktree, or ~/.local/bin via install.sh).
REPO="${CLEANUP_REPO:-}"
if [ -z "$REPO" ]; then
  common=$(git -C "$(dirname "$0")" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) \
    && REPO=$(dirname "$common")
fi
[ -n "$REPO" ] && [ -d "$REPO/.git" ] || { echo "cleanup-merged: set CLEANUP_REPO to the main checkout" >&2; exit 2; }
LEFTOVERS="${REPO}-worktree-leftovers"
IDLE_MINUTES="${CLEANUP_IDLE_MINUTES:-360}"
DRY="${DRY_RUN:-0}"
ONLY=""; ONLY_BRANCH=""
if [ "${1:-}" = "--only" ]; then
  ONLY=$(cd "${2:?--only needs a worktree path}" && pwd -P) || exit 2
fi
NOW=$(date +%s)
STAMP=$(date +%Y-%m-%d)
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*"; }

cd "$REPO" || exit 1
[ "$ONLY" = "$(pwd -P)" ] && { log "KEEP $ONLY: the main checkout is never removed"; exit 0; }
git fetch --quiet --prune origin || { log "ERROR git fetch failed; nothing removed"; exit 1; }
# Without the PR list rule 1's second half cannot be judged; refuse rather than guess.
if ! gh pr list --state merged --limit 4000 --json headRefName,headRefOid \
     --jq '.[] | "\(.headRefName)\t\(.headRefOid)"' > "$TMP/merged.tsv" || [ ! -s "$TMP/merged.tsv" ]; then
  log "ERROR gh pr list failed (auth?); nothing removed"; exit 1
fi

merged_tip() { awk -F'\t' -v b="$1" -v s="$2" '$1==b && $2==s{f=1} END{exit !f}' "$TMP/merged.tsv"; }
merged() { git merge-base --is-ancestor "$2" origin/main 2>/dev/null || { [ -n "$1" ] && merged_tip "$1" "$2"; }; }
free_gb() { df -g "$REPO" | awk 'NR==2{print $4}'; }

free_before=$(free_gb)
removed=0; kept=0; deleted=0

# ---- worktrees -------------------------------------------------------------------------------------
git worktree list --porcelain | awk '/^worktree /{w=substr($0,10)} /^HEAD /{h=$2}
  /^branch /{b=$2; sub("refs/heads/","",b); print w"\t"b"\t"h} /^detached/{print w"\t-\t"h}' > "$TMP/wt.tsv"
# "-" marks a detached HEAD: bash `read` collapses an empty tab-separated field.
while IFS=$'\t' read -r wt br head; do
  [ "$wt" = "$REPO" ] && continue
  [ "$br" = "-" ] && br=""
  [ -d "$wt" ] || continue
  if [ -n "$ONLY" ]; then [ "$(cd "$wt" && pwd -P)" = "$ONLY" ] || continue; ONLY_BRANCH="$br"; fi
  why=""
  merged "$br" "$head" || why="not merged into main"
  [ -z "$why" ] && [ -n "$(git -C "$wt" status --porcelain --untracked-files=no 2>/dev/null)" ] && why="uncommitted edits"
  [ -z "$why" ] && [ "$(git -C "$wt" rev-list HEAD --not --remotes 2>/dev/null | wc -l | tr -d ' ')" != "0" ] && why="unpushed commits"
  if [ -z "$why" ] && [ -z "$ONLY" ]; then
    last=$(git -C "$wt" log -g -1 --format=%ct HEAD 2>/dev/null || echo 0)
    [ $(( (NOW - ${last:-0}) / 60 )) -lt "$IDLE_MINUTES" ] && why="git activity < ${IDLE_MINUTES} min"
    if [ -z "$why" ] && [ -n "$(find "$wt" \( -name node_modules -o -name .git -o -name dist \) -prune -o -type f -mmin -"$IDLE_MINUTES" -print 2>/dev/null | head -1)" ]; then
      why="files written < ${IDLE_MINUTES} min"
    fi
  fi
  if [ -n "$why" ]; then log "KEEP worktree $wt [$br]: $why"; kept=$((kept+1)); continue; fi

  git -C "$wt" ls-files --others --exclude-standard -z > "$TMP/untracked"
  if [ -s "$TMP/untracked" ]; then
    dest="$LEFTOVERS/$STAMP/$(basename "$wt")"
    if [ "$DRY" != "1" ]; then
      mkdir -p "$dest" && (cd "$wt" && xargs -0 -I{} rsync -R -- "{}" "$dest/") \
        || { log "KEEP worktree $wt: copying untracked files failed"; kept=$((kept+1)); continue; }
    fi
    log "SAVED untracked files of $wt -> $dest"
  fi
  if [ "$DRY" = "1" ]; then log "WOULD remove worktree $wt [$br]"; removed=$((removed+1)); continue; fi
  if git worktree remove --force "$wt"; then log "REMOVED worktree $wt [$br] head=$head"; removed=$((removed+1))
  else log "ERROR removing worktree $wt"; fi
done < "$TMP/wt.tsv"
[ -n "$ONLY" ] && [ "$removed$kept" = "00" ] && log "KEEP $ONLY: not a worktree of $REPO"
[ "$DRY" = "1" ] || git worktree prune

# ---- branches --------------------------------------------------------------------------------------
git for-each-ref refs/heads --format='%(refname:short)%09%(objectname)%09%(worktreepath)' > "$TMP/br.tsv"
while IFS=$'\t' read -r b sha wtp; do
  case "$b" in main|production) continue;; esac
  [ -n "$wtp" ] && continue
  [ -n "$ONLY" ] && [ "$b" != "$ONLY_BRANCH" ] && continue
  if merged "$b" "$sha"; then
    if [ "$DRY" = "1" ]; then log "WOULD delete branch $b $sha"
    else git branch -D "$b" >/dev/null && log "DELETED branch $b $sha"; fi
    deleted=$((deleted+1))
  fi
done < "$TMP/br.tsv"

log "DONE dry=$DRY worktrees_removed=$removed worktrees_kept=$kept branches_deleted=$deleted free_gb=${free_before}->$(free_gb)"
