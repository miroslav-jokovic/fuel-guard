#!/bin/bash
# The nightly database backup (PLATFORM-HARDENING-PROGRAM-PLAN PH-02, D-PH3), run by
# silvicom-db-backup.timer on the server whose <env>.env says DB_BACKUP=true (production).
#
#   db-backup.sh            dump → s3://<bucket>/db/<env>/<YYYY-MM-DD>.dump, then <day>.<ok|failed>.json beside it
#   db-backup.sh --check    the same dump, read back with `pg_restore --list` and thrown away:
#                           proves the login, the pooler and pg_dump without writing to S3 (staging)
#
# WHY ON THE HOST, NOT IN THE WORKER. The app image has no pg_dump 17, and the worker is the wrong
# place for a 5–10 minute stream: the host already runs one-shot jobs this way (keywatch.sh), and a
# pinned client image (below) keeps the dump's version equal to the server's major (17).
#
# WHY IT CANNOT FILL THE DISK. The archive is never written here: pg_dump's stdout is piped straight
# into `aws s3 cp -` (multipart). A `tee` takes the SHA-256 on the way. A 30 GB disk once filled after
# six deploys (ssm-deploy.sh); a 1–2 GB file a night would have done it in two weeks.
#
# WHAT IT READS.
#   /silvicom/<env>/dbbackup/{PGHOST,PGUSER,PGPASSWORD}  — written by db-backup-login.sh (owner-run)
#   /silvicom/<env>/api/STORAGE_BACKUP_*                  — the storage backup's bucket and its put-only
#                                                            IAM user, reused, so a rotation is one value
# Both through fetch-settings.sh into the /run/silvicom tmpfs; the password reaches pg_dump as the
# PGPASSWORD environment variable passed BY NAME (`-e PGPASSWORD`), never in argv (`ps`).
#
# WHAT IT LEAVES. Every run writes `<day>.ok.json` or `<day>.failed.json`, success or failure, because
# `/api/version` reads it (modules/org/dbBackupHealth.ts): a run that failed must say so, or it reads as
# "no run yet". The OUTCOME IS IN THE KEY because the S3 user is put-only — it can list and write but never
# read an object back, so the api server's key cannot download a dump of the database (that would put every
# row one stolen key away). Until 2026-11-29 it was `<day>.json`, read with GetObject, which that user is
# refused: production read `unknown` on its first night.
# The bucket's default Object Lock (GOVERNANCE, 90 days) applies to both objects.
#
# WHEN. 03:30 America/Chicago: after the 01:07 release train (a migration must not queue behind the
# dump's ACCESS SHARE locks) and before the office day. `--lock-wait-timeout` makes the dump give up
# rather than wait behind a lock someone else holds.
set -uo pipefail
STACK=/opt/silvicom
# shellcheck disable=SC1091
. "$STACK/release.env"
MODE="${1:-run}"
case "$MODE" in run|--check) ;; *) echo "usage: db-backup.sh [--check]" >&2; exit 2 ;; esac

# postgres 17 client (production is 17.6; a client of the same major and a later minor is what pg_dump
# asks for), from AWS's mirror of Docker Hub's official image (no anonymous pull limit), pinned by its
# multi-arch index digest (read 2026-11-28) so a tag moved upstream cannot change what reads our database.
PG_IMAGE="public.ecr.aws/docker/library/postgres:17.7-alpine@sha256:bb377b7239d2774ac8cc76f481596ce96c5a6b5e9d141f6d0a0ee371a6e7c0f2"
SCHEMAS=(-n public -n auth -n storage -n supabase_migrations)
DAY=$(date -u +%F)
started=$(date -u +%FT%TZ)
t0=$(date +%s)
WORK=$(mktemp -d /run/silvicom/.dbbackup.XXXXXX); chmod 700 "$WORK"
trap 'rm -rf "$WORK"' EXIT
log() { echo "[db-backup] $*"; }

"$STACK/fetch-settings.sh" "$ENV_NAME" dbbackup >/dev/null || { log "settings could not be read"; exit 4; }
set -a
# shellcheck disable=SC1091
. /run/silvicom/dbbackup.env
set +a

manifest() { # <status> <bytes> <sha256> <error> → $WORK/manifest.json
  jq -n --arg env "$ENV_NAME" --arg day "$DAY" --arg status "$1" --arg started "$started" \
    --arg finished "$(date -u +%FT%TZ)" --argjson seconds "$(( $(date +%s) - t0 ))" \
    --argjson bytes "${2:-0}" --arg sha256 "${3:-}" --arg error "${4:-}" --arg image "$PG_IMAGE" \
    --arg commit "${APP_IMAGE##*:}" \
    '{env:$env, day:$day, status:$status, started_at:$started, finished_at:$finished, seconds:$seconds,
      bytes:$bytes, sha256:$sha256, error:$error, client_image:$image, release:$commit}' > "$WORK/manifest.json"
}
s3() { AWS_ACCESS_KEY_ID="$STORAGE_BACKUP_AWS_ACCESS_KEY_ID" AWS_SECRET_ACCESS_KEY="$STORAGE_BACKUP_AWS_SECRET_ACCESS_KEY" \
  aws s3 "$@" --region "$STORAGE_BACKUP_S3_REGION" --only-show-errors; }
