#!/bin/bash
# Each app server reads only ITS OWN environment's settings from Parameter Store (found 2026-12-08).
# OWNER-RUN with `!` — it changes an IAM role, which the auto-mode classifier refuses Claude.
#
#   AWS_PROFILE=silvicom bash infra/server/lock-parameter-reads.sh <staging|production> --check   read-only
#   AWS_PROFILE=silvicom bash infra/server/lock-parameter-reads.sh <staging|production>           lock, then prove
#   AWS_PROFILE=silvicom bash infra/server/lock-parameter-reads.sh <staging|production> --unlock  remove the lock
#
# What was wrong: both server roles carry AWS's `AmazonSSMManagedInstanceCore` (it is what lets
# `ssm send-command` deploy), and that policy allows `ssm:GetParameter(s)` on EVERY parameter in the account.
# Parameters use the account's default aws/ssm key, which decrypts for any principal allowed the SSM call.
# So the STAGING server — which runs every merge within minutes, with no release approval — could read
# PRODUCTION's settings: the database service key, the EFS Graph secret, the mail gateway's database login.
# Each role's own inline policy (`Silvicom<Env>ParametersAndDecrypt`) already names the one path it needs;
# the managed policy silently widened it.
#
# The fix is a Deny, not a replacement of the managed policy: an explicit Deny beats any Allow, so it holds
# whatever AWS later adds to its managed policy, and deploys keep working (send-command needs no parameter).
# It denies every parameter read OUTSIDE:
#   · /silvicom/<env>/*         — fetch-settings.sh's only reads (get-parameters-by-path + named get-parameters);
#   · AmazonCloudWatch-*        — the CloudWatch agent's own config (CloudWatchAgentServerPolicy).
# Nothing on the server reads anything else (2026-12-08: fetch-settings.sh, deploy.sh, compose.yml).
#
# Order: staging first, `--check` and the proof pass, then production. The proof runs ON the server
# (ssm send-command): its own settings are listed (count only, no values — names counted, because the CLI
# pages them and `length(Parameters)` prints one count per page: "10 10 … 1" failed the first proof,
# 2026-12-08, on a server that read all 71), and another environment's
# setting is refused — read without decryption, so even a wrong result never prints a secret.
# Undo: `--unlock` deletes the one inline policy this script adds; nothing else is touched.
set -euo pipefail
ENV_NAME="${1:?environment: staging or production}"; shift || true
case "$ENV_NAME" in staging) OTHER=production ;; production) OTHER=staging ;; *) echo "unknown environment: $ENV_NAME" >&2; exit 2 ;; esac
MODE=lock; for a in "$@"; do case "$a" in --check) MODE=check ;; --unlock) MODE=unlock ;; *) echo "unknown option: $a" >&2; exit 2 ;; esac; done

ACCOUNT=891568748437
REGION=us-west-2
export AWS_DEFAULT_REGION="$REGION" AWS_PAGER=""
ROLE="silvicom-$ENV_NAME-server"
POLICY=SilvicomParameterReadsOwnEnvOnly
P="arn:aws:ssm:$REGION:$ACCOUNT:parameter"
HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=../lib/iam-own-policies.sh
. "$HERE/../lib/iam-own-policies.sh"
say() { echo "• $*"; }
[ "$(aws sts get-caller-identity --query Account --output text)" = "$ACCOUNT" ] || { echo "AWS: not the silvicom account" >&2; exit 2; }

deny=$(jq -nc --arg own "$P/silvicom/$ENV_NAME/*" --arg cw "arn:aws:ssm:*:*:parameter/AmazonCloudWatch-*" '{
  Version: "2012-10-17",
  Statement: [{ Sid: "OnlyOwnEnvironmentParameters", Effect: "Deny",
    Action: ["ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath", "ssm:GetParameterHistory"],
    NotResource: [$own, $cw] }] }')

