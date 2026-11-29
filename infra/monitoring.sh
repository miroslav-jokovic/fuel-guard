#!/bin/bash
# Production monitoring that lives in AWS, not in the repo's code (PLATFORM-HARDENING-PROGRAM-PLAN
# PH-03 outside uptime checks, owner ruling Q-PH9; PH-06 server memory and disk alarms).
# OWNER-RUN with `!`: creating alarms and health checks is refused to Claude ("Protected-Scope IaC
# Apply", 2026-11-28).
#
#   AWS_PROFILE=silvicom bash infra/monitoring.sh apply     create or update — idempotent, safe to re-run
#   AWS_PROFILE=silvicom bash infra/monitoring.sh status    read-only: what each check and alarm sees now
#
# WHY. Until now the only alarm that could hear production was platform-health.yml, a GitHub cron that
# runs a median 19 and up to 41 minutes apart and pages on the second failure, so an outage was heard
# 40–80 minutes late (PLATFORM-RELIABILITY-PLAN §1). Route 53 health checkers in several AWS regions
# fetch each URL every 30 seconds from OUTSIDE our server; a CloudWatch alarm fires when the check has
# failed for one minute — about 2½ minutes from the first refused request to the email.
#
# WHAT IS CHECKED. "Is it serving", not "is everything healthy":
#   · api.360…/healthz   must contain "status":"ok" (the api process answers and reads its schema)
#   · 360…/              must contain "<!doctype html>" (Caddy and the web container serve the app)
# NOT /api/version/ready: that turns 503 when a backup is stale or a lane is unheld, which
# platform-health already pages with the right words. One alarm per kind of failure, not two for one.
#
# WHERE. Route 53 publishes health-check metrics only in us-east-1, so the alarms and their SNS topic
# live there, not in us-west-2 with the server's alarms. The topic's email subscribers are COPIED from
# the server alarms' topic (silvicom-alarms, us-west-2) at each run, so this public script names no
# address and there is one list of who hears an alarm. A new subscriber must click the confirmation
# email once.
#
# TEXT MESSAGES. The organisation's service control policy denies SNS SMS (measured 2026-11-28:
# GetSMSSandboxAccountStatus "explicit deny in a service control policy"), so this alarm emails. A
# text goes through Telnyx in PH-03b, as platform-health's do.
#
# SERVER ALARMS (PH-06). Memory and root-disk use from the CloudWatch agent that host.sh configures on
# both servers, alarmed above 85 % for 5 minutes into silvicom-alarms (us-west-2, beside the EC2
# status-check alarms). A server whose agent has not reported yet gets its alarm anyway; it reads
# INSUFFICIENT_DATA until the next deploy runs host.sh there.
#
# COST. Two HTTPS checks with string matching on an AWS endpoint ≈ $2.50/month each; six alarms $0.60.
set -euo pipefail
MODE="${1:?mode: apply | status}"
case "$MODE" in apply|status) ;; *) echo "unknown mode: $MODE" >&2; exit 2 ;; esac
ACCOUNT=891568748437
who=$(aws sts get-caller-identity --query Account --output text)
[ "$who" = "$ACCOUNT" ] || { echo "AWS: signed in to account $who, not $ACCOUNT — stop" >&2; exit 2; }

# name | host | path | must contain
CHECKS=(
  "silvicom-production-api|api.360.silvicominc.com|/healthz|\"status\":\"ok\""
  "silvicom-production-web|360.silvicominc.com|/|<!doctype html>"
)
TOPIC_NAME=silvicom-uptime
SOURCE_TOPIC=arn:aws:sns:us-west-2:$ACCOUNT:silvicom-alarms

check_id() { # <name> → the health check id tagged with that Name, or empty
  for id in $(aws route53 list-health-checks --query 'HealthChecks[].Id' --output text); do
    name=$(aws route53 list-tags-for-resource --resource-type healthcheck --resource-id "$id" \
      --query "ResourceTagSet.Tags[?Key=='Name'].Value | [0]" --output text)
    [ "$name" = "$1" ] && { echo "$id"; return; }
  done
}

if [ "$MODE" = status ]; then
  for c in "${CHECKS[@]}"; do
    IFS='|' read -r name host path _ <<<"$c"
    id=$(check_id "$name")
    [ -n "$id" ] || { echo "• $name: not created"; continue; }
    ok=$(aws route53 get-health-check-status --health-check-id "$id" \
      --query 'length(HealthCheckObservations[?starts_with(StatusReport.Status, `Success`)])' --output text)
    all=$(aws route53 get-health-check-status --health-check-id "$id" --query 'length(HealthCheckObservations)' --output text)
    alarm=$(aws cloudwatch describe-alarms --region us-east-1 --alarm-names "$name-down" --query 'MetricAlarms[0].StateValue' --output text)
    echo "• $name (https://$host$path): $ok of $all checkers see it up; alarm $alarm"
  done
  aws cloudwatch describe-alarms --region us-west-2 --alarm-name-prefix silvicom- \
    --query "MetricAlarms[?Namespace=='CWAgent'].[AlarmName,StateValue]" --output text | sed 's/^/• /'
  exit 0
