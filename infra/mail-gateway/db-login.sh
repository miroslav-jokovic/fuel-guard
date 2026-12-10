#!/bin/bash
# The mail gateway's database login (docs/plans/dispatch-loads/BROKER-MAIL-READER-PLAN.md, D-BMR3).
# OWNER-RUN with `!`: it changes a database role and writes Parameter Store, which the auto-mode
# classifier refuses Claude (memory: fuelguard-prod-db-access, aws-migration-position).
#
#   bash infra/mail-gateway/db-login.sh <staging|production> check        read-only: role + parameter state
#   bash infra/mail-gateway/db-login.sh <staging|production> probe        P0: throwaway login, pooler proof
#   bash infra/mail-gateway/db-login.sh <staging|production> probe-drop   P0: remove the throwaway login
#   bash infra/mail-gateway/db-login.sh <staging|production> login        after PR-a: turn mail_gateway on
#                                                                          (re-running it = rotating it)
#   bash infra/mail-gateway/db-login.sh <staging|production> seed         write the ONE config row (P1)
#   bash infra/mail-gateway/db-login.sh <staging|production> on|off       switch the gateway on / off
#   bash infra/mail-gateway/db-login.sh <staging|production> body on|off  body reading (Q-BMR9: day 4)
#   bash infra/mail-gateway/db-login.sh <staging|production> approve       D-BMR16: the owner's approved list
#   bash infra/mail-gateway/db-login.sh <staging|production> approve-off   …taken out of force (after IT scopes badge 2)
#   bash infra/mail-gateway/db-login.sh <staging|production> secret-until YYYY-MM-DD|off   the workaround's end
#
# D-BMR16 WORKAROUND (0741): while the production gateway signs in with the EFS registration's tenant-wide
# secret, Microsoft does not limit whose mail it opens; these three commands are the limit. `approve` takes
# MAILGW_APPROVE_EMAILS (comma-separated, lower-case, each inside the gateway's mail domains) and REPLACES the
# list — a dispatcher, a wrongly linked person or an admin-added mailbox off it is not read, and Settings ›
# Mail reading shows a dispatcher off it as "Not approved". `secret-until` sets the date at which the
# database switches the gateway off (at most 60 days ahead; needs the list). Both are written here, as the
# postgres user, and nowhere else: no API code and no gateway function can change them.
#
# `seed` takes MAILGW_ORG_ID (the org's id), MAILGW_MAIL_DOMAINS (e.g. "silvicominc.com", Q-BMR10) and
# MAILGW_EXCLUDE_EMAILS (Q-BMR11: linked dispatchers left out on purpose, comma-separated sign-in
# emails — each must be a member of that org, or nothing is written). It always writes the row
# switched OFF; `on` is a separate, deliberate act. Until P2's admin screen replaces it, this is the
# "seed statement" of D-BMR3 — run by a person, because the org and the people are facts of one
# database, not of the code, and a migration would carry production's ids into the public repo.
# Needs: AWS_PROFILE=silvicom, `supabase login` done, psql, python3, jq.
# Inputs (environment): MAILGW_PROJECT_REF — REQUIRED for staging (Supabase dashboard → Project
# Settings → General → Reference ID); production's is public in the repo already.
# MAILGW_POOLER_HOST — the "Transaction pooler" host from the dashboard's Connect panel. Defaults per
# environment, because the two projects sit on DIFFERENT pooler clusters (measured 2026-11-24: staging
# answers on aws-0-us-west-2, production on aws-1-us-west-2; the wrong one says "tenant/user … not
# found" before it asks for a password).
#
# Why each choice:
# - **No password ever reaches the database in clear.** The script makes a SCRAM-SHA-256 verifier
#   locally and sends `alter role … password 'SCRAM-SHA-256$…'`, which Postgres stores as given. The
#   Management API request, any statement log and pg_authid hold only the verifier. The password
#   itself exists in this shell's memory and in one SecureString parameter — never in argv (`ps`),
#   never on screen, never in a migration (D-BMR3).
# - **SQL goes through `supabase db query --project-ref` in an EMPTY workdir.** Run from the main
#   checkout, `--linked` without the flag would target whatever that checkout is linked to
#   (production). With an empty workdir a missing ref is refused, not defaulted — checked 2026-11-24:
#   "LegacyProjectNotLinkedError: Cannot find project ref".
# - **`probe` uses a throwaway role, not mail_gateway.** P0 must prove the pooler accepts a custom
#   login (V8: the user name form `role.<project>` is inferred, not documented) BEFORE PR-a creates the
#   real role; creating the real role here would put a second author on what the migration owns.
#   The throwaway has no grant at all, so it also shows a table is refused.
set -euo pipefail