publish() { # the manifest, success or failure — the API's only view of the run
  [ "$MODE" = run ] || return 0
  s3 cp "$WORK/manifest.json" "s3://$STORAGE_BACKUP_S3_BUCKET/db/$ENV_NAME/$DAY.$(jq -r .status "$WORK/manifest.json").json" \
    --content-type application/json --checksum-algorithm CRC32
}
fail() { log "FAILED: $1"; manifest failed 0 "" "$1"; publish; exit 1; }

for v in PGHOST PGUSER PGPASSWORD; do [ -n "${!v:-}" ] || fail "$v is not set (run db-backup-login.sh $ENV_NAME login)"; done
if [ "$MODE" = run ]; then
  for v in STORAGE_BACKUP_S3_BUCKET STORAGE_BACKUP_S3_REGION STORAGE_BACKUP_AWS_ACCESS_KEY_ID STORAGE_BACKUP_AWS_SECRET_ACCESS_KEY; do
    [ -n "${!v:-}" ] || { log "FAILED: $v is not set — nowhere to write"; exit 4; }
  done
fi
docker pull -q "$PG_IMAGE" >/dev/null || fail "could not pull $PG_IMAGE"

dump() {
  docker run --rm -i --network host --log-driver none \
    -e PGHOST -e PGUSER -e PGPASSWORD -e PGPORT=5432 -e PGDATABASE=postgres -e PGSSLMODE=require \
    -e PGAPPNAME=silvicom-db-backup -e PGCONNECT_TIMEOUT=20 \
    "$PG_IMAGE" pg_dump --format=custom --compress=6 --lock-wait-timeout=60s "${SCHEMAS[@]}" 2>"$WORK/pg_dump.err"
}

if [ "$MODE" = --check ]; then
  # The archive is read back WHOLE: `pg_restore --file=/dev/null` decodes every table's data, so a
  # truncated or corrupt stream fails here, and `--verbose` names each table it read. Until 2026-11-29
  # this was `pg_restore --list`, which on a pipe reads only the table of contents at the head of a
  # custom-format archive and exits — pg_dump then died "write /dev/stdout: broken pipe" on its first
  # table's data, so the check could never pass (SSM 3b158c2d, production, the first time it was run).
  dump | docker run --rm -i --network none --log-driver none "$PG_IMAGE" \
    pg_restore --verbose --file=/dev/null 2> "$WORK/restore.log"
  rc=("${PIPESTATUS[@]}")
  [ "${rc[0]}" -eq 0 ] || { log "pg_dump failed: $(tail -3 "$WORK/pg_dump.err" | tr '\n' ' ')"; exit 1; }
  [ "${rc[1]}" -eq 0 ] || { log "pg_restore could not read the archive back: $(tail -3 "$WORK/restore.log" | tr '\n' ' ')"; exit 1; }
  log "check ok: $(grep -c 'processing data for table' "$WORK/restore.log") tables' data read back, $(( $(date +%s) - t0 )) s; nothing written"
  exit 0
fi

key="db/$ENV_NAME/$DAY.dump"
dump | tee >(sha256sum | cut -d' ' -f1 > "$WORK/sha256") >(wc -c | tr -d ' ' > "$WORK/bytes") \
  | s3 cp - "s3://$STORAGE_BACKUP_S3_BUCKET/$key" --checksum-algorithm CRC32 --expected-size 50000000000
rc=("${PIPESTATUS[@]}")
sleep 1 # the two process substitutions finish writing just after the pipe does
[ "${rc[0]}" -eq 0 ] || fail "pg_dump exit ${rc[0]}: $(tail -3 "$WORK/pg_dump.err" | tr '\n' ' ' | cut -c1-400)"
[ "${rc[2]}" -eq 0 ] || fail "upload exit ${rc[2]}"
bytes=$(cat "$WORK/bytes" 2>/dev/null || echo 0)
# A dump of this database is ~1 GB; under 1 MB means pg_dump wrote almost nothing.
[ "$bytes" -gt 1000000 ] || fail "archive is only $bytes bytes"
manifest ok "$bytes" "$(cat "$WORK/sha256")" ""
publish || { log "FAILED: the archive is in S3 but its manifest could not be written"; exit 1; }
log "ok: $key, $bytes bytes, $(( $(date +%s) - t0 )) s"