fi

topic=$(aws sns create-topic --region us-east-1 --name "$TOPIC_NAME" --query TopicArn --output text)
have=$(aws sns list-subscriptions-by-topic --region us-east-1 --topic-arn "$topic" --query "Subscriptions[?Protocol=='email'].Endpoint" --output text)
for email in $(aws sns list-subscriptions-by-topic --region us-west-2 --topic-arn "$SOURCE_TOPIC" --query "Subscriptions[?Protocol=='email'].Endpoint" --output text); do
  if grep -qwF "$email" <<<"$have"; then echo "• subscriber already on $TOPIC_NAME"; else
    aws sns subscribe --region us-east-1 --topic-arn "$topic" --protocol email --notification-endpoint "$email" >/dev/null
    echo "• subscribed one address from silvicom-alarms — it must click the AWS confirmation email"
  fi
done

for c in "${CHECKS[@]}"; do
  IFS='|' read -r name host path match <<<"$c"
  id=$(check_id "$name")
  if [ -z "$id" ]; then
    cfg=$(jq -nc --arg h "$host" --arg p "$path" --arg m "$match" \
      '{Type:"HTTPS_STR_MATCH", FullyQualifiedDomainName:$h, Port:443, ResourcePath:$p, SearchString:$m,
        RequestInterval:30, FailureThreshold:3, EnableSNI:true, MeasureLatency:false}')
    id=$(aws route53 create-health-check --caller-reference "$name-$(date +%s)" --health-check-config "$cfg" --query HealthCheck.Id --output text)
    aws route53 change-tags-for-resource --resource-type healthcheck --resource-id "$id" --add-tags Key=Name,Value="$name" Key=Project,Value=silvicom360
    echo "• created health check $name"
  else
    aws route53 update-health-check --health-check-id "$id" --resource-path "$path" --search-string "$match" \
      --failure-threshold 3 --enable-sni >/dev/null
    echo "• health check $name exists — settings re-asserted"
  fi
  # HealthCheckStatus is 1 while a majority of checkers see it up. One minute below 1 = down.
  aws cloudwatch put-metric-alarm --region us-east-1 --alarm-name "$name-down" \
    --alarm-description "PH-03: https://$host$path is not answering from outside (Route 53 checkers in several regions). infra/uptime-checks.sh" \
    --namespace AWS/Route53 --metric-name HealthCheckStatus --dimensions Name=HealthCheckId,Value="$id" \
    --statistic Minimum --period 60 --evaluation-periods 1 --threshold 1 --comparison-operator LessThanThreshold \
    --treat-missing-data breaching --alarm-actions "$topic" --ok-actions "$topic"
  echo "• alarm $name-down → $TOPIC_NAME"
done

# ── PH-06: memory and root disk on each server ─────────────────────────────────────────────────────
for env in production staging; do
  id=$(aws ec2 describe-instances --region us-west-2 \
    --filters "Name=tag:Environment,Values=$env" Name=tag:Project,Values=silvicom360 Name=instance-state-name,Values=running \
    --query 'Reservations[0].Instances[0].InstanceId' --output text)
  [ "$id" != None ] || { echo "• no running $env server — its alarms skipped"; continue; }
  aws cloudwatch put-metric-alarm --region us-west-2 --alarm-name "silvicom-$env-$id-memory" \
    --alarm-description "PH-06: memory above 85% for 5 minutes on the $env server. infra/monitoring.sh" \
    --namespace CWAgent --metric-name mem_used_percent --dimensions Name=InstanceId,Value="$id" \
    --statistic Average --period 60 --evaluation-periods 5 --threshold 85 --comparison-operator GreaterThanThreshold \
    --treat-missing-data missing --alarm-actions "$SOURCE_TOPIC" --ok-actions "$SOURCE_TOPIC"
  # drop_device in cloudwatch-agent.json leaves InstanceId, path and fstype; the root is xfs on Amazon Linux 2023.
  aws cloudwatch put-metric-alarm --region us-west-2 --alarm-name "silvicom-$env-$id-disk" \
    --alarm-description "PH-06: root disk above 85% on the $env server (images pile up — ssm-deploy.sh prunes them). infra/monitoring.sh" \
    --namespace CWAgent --metric-name disk_used_percent \
    --dimensions Name=InstanceId,Value="$id" Name=path,Value=/ Name=fstype,Value=xfs \
    --statistic Maximum --period 300 --evaluation-periods 1 --threshold 85 --comparison-operator GreaterThanThreshold \
    --treat-missing-data missing --alarm-actions "$SOURCE_TOPIC" --ok-actions "$SOURCE_TOPIC"
  echo "• memory and disk alarms for the $env server ($id) → silvicom-alarms"
done
