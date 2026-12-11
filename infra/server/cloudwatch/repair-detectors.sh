#!/bin/bash
# The road worker's detector-failure alarm (REPAIR-WORKER-PLAN D-RW66). Beside ops-workers.sh, which covers the model
# turns; this covers the breakdown detectors that ride the warning desk's pass (warningDesk.ts `runRepairDetectors`).
# OWNER-RUN with `!`, like ops-workers.sh: creating alarms is refused to Claude ("Protected-Scope IaC Apply",
# 2026-11-28). The alarm is in us-west-2 and notifies silvicom-alarms, the platform on-call topic.
#
#   AWS_PROFILE=silvicom bash infra/server/cloudwatch/repair-detectors.sh apply  production   idempotent, safe to re-run
#   AWS_PROFILE=silvicom bash infra/server/cloudwatch/repair-detectors.sh status production   read-only: the alarm's state
#
# WHERE THE FIGURE COMES FROM. A pass in which a detector threw writes ONE JSON line:
#   {"opsMetric":"repairDetector","orgId":…,"failed":1|2,"signal":0|1,"tire":0|1}
# A clean pass writes nothing, so missing data is NOT breaching.
#
# ALARM (D-RW66, runbook docs/runbooks/ops-workers.md §Repair detectors):
#   repair-detectors-failing   3 or more detector failures in the last hour. The desk runs every five minutes per
#                              org, so 3 is a quarter hour of one detector failing — one blip (a Samsara 503 that the
#                              next pass reads cleanly) does not page; a detector that stays broken does.
# Why it matters before any worker is on: a failing detector opens no breakdown case, and a case nobody opened is a
# breakdown nobody hears about from 360.
#
# COST. One alarm ≈ $0.10/month; one custom metric ≈ $0.30/month.
set -euo pipefail

MODE="${1:?mode: apply | status}"
ENV_NAME="${2:?environment: production | staging}"
case "$MODE" in apply|status) ;; *) echo "unknown mode: $MODE" >&2; exit 2 ;; esac
case "$ENV_NAME" in production|staging) ;; *) echo "unknown environment: $ENV_NAME" >&2; exit 2 ;; esac

ACCOUNT=891568748437
REGION=us-west-2
who=$(aws sts get-caller-identity --query Account --output text)
[ "$who" = "$ACCOUNT" ] || { echo "AWS: signed in to account $who, not $ACCOUNT — stop" >&2; exit 2; }
TOPIC=arn:aws:sns:$REGION:$ACCOUNT:silvicom-alarms
LOGS=/silvicom/$ENV_NAME
NS=Silvicom/RepairWorkers/$ENV_NAME
ALARM=silvicom-$ENV_NAME-repair-detectors-failing

if [ "$MODE" = status ]; then
  aws cloudwatch describe-alarms --region "$REGION" --alarm-names "$ALARM" \
    --query "MetricAlarms[].[AlarmName,StateValue]" --output text | sed 's/^/• /'
  exit 0
fi

aws logs put-metric-filter --region "$REGION" --log-group-name "$LOGS" --filter-name "repair-detector-failed" \
  --filter-pattern '{ $.opsMetric = "repairDetector" }' \
  --metric-transformations metricName=detectorFailures,metricNamespace="$NS",metricValue='$.failed',unit=Count
echo "• metric filter repair-detector-failed on $LOGS → $NS/detectorFailures"

aws cloudwatch put-metric-alarm --region "$REGION" --alarm-name "$ALARM" \
  --alarm-description "D-RW66 ($ENV_NAME): the breakdown detectors failed 3+ times in the last hour, so breakdown cases may not be opening. docs/runbooks/ops-workers.md §Repair detectors" \
  --namespace "$NS" --metric-name detectorFailures --statistic Sum --period 3600 --evaluation-periods 1 \
  --threshold 3 --comparison-operator GreaterThanOrEqualToThreshold --treat-missing-data notBreaching \
  --alarm-actions "$TOPIC" --ok-actions "$TOPIC"
echo "• alarm $ALARM → silvicom-alarms"
