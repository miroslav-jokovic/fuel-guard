#!/bin/sh
# The next free migration number across EVERY chat (BUILD-BOARD-PRACTICE.md D-BB7): origin/main, every
# open PR's migration files, and the numbers claimed on every build board on this machine. Only a
# board's MAIN gives numbers out, and it runs this first.
#
# Boards are FOUND — any ~/Projects/<folder>/BOARD.md outside a git checkout — not named: the first copy
# named two boards by hand, so a third coordinator's claims would have been invisible. A board claim counts only in the window
# just above main's highest (default 100), so a PR number or a date on a board is not read as one.
set -u
REPO="${REPO:-$HOME/Projects/FuelGuard}"
WINDOW="${WINDOW:-100}"
cd "$REPO" && git fetch -q origin || exit 1
main_max=$(git ls-tree --name-only origin/main supabase/migrations/ | sed -n 's|.*/\([0-9]\{4\}\)_.*|\1|p' | sort -n | tail -1)
[ -n "$main_max" ] || { echo "no migrations found on origin/main" >&2; exit 1; }
main_max=$(echo "$main_max" | sed "s/^0*//"); main_max=${main_max:-0}
{
  echo "$main_max"
  gh pr list --state open --limit 300 --json files --jq '.[].files[].path' | sed -n 's|^supabase/migrations/\([0-9]\{4\}\)_.*|\1|p'
  for b in "$HOME"/Projects/*/BOARD.md; do
    [ -f "$b" ] && [ ! -e "$(dirname "$b")/.git" ] && grep -oE '\b[0-9]{4}\b' "$b"
  done
} | while read -r n; do
  n=$(echo "$n" | sed "s/^0*//"); n=${n:-0}
  [ "$n" -ge "$main_max" ] && [ "$n" -le $((main_max + WINDOW)) ] && echo "$n"
done | sort -n | uniq | tail -1 | awk -v m="$main_max" '{ printf "main %04d · highest taken %04d · next free %04d\n", m, $1, $1 + 1 }'
