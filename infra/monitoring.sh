#!/bin/bash
# Production monitoring alarms that live in AWS, not in the repo's code (PLATFORM-HARDENING-PROGRAM-PLAN
# PH-03 uptime, owner ruling Q-PH9; PH-06 server memory and disk). Every alarm is in us-west-2 and
# notifies silvicom-alarms, the topic the EC2 status-check alarms already use.
# OWNER-RUN with `!`: creating alarms is refused to Claude ("Protected-Scope IaC Apply", 2026-11-28).
#
#   AWS_PROFILE=silvicom bash infra/monitoring.sh apply     create or update — idempotent, safe to re-run
#   AWS_PROFILE=silvicom bash infra/monitoring.sh status    read-only: each alarm's state now
#
# UPTIME (PH-03). Each server checks the OTHER environment from outside it every minute
# (infra/server/uptime-probe.sh) and writes `Silvicom/Uptime Up` per host. An alarm fires after two
# minutes below 1, or two minutes with NO data (the checking server stopped — also worth hearing).
# The first design used Route 53 health checks; they publish only to us-east-1, where the organisation's
# service control policy denies SNS (2026-11-29: CreateTopic "explicit deny", p-5g9gv5mm). Nothing here
# touches us-east-1.
#
# SERVER ALARMS (PH-06). Memory and root-disk use from the CloudWatch agent host.sh configures on both
# servers, above 85 % for 5 minutes. A server whose agent has not reported yet reads INSUFFICIENT_DATA
# until the next deploy runs host.sh there.
#
# COST. Seven alarms ≈ $0.70/month; the probe's metrics ≈ $0.90/month.
set -euo pipefail
MODE="${1:?mode: apply | status}"
case "$MODE" in apply|status) ;; *) echo "unknown mode: $MODE" >&2; exit 2 ;; esac
ACCOUNT=891568748437
REGION=us-west-2
who=$(aws sts get-caller-identity --query Account --output text)
[ "$who" = "$ACCOUNT" ] || { echo "AWS: signed in to account $who, not $ACCOUNT — stop" >&2; exit 2; }
SOURCE_TOPIC=arn:aws:sns:$REGION:$ACCOUNT:silvicom-alarms

if [ "$MODE" = status ]; then
  aws cloudwatch describe-alarms --region "$REGION" --alarm-name-prefix silvicom- \
    --query "MetricAlarms[?Namespace=='CWAgent' || Namespace=='Silvicom/Uptime'].[AlarmName,StateValue]" --output text | sed 's/^/• /'
  exit 0
fi

# ── PH-03: who answers from outside ───────────────────────────────────────────────────────────────
# host | what it is (the probe on the OTHER server writes these; staging.env / production.env UPTIME_TARGETS)
for target in "api.360.silvicominc.com|production API" "360.silvicominc.com|production web app" \
              "staging-api.360.silvicominc.com|staging API"; do
  host=${target%%|*}; what=${target#*|}
  aws cloudwatch put-metric-alarm --region "$REGION" --alarm-name "silvicom-uptime-$host" \
    --alarm-description "PH-03: the $what (https://$host) did not answer for 2 minutes, checked from the other server — or that checking server stopped reporting. infra/server/uptime-probe.sh" \
    --namespace Silvicom/Uptime --metric-name Up --dimensions Name=Target,Value="$host" \
    --statistic Minimum --period 60 --evaluation-periods 2 --threshold 1 --comparison-operator LessThanThreshold \
    --treat-missing-data breaching --alarm-actions "$SOURCE_TOPIC" --ok-actions "$SOURCE_TOPIC"
  echo "• alarm silvicom-uptime-$host → silvicom-alarms"
done

# ── PH-06: memory and root disk on each server ─────────────────────────────────────────────────────
for env in production staging; do
  id=$(aws ec2 describe-instances --region us-west-2 \
    --filters "Name=tag:Environment,Values=$env" Name=tag:Project,Values=silvicom360 Name=instance-state-name,Values=running \
    --query 'Reservations[0].Instances[0].InstanceId' --output text)
  [ "$id" != None ] || { echo "• no running $env server — its alarms skipped"; continue; }
  aws cloudwatch put-metric-alarm --region "$REGION" --alarm-name "silvicom-$env-$id-memory" \
    --alarm-description "PH-06: memory above 85% for 5 minutes on the $env server. infra/monitoring.sh" \
    --namespace CWAgent --metric-name mem_used_percent --dimensions Name=InstanceId,Value="$id" \
    --statistic Average --period 60 --evaluation-periods 5 --threshold 85 --comparison-operator GreaterThanThreshold \
    --treat-missing-data missing --alarm-actions "$SOURCE_TOPIC" --ok-actions "$SOURCE_TOPIC"
  # drop_device in cloudwatch-agent.json leaves InstanceId, path and fstype; the root is xfs on Amazon Linux 2023.
  aws cloudwatch put-metric-alarm --region "$REGION" --alarm-name "silvicom-$env-$id-disk" \
    --alarm-description "PH-06: root disk above 85% on the $env server (images pile up — ssm-deploy.sh prunes them). infra/monitoring.sh" \
    --namespace CWAgent --metric-name disk_used_percent \
    --dimensions Name=InstanceId,Value="$id" Name=path,Value=/ Name=fstype,Value=xfs \
    --statistic Maximum --period 300 --evaluation-periods 1 --threshold 85 --comparison-operator GreaterThanThreshold \
    --treat-missing-data missing --alarm-actions "$SOURCE_TOPIC" --ok-actions "$SOURCE_TOPIC"
  echo "• memory and disk alarms for the $env server ($id) → silvicom-alarms"
done
