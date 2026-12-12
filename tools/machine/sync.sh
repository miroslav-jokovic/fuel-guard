#!/bin/bash
# Moving between Macs (MACHINE-PRACTICE.md D-MP1–D-MP3): the Studio at the office is the main machine,
# the MacBook works at home. GitHub carries the code; this script checks nothing is left behind and
# carries the two things GitHub cannot (the repository is public): build boards and Claude's memory.
#
#   tools/machine/sync.sh check          BEFORE you leave a Mac: lists every piece of work that exists
#                                        only on this Mac (uncommitted, untracked, unpushed). Exit 1 if any.
#   tools/machine/sync.sh pull           WHEN you arrive: GitHub's latest main, the install it needs, and
#                                        your open PRs, each with the command to continue it here.
#   tools/machine/sync.sh notes <host>   boards + Claude memory, both ways with another Mac over ssh
#                                        (e.g. notes miroslav@studio.local). Per file, the newer copy wins;
#                                        every replaced copy is kept in ~/.silvicom-sync-backup/<time>/.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(dirname "$(git -C "$HERE" rev-parse --path-format=absolute --git-common-dir)")"
PROJECTS="$(dirname "$REPO")"
cmd="${1:-}"

# ---- check ------------------------------------------------------------------------------------------
check() {
  git -C "$REPO" fetch -q --prune origin || echo "⚠ could not reach GitHub: 'unpushed' below is against the last fetch"
  local risky=0
  while IFS=$'\t' read -r wt br; do
    [ -d "$wt" ] || continue
    local notes=()
    local edits untracked ahead
    edits=$(git -C "$wt" status --porcelain --untracked-files=no | wc -l | tr -d ' ')
    untracked=$(git -C "$wt" ls-files --others --exclude-standard | wc -l | tr -d ' ')
    ahead=$(git -C "$wt" rev-list HEAD --not --remotes 2>/dev/null | wc -l | tr -d ' ')
    [ "$edits" != 0 ] && notes+=("$edits uncommitted")
    [ "$untracked" != 0 ] && notes+=("$untracked untracked")
    [ "$ahead" != 0 ] && notes+=("$ahead commit(s) on no remote — git -C $wt push -u origin HEAD")
    if [ ${#notes[@]} -gt 0 ]; then
      risky=1
      local joined; joined=$(printf '%s, ' "${notes[@]}"); echo "✗ ${wt/#$HOME/~} [${br:-detached}]: ${joined%, }"
    fi
  done < <(git -C "$REPO" worktree list --porcelain | awk '/^worktree /{w=substr($0,10)}
           /^branch /{b=$2; sub("refs/heads/","",b); print w"\t"b} /^detached/{print w"\t"}')
  for b in "$PROJECTS"/*/BOARD.md; do
    [ -f "$b" ] && [ ! -e "$(dirname "$b")/.git" ] && echo "• board $(basename "$(dirname "$b")") is not on GitHub: carry it with 'sync.sh notes <host>'"
  done
  if [ "$risky" = 1 ]; then
    echo "Work above exists only on this Mac. Commit and push it (a draft PR is fine), or it stays here."
    return 1
  fi
  echo "✓ every worktree's work is on GitHub."
}

# ---- pull -------------------------------------------------------------------------------------------
pull() {
  git -C "$REPO" fetch -q --prune origin || { echo "could not reach GitHub" >&2; return 1; }
  if [ -n "$(git -C "$REPO" status --porcelain --untracked-files=no)" ]; then
    echo "⚠ $REPO has uncommitted edits: left as it is (not moved to the latest main)."
  else
    git -C "$REPO" checkout -q --detach origin/main && echo "✓ $REPO is at origin/main $(git -C "$REPO" rev-parse --short origin/main)"
    if ! cmp -s "$REPO/pnpm-lock.yaml" "$REPO/node_modules/.pnpm/lock.yaml"; then
      (cd "$REPO" && pnpm install --frozen-lockfile --prefer-offline >/dev/null && pnpm --filter @silvicom/shared build:rn >/dev/null) \
        && echo "✓ installed (the lockfile had changed)" || echo "✗ install failed: run 'pnpm install --frozen-lockfile' in $REPO"
    fi
  fi
  echo; echo "Your open PRs — to continue one here:"
  gh pr list --author @me --state open --json number,headRefName,title \
    --jq '.[] | "  #\(.number) \(.title)\n      git -C '"$REPO"' worktree add ../FG-\(.headRefName | sub("^claude/"; "")) \(.headRefName)"'
}

# ---- notes ------------------------------------------------------------------------------------------
notes() {
  local host="${1:?usage: sync.sh notes <ssh-host>}"
  local stamp backup
  stamp=$(date +%Y-%m-%d-%H%M%S)
  backup="$HOME/.silvicom-sync-backup/$stamp"
  # Claude keeps memory per project PATH. Same user name and the same ~/Projects/FuelGuard on both Macs
  # gives the same folder name; anything else would need a mapping, and is refused below.
  local slug="${REPO//\//-}"
  local mem=".claude/projects/$slug/memory"
  local dirs=("$mem")
  for b in "$PROJECTS"/*/BOARD.md; do
    [ -f "$b" ] && [ ! -e "$(dirname "$b")/.git" ] && dirs+=("${PROJECTS#$HOME/}/$(basename "$(dirname "$b")")")
  done
  # Boards that exist only on the other Mac.
  while read -r d; do [ -n "$d" ] && dirs+=("$d"); done < <(ssh -o BatchMode=yes -o ConnectTimeout=10 "$host" \
    "cd ~ && for b in ${PROJECTS#$HOME/}/*/BOARD.md; do [ -f \"\$b\" ] && [ ! -e \"\$(dirname \"\$b\")/.git\" ] && dirname \"\$b\"; done" 2>/dev/null)
  ssh -o BatchMode=yes -o ConnectTimeout=10 "$host" "test -d ~/${PROJECTS#$HOME/}/$(basename "$REPO")" \
    || { echo "$host has no ~/${PROJECTS#$HOME/}/$(basename "$REPO") (or ssh failed): the memory folders would not match" >&2; return 1; }
  # rsync reads a relative --backup-dir from the DESTINATION folder, which would put old copies inside
  # the memory folder itself; the other Mac's home is asked for once instead.
  local their_home
  their_home=$(ssh -o BatchMode=yes "$host" 'printf %s "$HOME"') || return 1
  local seen="" d
  for d in "${dirs[@]}"; do
    case " $seen " in *" $d "*) continue;; esac; seen="$seen $d"
    mkdir -p "$HOME/$d"
    ssh -o BatchMode=yes "$host" "mkdir -p ~/'$d'" || { echo "✗ ~/$d: could not create it on $host"; continue; }
    # -u: never replace a newer file. Both directions, so each side ends with the newer of every file.
    rsync -au --backup --backup-dir="$backup/from-$host/$d" -e "ssh -o BatchMode=yes" "$host:$d/" "$HOME/$d/" \
      && rsync -au --backup --backup-dir="$their_home/.silvicom-sync-backup/$stamp/from-$(hostname -s)/$d" -e "ssh -o BatchMode=yes" \
           "$HOME/$d/" "$host:$d/" \
      && echo "✓ ~/$d" || echo "✗ ~/$d did not sync"
  done
  [ -d "$backup" ] && echo "Replaced copies kept in $backup"
  return 0
}

case "$cmd" in
  check) check ;;
  pull) pull ;;
  notes) shift; notes "$@" ;;
  *) sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