ENV_NAME="${1:?environment: staging or production}"
MODE="${2:?mode: check | probe | probe-drop | login | seed | on | off | body | approve | approve-off | secret-until}"
case "$ENV_NAME" in staging|production) ;; *) echo "unknown environment: $ENV_NAME" >&2; exit 2 ;; esac
case "$MODE" in check|probe|probe-drop|login|seed|on|off|body|approve|approve-off|secret-until) ;; *) echo "unknown mode: $MODE" >&2; exit 2 ;; esac

ACCOUNT=891568748437
export AWS_DEFAULT_REGION=us-west-2
PROD_REF=nsjszqnfppczbnligxll
if [ "$ENV_NAME" = production ]; then REF="${MAILGW_PROJECT_REF:-$PROD_REF}"; else
  REF="${MAILGW_PROJECT_REF:?set MAILGW_PROJECT_REF to the STAGING project ref}"
  [ "$REF" != "$PROD_REF" ] || { echo "MAILGW_PROJECT_REF is production's ref — refusing for staging" >&2; exit 2; }
fi
if [ "$ENV_NAME" = production ]; then DEFAULT_POOLER=aws-1-us-west-2.pooler.supabase.com; else DEFAULT_POOLER=aws-0-us-west-2.pooler.supabase.com; fi
POOLER_HOST="${MAILGW_POOLER_HOST:-$DEFAULT_POOLER}"
PARAMS="/silvicom-mailgw/$ENV_NAME"
for t in aws supabase psql python3 jq openssl; do command -v "$t" >/dev/null || { echo "missing tool: $t" >&2; exit 2; }; done
who=$(aws sts get-caller-identity --query Account --output text)
[ "$who" = "$ACCOUNT" ] || { echo "AWS: signed in to account $who, not $ACCOUNT — stop" >&2; exit 2; }

