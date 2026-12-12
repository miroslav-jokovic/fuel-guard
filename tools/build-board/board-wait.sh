#!/bin/sh
# Blocks until something on a build board changes, then prints what changed and exits.
# Run it with Bash run_in_background: its exit re-invokes the waiting chat, which is how MAIN and the
# lanes hand work to each other without the owner pasting prompts (BUILD-BOARD-PRACTICE.md D-BB3).
#
#   board-wait.sh lane <LANE>   wakes when BOARD.md's "## ALL" or "## <LANE>" section changes
#   board-wait.sh main          wakes when any lane's status file is written or added
#
# It reads the board in its own folder (new-board.sh copies it there). It checks every 30 s with a
# checksum: no model, no network, near-zero memory — watching is not what loads a machine. After
# BOARD_WAIT_MAX_SECONDS (default 6 h) it prints NO CHANGE and exits; the chat then re-arms it.
set -u
DIR="$(cd "$(dirname "$0")" && pwd)"
BOARD="$DIR/BOARD.md"
MAX="${BOARD_WAIT_MAX_SECONDS:-21600}"
STEP="${BOARD_WAIT_STEP:-30}"
MODE="${1:-}"
LANE="${2:-}"

section() { # prints the "## <name>" section of BOARD.md, heading included
  awk -v h="## $1" '$0 == h || index($0, h " ") == 1 { on = 1; print; next } on && /^## / { on = 0 } on' "$BOARD"
}

snapshot() {
  case "$MODE" in
    lane) { section ALL; section "$LANE"; } | shasum ;;
    main) find "$DIR" -maxdepth 1 -name '*-status.md' -exec shasum {} + | sort -k2 ;;
  esac
}

case "$MODE" in
  lane) [ -n "$LANE" ] || { echo "usage: $0 lane <LANE> | main" >&2; exit 2; }
        [ -n "$(section "$LANE")" ] || { echo "BOARD.md has no \"## $LANE\" section" >&2; exit 2; } ;;
  main) ;;
  *) echo "usage: $0 lane <LANE> | main" >&2; exit 2 ;;
esac

before="$(snapshot)"
waited=0
while [ "$waited" -lt "$MAX" ]; do
  sleep "$STEP"
  waited=$((waited + STEP))
  after="$(snapshot)"
  [ "$after" = "$before" ] && continue
  if [ "$MODE" = lane ]; then
    echo "BOARD CHANGED for $LANE after ${waited}s. Your orders now:"
    section ALL
    section "$LANE"
  else
    echo "LANE FILES CHANGED after ${waited}s:"
    printf '%s\n' "$after" | while read -r sum file; do
      printf '%s\n' "$before" | awk -v s="$sum" '$1 == s { found = 1 } END { exit !found }' && continue
      echo "== $(basename "$file")"
      head -1 "$file"
    done
  fi
  exit 0
done
echo "NO CHANGE in ${MAX}s ($MODE ${LANE}). Nothing to do: re-arm board-wait.sh."
exit 0
