#!/bin/bash
# Sets up this Mac for Silvicom work (MACHINE-PRACTICE.md): the twice-daily merged-work cleanup (D-MP4).
# Run it once on every Mac, and again after this folder changes. Safe to re-run.
#
#   tools/machine/install.sh             install, or update in place
#   tools/machine/install.sh --remove    stop and remove the scheduled job
#
# The scheduled job runs a COPY in ~/.local/bin, not this file: a chat switching the main checkout to
# another branch must not change what launchd runs at 07:30. The copy is told the main checkout's path,
# which it cannot work out from ~/.local/bin. Paths come from $HOME and this checkout, so the same
# command sets up the MacBook, the mini and the Studio.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(dirname "$(git -C "$HERE" rev-parse --path-format=absolute --git-common-dir)")"
LABEL="com.silvicom.cleanup-merged"
BIN="$HOME/.local/bin/silvicom-cleanup-merged"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/silvicom-cleanup-merged.log"

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
if [ "${1:-}" = "--remove" ]; then
  rm -f "$PLIST" "$BIN"
  echo "Removed $LABEL."
  exit 0
fi

command -v gh >/dev/null && gh auth status >/dev/null 2>&1 \
  || { echo "gh is not signed in on this Mac: run 'gh auth login' first (the cleanup needs the merged-PR list)." >&2; exit 1; }
mkdir -p "$(dirname "$BIN")" "$(dirname "$PLIST")" "$(dirname "$LOG")"
install -m 755 "$HERE/cleanup-merged.sh" "$BIN"
# The first version lived at ~/.local/bin/fuelguard-cleanup-merged (2026-11-19, MacBook only).
rm -f "$HOME/.local/bin/fuelguard-cleanup-merged"

cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>$BIN</string></array>
  <key>EnvironmentVariables</key>
  <dict><key>CLEANUP_REPO</key><string>$REPO</string></dict>
  <key>StartCalendarInterval</key>
  <array>
    <dict><key>Hour</key><integer>7</integer><key>Minute</key><integer>30</integer></dict>
    <dict><key>Hour</key><integer>13</integer><key>Minute</key><integer>30</integer></dict>
  </array>
  <key>LowPriorityIO</key><true/>
  <key>Nice</key><integer>10</integer>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
EOF
plutil -lint -s "$PLIST"
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Installed $LABEL for $REPO: 07:30 and 13:30 daily, log $LOG."
echo "Preview now, deleting nothing: DRY_RUN=1 CLEANUP_REPO=$REPO $BIN"