say() { echo "• $*"; }
WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT; chmod 700 "$WORK"
q() { # <sql> → the rows as a JSON array (Management API, as the dashboard's `postgres` user)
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
put_secret() { # <name> <value> — via a 0600 file, so the value is never an argument
  local f="$WORK/p.json"
  jq -n --arg n "$1" --arg v "$2" '{Name:$n,Value:$v,Type:"SecureString",Overwrite:true}' > "$f"
  aws ssm put-parameter --cli-input-json "file://$f" >/dev/null; rm -f "$f"
}
connect_test() { # <role> <password> <port> → prints "ok <current_user>" or the error's first line
  PGPASSWORD="$2" PGCONNECT_TIMEOUT=10 psql "host=$POOLER_HOST port=$3 dbname=postgres user=$1.$REF sslmode=require" \
    -XAtqc "select 'ok ' || current_user" 2>&1 | head -1
}
# What the approved list leaves out, both kinds (audit M#6a, 2026-12-09): a dispatcher the roster derives, AND a
# mailbox an admin added on Settings › Mail reading (maintenance's bills mailbox) — the second used to show only by
# its absence from "read now". An added row the list function drops for any reason (off the approved list, off the
# company domains, no purpose left) is printed; Settings › Mail reading says which reason. Reads only.
not_read_report() {
  say "dispatchers NOT read for approval: $(q "select coalesce(array_agg(r.email order by r.email), '{}') from mail_gateway_config c, mailgw_mailbox_roster(c.org_id) r where r.reason = 'not_approved'")"
  say "added mailboxes NOT read (approval, domain or purpose — see Settings › Mail reading): $(q "select coalesce(array_agg(a.mailbox order by a.mailbox), '{}') from mail_gateway_config c join mail_gateway_list a on a.org_id = c.org_id and a.kind = 'added' where a.mailbox not in (select l.mailbox from mailgw_mailbox_list(c.org_id) l)")"
  say "mail reading stops on (secret sign-in end; null = not in use): $(q "select secret_sign_in_until from mail_gateway_config")"
}
role_state() { q "select rolname, rolcanlogin, rolconnlimit, rolinherit from pg_roles where rolname = '$1'"; }

say "environment $ENV_NAME, project $REF, pooler $POOLER_HOST"
case "$MODE" in
check)
  for r in mail_gateway mailgw_probe; do say "role $r: $(role_state "$r")   ([] = does not exist)"; done
  say "config row: $(q "select org_id, enabled, body_reading, mail_domains, cardinality(excluded_user_ids) excluded, canary_result, disabled_reason, cardinality(approved_mailboxes) approved, secret_sign_in_until from mail_gateway_config")"
  say "approved list (null = not in force): $(q "select approved_mailboxes from mail_gateway_config")"
  say "read now (D-BMR16 — compare with your approved list): $(q "select coalesce(array_agg(l.mailbox order by l.mailbox), '{}') from mail_gateway_config c, mailgw_mailbox_list(c.org_id) l")"
  not_read_report
  for p in DATABASE_URL DATABASE_URL_PROBE; do
    if aws ssm describe-parameters --parameter-filters "Key=Name,Values=$PARAMS/$p" --query 'Parameters[0].LastModifiedDate' --output text | grep -qv None; then
      say "parameter $PARAMS/$p exists (value not read)"; else say "parameter $PARAMS/$p: none"; fi
  done
  ;;
probe)
  pw=$(openssl rand -hex 32)
  v=$(printf %s "$pw" | verifier)
  # A plain CREATE (not guarded): a leftover throwaway from an earlier run is dropped first, so the
  # proof always runs against a role this run made.
  q "drop role if exists mailgw_probe" >/dev/null
  q "create role mailgw_probe login noinherit connection limit 2 password '$v'" >/dev/null
  say "throwaway role mailgw_probe created: $(role_state mailgw_probe)"
  ok6543=$(connect_test mailgw_probe "$pw" 6543)
  say "pooler port 6543, user mailgw_probe.<project>: $ok6543"
  say "pooler port 5432, user mailgw_probe.<project>: $(connect_test mailgw_probe "$pw" 5432)"
  refused=$(PGPASSWORD="$pw" psql "host=$POOLER_HOST port=6543 dbname=postgres user=mailgw_probe.$REF sslmode=require" \
    -XAtqc "select 1 from public.organizations limit 1" 2>&1 | head -1 || true)
  say "table read as mailgw_probe (must be 'permission denied'): $refused"
  # Written only when the gateway's own port (the transaction pooler) took the login, so a failed
  # proof never leaves a parameter behind that looks like a working one (found 2026-11-24).
  if [ "$ok6543" != "ok mailgw_probe" ]; then
    echo "port 6543 refused the login — parameter NOT written. Fix the host (MAILGW_POOLER_HOST) and re-run; '$0 $ENV_NAME probe-drop' removes the role" >&2
    exit 4
  fi
  put_secret "$PARAMS/DATABASE_URL_PROBE" "postgresql://mailgw_probe.$REF:$pw@$POOLER_HOST:6543/postgres?sslmode=require"
  say "wrote $PARAMS/DATABASE_URL_PROBE (transaction pooler) — now run prove.sh $ENV_NAME, then: $0 $ENV_NAME probe-drop"
  ;;
