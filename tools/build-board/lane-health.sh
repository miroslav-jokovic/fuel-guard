#!/bin/sh
# MAIN's one look at the whole build (BUILD-BOARD-PRACTICE.md D-BB8): every lane's newest status line
# and its age, the lanes waiting on MAIN first, then who holds this machine's ci:local slots (D-CIF8).
#
# The lanes are READ from BOARD.md's "## <LANE>" headings, not listed here: the first board's copy
# named its five lanes by hand, and a lane added later would have been silently missing.
#
#   lane-health.sh            STALE_MIN=90 by default: a lane silent that long while it has orders is
#                             flagged, for MAIN to nudge through the board or to name to the owner
set -u
DIR="$(cd "$(dirname "$0")" && pwd)"
STALE_MIN="${STALE_MIN:-90}"
now=$(date +%s)
lanes=$(sed -n 's/^## \([A-Z][A-Z0-9_-]*\)\( .*\)\{0,1\}$/\1/p' "$DIR/BOARD.md" | grep -vx 'ALL')

waiting=""; rest=""
for lane in $lanes; do
  f=$(ls -t "$DIR"/*-"$lane"-status.md 2>/dev/null | head -1)
  if [ -z "$f" ]; then rest="$rest$lane: no status file yet\n"; continue; fi
  age=$(( (now - $(date -r "$f" +%s)) / 60 ))
  first=$(head -1 "$f" | cut -c1-160)
  flag=""; [ "$age" -gt "$STALE_MIN" ] && flag="  << SILENT ${age} min"
  line="$lane: ${age} min · $first$flag\n"
  case "$first" in *"needs MAIN: yes"*) waiting="$waiting$line" ;; *) rest="$rest$line" ;; esac
done
# %b, not the text as the format: a status line may hold a "%".
[ -n "$waiting" ] && printf 'WAITING ON MAIN\n%b\n' "$waiting"
printf 'LANES\n%b' "$rest"

# Whose full ci:local runs this machine is serving, and who is queued behind them.
locks="${CI_LOCAL_LOCK_DIR:-$HOME/.silvicom-ci/locks}"
printf "\nCI SLOTS on %s (CI_LOCAL_SLOTS=%s)\n" "$(hostname -s)" "${CI_LOCAL_SLOTS:-1}"
held=0
for o in "$locks"/slot-*/owner; do
  [ -f "$o" ] || continue
  held=1
  t=$(sed -n 3p "$o"); [ -n "$t" ] || continue
  echo "  $(basename "$(dirname "$o")"): $(sed -n 4p "$o") · $(( (now - t) / 60 )) min"
done
[ "$held" = 1 ] || echo "  free"
