#!/bin/bash
# Write each service's settings from Parameter Store into /run/silvicom (a tmpfs) — Q-AWS14 (b).
#
#   fetch-settings.sh <staging|production> [service ...]     (default: api web console)
#
# Called by deploy.sh on every deploy and by silvicom-boot.service after every reboot (a tmpfs is
# empty after one), and by keywatch.sh for `keywatch` at every pass. Each file is bind-mounted read-only into its container at /run/settings.env and
# read by the `import "dotenv/config"` every entry point already starts with, pointed there by
# DOTENV_CONFIG_PATH (compose.yml). Docker therefore stores only the path in its container config on
# disk — the values exist in this tmpfs and in the process, nowhere else on the server.
#
# Values are single-quoted, which dotenv reads literally (no comment, `$` or escape handling), so a
# value means the same here as it does on Railway. The only values that cannot be written that way
# are refused rather than mangled. Files belong to uid 1000 — the image's `node` user — mode 0400.
set -euo pipefail

ENV_NAME="${1:?environment: staging or production}"
case "$ENV_NAME" in staging|production) ;; *) echo "unknown environment: $ENV_NAME" >&2; exit 2 ;; esac
REGION=us-west-2
SECRETS=/run/silvicom
APP_UID=1000

mountpoint -q "$SECRETS" || { echo "$SECRETS is not a tmpfs mount — refusing to write secrets" >&2; exit 3; }
umask 077
# The key watcher sends its alerts with the app's own mail and SMS credentials. They are read from
# api's path, not copied into keywatch's, so a rotation (AWS0) changes one value, not two.
KEYWATCH_FROM_API=(BREVO_API_KEY MAIL_FROM TELNYX_API_KEY TELNYX_FROM)
# The database backup (db-backup.sh) writes into the storage backup's bucket with its put-only IAM user:
# the same four values the api's storage backup uses, read from there for the same reason.
DBBACKUP_FROM_API=(STORAGE_BACKUP_S3_BUCKET STORAGE_BACKUP_S3_REGION STORAGE_BACKUP_AWS_ACCESS_KEY_ID STORAGE_BACKUP_AWS_SECRET_ACCESS_KEY)

params() { # <service> → one JSON array of {Name, Value}
  local svc=$1
  # JSON, not text output: a value is taken whole, whatever characters it holds.
  aws ssm get-parameters-by-path --region "$REGION" --path "/silvicom/$ENV_NAME/$svc" \
    --with-decryption --recursive --query Parameters --output json
  if [ "$svc" = keywatch ]; then
    aws ssm get-parameters --region "$REGION" --with-decryption --query Parameters --output json \
      --names "${KEYWATCH_FROM_API[@]/#//silvicom/$ENV_NAME/api/}"
  fi
  if [ "$svc" = dbbackup ]; then
    aws ssm get-parameters --region "$REGION" --with-decryption --query Parameters --output json \
      --names "${DBBACKUP_FROM_API[@]/#//silvicom/$ENV_NAME/api/}"
  fi
}

services=("${@:2}")
[ "${#services[@]}" -gt 0 ] || services=(api web console)
for svc in "${services[@]}"; do
  case "$svc" in api|web|console|keywatch|dbbackup) ;; *) echo "unknown service: $svc" >&2; exit 2 ;; esac
  tmp="$SECRETS/.$svc.env.new"
  params "$svc" | python3 -c '
import json, sys
out = []
# One JSON array per aws call (keywatch and dbbackup make two), so read every array on stdin.
text, i, found = sys.stdin.read(), 0, []
while text[i:].strip():
    i += len(text[i:]) - len(text[i:].lstrip())
    arr, i = json.JSONDecoder().raw_decode(text, i)
    found += arr
for p in found:
    name, value = p["Name"].rsplit("/", 1)[1], p["Value"]
    if "\x27" in value or "\n" in value or "\r" in value:
        sys.exit(f"{name}: a single quote or line break cannot be written literally for dotenv")
    out.append(f"{name}=\x27{value}\x27")
print("\n".join(sorted(out)))
' > "$tmp"
  [ -s "$tmp" ] || { echo "no parameters under /silvicom/$ENV_NAME/$svc" >&2; rm -f "$tmp"; exit 4; }
  chown "$APP_UID:$APP_UID" "$tmp"
  chmod 0400 "$tmp"
  mv -f "$tmp" "$SECRETS/$svc.env"
  echo "$svc: $(wc -l < "$SECRETS/$svc.env" | tr -d ' ') settings"
done

# A fingerprint of the app's settings, for compose.yml's `silvicom.settings` label. The containers read
# their settings file only when they start, so a secret rotated in Parameter Store (AWS0) reached
# nothing until the next commit's new image happened to restart them: a redeploy of the same commit
# left Docker nothing to change. With the label, changed settings are a changed container, and
# `compose up` recreates exactly the containers whose settings moved. 16 hex of a SHA-256 over all
# three files — it says that something changed, never what.
if [ -f "$SECRETS/api.env" ] && [ -f "$SECRETS/web.env" ] && [ -f "$SECRETS/console.env" ]; then
  cat "$SECRETS/api.env" "$SECRETS/web.env" "$SECRETS/console.env" | sha256sum | cut -c1-16 > "$SECRETS/settings.hash"
fi