probe-drop)
  q "drop role if exists mailgw_probe" >/dev/null
  aws ssm delete-parameter --name "$PARAMS/DATABASE_URL_PROBE" 2>/dev/null && say "deleted $PARAMS/DATABASE_URL_PROBE" || say "no $PARAMS/DATABASE_URL_PROBE to delete"
  say "role mailgw_probe: $(role_state mailgw_probe)   ([] = gone)"
  ;;
login)
  state=$(role_state mail_gateway)
  [ "$state" != "[]" ] || { echo "role mail_gateway does not exist on $ENV_NAME — its migration (PR-a) has not been applied here yet" >&2; exit 3; }
  pw=$(openssl rand -hex 32)
  v=$(printf %s "$pw" | verifier)
  # LOGIN and the password only. Everything else about the role (noinherit, connection limit,
  # statement_timeout, its EXECUTE grants) belongs to the migration, where the gates can see it.
  q "alter role mail_gateway with login password '$v'" >/dev/null
  result=$(connect_test mail_gateway "$pw" 6543)
  say "login test through the transaction pooler: $result"
  case "$result" in "ok mail_gateway") ;; *) echo "login failed — parameter NOT written. The role now has a password nobody holds: fix the cause and re-run" >&2; exit 4 ;; esac
  put_secret "$PARAMS/DATABASE_URL" "postgresql://mail_gateway.$REF:$pw@$POOLER_HOST:6543/postgres?sslmode=require"
  say "wrote $PARAMS/DATABASE_URL; the gateway reads it at its next cold start"
  ;;
seed)
  org="${MAILGW_ORG_ID:?set MAILGW_ORG_ID to the org the gateway serves}"
  domains="${MAILGW_MAIL_DOMAINS:?set MAILGW_MAIL_DOMAINS, e.g. silvicominc.com}"
  [[ "$org" =~ ^[0-9a-f-]{36}$ ]] || { echo "MAILGW_ORG_ID is not a uuid" >&2; exit 2; }
  [[ "$domains" =~ ^[a-z0-9.,-]+$ ]] || { echo "MAILGW_MAIL_DOMAINS: lower-case domains, comma-separated, nothing else" >&2; exit 2; }
  emails="${MAILGW_EXCLUDE_EMAILS:-}"
  [[ "$emails" =~ ^[a-z0-9.@,_+-]*$ ]] || { echo "MAILGW_EXCLUDE_EMAILS: lower-case addresses, comma-separated" >&2; exit 2; }
  # One statement: the excluded addresses resolve to members of THIS org, or nothing is inserted — a
  # typo can never leave someone silently read.
  out=$(q "with want as (select unnest(string_to_array(nullif('$emails', ''), ',')) e),
              hit as (select u.id from want w join auth.users u on lower(u.email) = w.e
                       join public.memberships m on m.user_id = u.id and m.org_id = '$org')
           insert into public.mail_gateway_config (org_id, enabled, body_reading, mail_domains, excluded_user_ids)
           select '$org', false, false, string_to_array('$domains', ','), coalesce((select array_agg(id) from hit), '{}')
            where (select count(*) from want) = (select count(*) from hit)
           on conflict (org_id) do update
              set mail_domains = excluded.mail_domains, excluded_user_ids = excluded.excluded_user_ids, updated_at = now()
           returning org_id, enabled, mail_domains, cardinality(excluded_user_ids) excluded")
  [ "$out" != "[]" ] || { echo "nothing written: an excluded address is not a member of that org, or the org does not exist" >&2; exit 4; }
  say "config row: $out  (switched OFF — '$0 $ENV_NAME on' when ready)"
  ;;
on|off)
  v=$([ "$MODE" = on ] && echo true || echo false)
  # Switching on clears a canary shut-off's reason: the person doing it has looked (D-BMR14).
  out=$(q "update public.mail_gateway_config set enabled = $v, updated_at = now(),
             disabled_reason = case when $v then null else disabled_reason end
           returning enabled, canary_result, disabled_reason")
  [ "$out" != "[]" ] || { echo "no config row — run seed first" >&2; exit 4; }
  say "gateway: $out"
  ;;
approve)
  emails="${MAILGW_APPROVE_EMAILS:?set MAILGW_APPROVE_EMAILS to the comma-separated mailboxes the gateway may read}"
  [[ "$emails" =~ ^[a-z0-9._+-]+@[a-z0-9.-]+(,[a-z0-9._+-]+@[a-z0-9.-]+)*$ ]] || { echo "MAILGW_APPROVE_EMAILS: lower-case addresses, comma-separated, nothing else" >&2; exit 2; }
  # One statement: every address inside the gateway's own mail domains, or nothing is written.
  out=$(q "with want as (select distinct unnest(string_to_array('$emails', ',')) e)
           update public.mail_gateway_config c
              set approved_mailboxes = (select array_agg(e order by e) from want), updated_at = now()
            where not exists (select 1 from want where split_part(e, '@', 2) <> all (select lower(d) from unnest(c.mail_domains) d))
           returning cardinality(approved_mailboxes) approved")
  [ "$out" != "[]" ] || { echo "nothing written: an address is outside the gateway's mail domains, or there is no config row" >&2; exit 4; }
  say "approved: $out"
  say "approved list now: $(q "select approved_mailboxes from mail_gateway_config")"
  say "read from the next cycle: $(q "select coalesce(array_agg(l.mailbox order by l.mailbox), '{}') from mail_gateway_config c, mailgw_mailbox_list(c.org_id) l")"
  not_read_report
  ;;
approve-off)
  out=$(q "update public.mail_gateway_config set approved_mailboxes = null, updated_at = now() where secret_sign_in_until is null returning org_id")
  [ "$out" != "[]" ] || { echo "refused: the secret sign-in still has a date — first '$0 $ENV_NAME secret-until off' (and setup.sh MAILGW_EFS_SECRET=off)" >&2; exit 4; }
  say "approved list out of force: Microsoft's scope is the limit again"
  ;;