# The questions, asked of the role's own policies (iam-own-policies.sh): [action resource expected]
check() {
  local fail=0 q d
  for q in \
    "ssm:GetParametersByPath $P/silvicom/$ENV_NAME/api allowed" \
    "ssm:GetParameters $P/silvicom/$ENV_NAME/api/SUPABASE_SERVICE_ROLE_KEY allowed" \
    "ssm:GetParameter $P/AmazonCloudWatch-linux allowed" \
    "ssm:GetParameter $P/silvicom/$OTHER/api/SUPABASE_SERVICE_ROLE_KEY deny" \
    "ssm:GetParameters $P/silvicom/$OTHER/api/EFS_GRAPH_CLIENT_SECRET deny" \
    "ssm:GetParametersByPath $P/silvicom/$OTHER/api deny" \
    "ssm:GetParameter $P/silvicom-mailgw/production/DATABASE_URL deny" \
    "ssm:GetParameter $P/silvicom-mailgw/staging/DATABASE_URL deny"; do
    set -- $q
    d=$(role_can "$ROLE" "$1" "$2")
    if { [ "$3" = allowed ] && [ "$d" = allowed ]; } || { [ "$3" = deny ] && [[ "$d" == *Deny ]]; }; then say "$ROLE $1 ${2#"$P"}: $d"
    else echo "✘ $ROLE $1 ${2#"$P"}: $d (expected $3)"; fail=1; fi
  done
  return $fail
}

prove() { # on the server itself
  local inst cmd out
  inst=$(aws ec2 describe-instances --filters Name=tag:Environment,Values="$ENV_NAME" Name=tag:Project,Values=silvicom360 \
    Name=instance-state-name,Values=running --query 'Reservations[].Instances[].InstanceId' --output text)
  [ "$(wc -w <<<"$inst")" -eq 1 ] || { echo "expected one running $ENV_NAME server, got: $inst" >&2; return 1; }
  cmd=$(aws ssm send-command --instance-ids "$inst" --document-name AWS-RunShellScript \
    --comment "parameter-read lock proof ($ENV_NAME): counts and refusals only, no values" \
    --parameters "{\"commands\":[
      \"echo own=\$(aws ssm get-parameters-by-path --region $REGION --path /silvicom/$ENV_NAME/api --query 'Parameters[].Name' --output text 2>&1 | wc -w | tr -d ' ')\",
      \"echo other=\$(aws ssm get-parameter --region $REGION --name /silvicom/$OTHER/api/SUPABASE_URL --query Parameter.Name --output text 2>&1 | grep -o 'AccessDenied\\\\|/silvicom/[a-z]*/api/SUPABASE_URL' | head -1)\"]}" \
    --query Command.CommandId --output text)
  aws ssm wait command-executed --command-id "$cmd" --instance-id "$inst" 2>/dev/null || true
  out=$(aws ssm get-command-invocation --command-id "$cmd" --instance-id "$inst" --query StandardOutputContent --output text)
  echo "$out" | sed 's/^/  on the server: /'
  grep -Eq '^own=[1-9][0-9]*$' <<<"$out" || { echo "✘ the server can no longer list its own settings — run --unlock now" >&2; return 1; }
  grep -q '^other=AccessDenied$' <<<"$out" || { echo "✘ the server can still read $OTHER's settings" >&2; return 1; }
  say "proved on $inst: own settings readable, $OTHER's refused"
}

case "$MODE" in
check) check && say "$ROLE reads only its own environment's settings" ;;
unlock) aws iam delete-role-policy --role-name "$ROLE" --policy-name "$POLICY" && say "lock removed from $ROLE" ;;
lock)
  aws iam put-role-policy --role-name "$ROLE" --policy-name "$POLICY" --policy-document "$deny"
  say "lock written on $ROLE; IAM takes a few seconds to apply"; sleep 15
  check || { echo "✘ check failed — the lock stays (it only denies); inspect, or --unlock" >&2; exit 1; }
  prove
  ;;
esac
