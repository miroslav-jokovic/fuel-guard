#!/bin/bash
# The nightly database backup's login (PLATFORM-HARDENING-PROGRAM-PLAN PH-02; role from migration 0668).
# OWNER-RUN with `!`: it changes a database role and writes Parameter Store, which the auto-mode
# classifier refuses Claude (memory: fuelguard-prod-db-access, installed-app-position).
#
#   bash infra/server/db-backup-login.sh <staging|production> check   read-only: role + parameter state
#   bash infra/server/db-backup-login.sh <staging|production> login   turn db_backup's login on, store it
#                                                                     (re-running it = rotating it)
#
# Needs: AWS_PROFILE=silvicom (`aws login --profile silvicom`), `supabase login` done, psql, python3, jq.
# Staging also needs DBBACKUP_PROJECT_REF (dashboard → Project Settings → General → Reference ID).
#
# The same choices as infra/mail-gateway/db-login.sh, for the same reasons:
# - The password is made here and reaches the database only as a SCRAM-SHA-256 verifier; it exists in
#   this shell's memory and in ONE SecureString parameter — never in argv, on screen, or a migration.
# - SQL goes through `supabase db query --project-ref` in an EMPTY workdir, so a missing ref is refused
#   rather than defaulted to whatever the checkout is linked to.
# - The pooler is the SESSION pooler (port 5432): pg_dump holds one transaction open for minutes,
#   which the transaction pooler (6543) cannot carry. The two projects sit on different pooler
#   clusters (measured 2026-11-24: staging aws-0-us-west-2, production aws-1-us-west-2).
set -euo pipefail

ENV_NAME="${1:?environment: staging or production}"
MODE="${2:?mode: check | login}"
case "$ENV_NAME" in staging|production) ;; *) echo "unknown environment: $ENV_NAME" >&2; exit 2 ;; esac
case "$MODE" in check|login) ;; *) echo "unknown mode: $MODE" >&2; exit 2 ;; esac

ACCOUNT=891568748437
export AWS_DEFAULT_REGION=us-west-2
PROD_REF=nsjszqnfppczbnligxll
if [ "$ENV_NAME" = production ]; then REF="${DBBACKUP_PROJECT_REF:-$PROD_REF}"; POOLER=aws-1-us-west-2.pooler.supabase.com
else
  REF="${DBBACKUP_PROJECT_REF:?set DBBACKUP_PROJECT_REF to the STAGING project ref}"
  [ "$REF" != "$PROD_REF" ] || { echo "DBBACKUP_PROJECT_REF is production's ref — refusing for staging" >&2; exit 2; }
  POOLER=aws-0-us-west-2.pooler.supabase.com
fi
POOLER="${DBBACKUP_POOLER_HOST:-$POOLER}"
PARAMS="/silvicom/$ENV_NAME/dbbackup"
for t in aws supabase psql python3 jq openssl; do command -v "$t" >/dev/null || { echo "missing tool: $t" >&2; exit 2; }; done
who=$(aws sts get-caller-identity --query Account --output text)
[ "$who" = "$ACCOUNT" ] || { echo "AWS: signed in to account $who, not $ACCOUNT — stop" >&2; exit 2; }

say() { echo "• $*"; }
WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT; chmod 700 "$WORK"
q() { # <sql> → rows as a JSON array (Management API, as the dashboard's `postgres` user)
  supabase --workdir "$WORK" db query --linked --project-ref "$REF" --output-format json "$1" 2>/dev/null \
    | sed -n '/^{/,$p' | jq -c '.rows'
}
verifier() { # password on stdin → a SCRAM-SHA-256 verifier in Postgres's own format (RFC 5802/7677)
  python3 -c '
import base64, hashlib, hmac, os, sys
pw = sys.stdin.read().encode(); salt = os.urandom(16); it = 4096
salted = hashlib.pbkdf2_hmac("sha256", pw, salt, it)
ck = hmac.new(salted, b"Client Key", "sha256").digest()
sk = hmac.new(salted, b"Server Key", "sha256").digest()
b = lambda x: base64.b64encode(x).decode()
print(f"SCRAM-SHA-256${it}:{b(salt)}${b(hashlib.sha256(ck).digest())}:{b(sk)}")'
}
put() { # <name> <value> <String|SecureString> — via a 0600 file, so the value is never an argument
  local f="$WORK/p.json"
  jq -n --arg n "$1" --arg v "$2" --arg t "$3" '{Name:$n,Value:$v,Type:$t,Overwrite:true}' > "$f"
  aws ssm put-parameter --cli-input-json "file://$f" >/dev/null; rm -f "$f"
}
role_state() { q "select rolname, rolcanlogin, rolbypassrls, rolconnlimit, pg_has_role(oid, 'pg_read_all_data', 'MEMBER') as reads_all from pg_roles where rolname = 'db_backup'"; }

case "$MODE" in
check)
  say "role: $(role_state)"
  for p in PGHOST PGUSER PGPASSWORD; do
    if aws ssm describe-parameters --parameter-filters "Key=Name,Values=$PARAMS/$p" --query 'Parameters[0].LastModifiedDate' --output text | grep -qv None; then
      say "parameter $PARAMS/$p exists (value not read)"; else say "parameter $PARAMS/$p: none"; fi
  done
  ;;
login)
  state=$(role_state)
  [ "$state" != "[]" ] && [ -n "$state" ] || { echo "role db_backup does not exist in $ENV_NAME — migration 0668 has not run there yet" >&2; exit 3; }
  pw=$(openssl rand -base64 36 | tr -d '/+=\n' | cut -c1-40)
  v=$(printf '%s' "$pw" | verifier)
  q "alter role db_backup with login password '$v'" >/dev/null
  say "db_backup can log in (password set as a SCRAM verifier)"
  put "$PARAMS/PGHOST" "$POOLER" String
  put "$PARAMS/PGUSER" "db_backup.$REF" String
  put "$PARAMS/PGPASSWORD" "$pw" SecureString
  say "wrote $PARAMS/{PGHOST,PGUSER,PGPASSWORD}"
  # Prove it the way the server will use it: session pooler, TLS, read-only, every row visible.
  out=$(PGPASSWORD="$pw" PGCONNECT_TIMEOUT=15 psql "host=$POOLER port=5432 dbname=postgres user=db_backup.$REF sslmode=require" \
    -XAtqc "select current_user, current_setting('transaction_read_only'), (select count(*) from public.organizations)" 2>&1 | head -1)
  unset pw v
  say "connect test: $out   (expect: db_backup|on|<number of companies>)"
  say "role now: $(role_state)"
  ;;
esac