secret-until)
  d="${3:-}"
  if [ "$d" = off ]; then
    say "secret sign-in date: $(q "update public.mail_gateway_config set secret_sign_in_until = null, updated_at = now() returning secret_sign_in_until")"
    echo "  (a gateway still signing in with the secret now refuses every cycle — run setup.sh $ENV_NAME with MAILGW_EFS_SECRET=off)"
  else
    [[ "$d" =~ ^20[0-9]{2}-[01][0-9]-[0-3][0-9]$ ]] || { echo "secret-until YYYY-MM-DD | off" >&2; exit 2; }
    # Noon Central on that day; never more than 60 days ahead — a workaround is renewed by a person, on purpose.
    out=$(q "update public.mail_gateway_config set secret_sign_in_until = ('$d 12:00'::timestamp at time zone 'America/Chicago'), updated_at = now()
             where ('$d 12:00'::timestamp at time zone 'America/Chicago') between now() and now() + interval '60 days'
               and approved_mailboxes is not null
           returning secret_sign_in_until")
    [ "$out" != "[]" ] || { echo "nothing written: the date must be within the next 60 days, and the approved list must be set first ('approve')" >&2; exit 4; }
    say "the database switches the gateway off at: $out"
  fi
  ;;
body)
  case "${3:-}" in on) v=true ;; off) v=false ;; *) echo "body on|off" >&2; exit 2 ;; esac
  say "body reading: $(q "update public.mail_gateway_config set body_reading = $v, updated_at = now() returning body_reading")"
  if [ "$v" = true ]; then echo "  (Simo's role must be Application Mail.Read too, or every body read is refused — Q-BMR9)"; fi
  ;;
esac
