# Build board kit

Parallel Claude chats building one plan: one coordinator (MAIN) and lanes, talking only through files.
The rules, and the incidents behind each one: `docs/plans/ship-pipeline/BUILD-BOARD-PRACTICE.md`.

    tools/build-board/new-board.sh <name> <LANE> [<LANE>…]

creates `~/Projects/<name>-board/` and prints the one prompt to paste into each chat. The board itself
is never committed (the repository is public); only this kit is. A board keeps the script copies it was
created with, so changing the kit never changes a build in progress.
