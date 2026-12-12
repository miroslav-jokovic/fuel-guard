#!/bin/sh
# Starts a build board: one coordinator chat (MAIN) and lane chats working one plan in parallel
# (docs/plans/ship-pipeline/BUILD-BOARD-PRACTICE.md).
#
#   tools/build-board/new-board.sh <name> <LANE> [<LANE>…]
#   tools/build-board/new-board.sh dsw2 PLAT RSCH RULES
#
# Creates ~/Projects/<name>-board/ with the board, its README, and the three scripts copied in, then
# prints the one prompt to paste into each chat. After that the owner pastes nothing: orders and
# reports move through the files (D-BB3), and after a crash or restart the SAME prompt resumes a chat.
#
# The board lives OUTSIDE git on purpose: the repository is public and the board is working notes
# between chats. Only this kit is versioned, so every build starts from the same, reviewed rules.
set -eu
KIT="$(cd "$(dirname "$0")" && pwd)"
[ $# -ge 2 ] || { echo "usage: $0 <name> <LANE> [<LANE>…]   (lane names: capitals, e.g. PLAT RSCH)" >&2; exit 2; }
NAME="$1"; shift
BOARD_DIR="${BOARD_DIR:-$HOME/Projects/$NAME-board}"
for lane in "$@"; do
  case "$lane" in ALL) echo "ALL is the shared section, not a lane" >&2; exit 2 ;; esac
  echo "$lane" | grep -qx '[A-Z][A-Z0-9_-]*' || { echo "lane \"$lane\": capitals, digits, - or _ only" >&2; exit 2; }
done
[ ! -e "$BOARD_DIR" ] || { echo "$BOARD_DIR already exists — a board is never overwritten" >&2; exit 1; }

mkdir -p "$BOARD_DIR"
cp "$KIT/board-wait.sh" "$KIT/lane-health.sh" "$KIT/next-migration.sh" "$BOARD_DIR/"
chmod +x "$BOARD_DIR"/*.sh
today=$(date +%Y-%m-%d)

{
  cat <<EOF
# $NAME — MAIN's orders to every lane

**Only MAIN writes this file.** Lanes read it and never edit it. A lane answers in its own status file
(README.md). Nothing is pasted in chat: in chat a lane says only "Report written: <file>".
Practice: docs/plans/ship-pipeline/BUILD-BOARD-PRACTICE.md in the repository.

## ALL

orders-v 1 · $today
- Read README.md in this folder, then the practice document. Write your first status file now.
- **CI:** at most ONE full \`pnpm ci:local\` per change, once the change is written and committed. A run
  printing "waiting for a slot … Held by: …" is queued behind another lane (D-CIF8): leave it running.
- **Merges:** your own green non-migration PR, \`gh pr merge <n> --merge\`. Migration PRs and anything
  \`merge-lane\` calls sensitive: write "ready to merge" in your status file; MAIN merges.
EOF
  for lane in "$@"; do
    printf '\n## %s\n\norders-v 0 · waiting for MAIN'"'"'s first orders\n' "$lane"
  done
  printf '\n## Migration numbers\n\nGiven out by MAIN only, from next-migration.sh. One line each: number · lane · what.\n'
} > "$BOARD_DIR/BOARD.md"

cat > "$BOARD_DIR/README.md" <<EOF
# $NAME — the build board

Outside git on purpose: the repository is public, and these files are working notes between chats.
The rules are docs/plans/ship-pipeline/BUILD-BOARD-PRACTICE.md; this is the short form.

- \`BOARD.md\` holds the orders. **Only MAIN writes it.** \`## ALL\` is for everyone; \`## <LANE>\` is yours.
  A section's \`orders-v\` goes up by one each time MAIN changes it.
- \`<YYYY-MM-DD>-<LANE>-status.md\` is a lane's report. **Only that lane writes it**, whole, in one write.
  Never edit another lane's file. (One shared file loses reports: each write replaces the whole file.)

First line of every status file — MAIN and lane-health.sh read only this line:
\`LANE <NAME>: <step> · PR <n|none> · <state> · migration <n|none> · orders-v <n> · next: <…> · needs MAIN: yes|no\`

Under it: \`## Done\`, \`## In progress\`, \`## Questions for MAIN\` (each with your recommendation), \`## Found\`
(gaps or plan errors, each with evidence). \`next:\` is what a fresh chat would do first if this one died.

Write it when you open a PR, when a PR merges, when you are blocked, when you have a question, and when
your orders are done. Then wait: \`$BOARD_DIR/board-wait.sh lane <LANE>\` in the background exits with
your new orders. NO CHANGE means run it again. After every merge, read BOARD.md yourself as well: a
background job can be killed when memory is low.

MAIN waits on \`board-wait.sh main\`, looks with \`lane-health.sh\`, and gives out migration numbers from
\`next-migration.sh\`.
EOF

lanes="$*"
cat <<EOF
Board ready: $BOARD_DIR  (lanes: $lanes)

── Paste into the MAIN chat ──────────────────────────────────────────────
You are MAIN, the coordinator of the "$NAME" build board at $BOARD_DIR. Read its README.md and
docs/plans/ship-pipeline/BUILD-BOARD-PRACTICE.md. You are the only writer of BOARD.md. Write each
lane's first orders from the plan, then run board-wait.sh main in the background, answer every lane
from the board, merge what the practice gives you to merge, and run lane-health.sh whenever you wake.
If this chat restarts, read BOARD.md and every status file, run lane-health.sh, and carry on.

── Paste into each lane chat (replace <LANE> with one of: $lanes) ──────
You are lane <LANE> of the "$NAME" build board at $BOARD_DIR. Read its README.md and
docs/plans/ship-pipeline/BUILD-BOARD-PRACTICE.md. Your orders are BOARD.md's "## ALL" and "## <LANE>".
Report only in your own status file; in chat say only "Report written: <file>". When done or blocked,
run board-wait.sh lane <LANE> in the background. If this chat restarts, read your newest status file
(its "next:") and BOARD.md, and carry on from there.
EOF
