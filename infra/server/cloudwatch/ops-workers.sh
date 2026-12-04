#!/bin/bash
# The AI workers' CloudWatch metrics and alarms (OPERATIONS-ORCHESTRATOR-PLAN ORC-O1, D-ORC77). Beside ops-runner.sh,
# which covers the runner's tick (D-ORC42); this covers the model turns inside it.
# OWNER-RUN with `!`, like ops-runner.sh: creating alarms is refused to Claude ("Protected-Scope IaC Apply",
# 2026-11-28). Every alarm is in us-west-2 and notifies silvicom-alarms, the platform on-call topic.
#
#   AWS_PROFILE=silvicom bash infra/server/cloudwatch/ops-workers.sh apply  production   idempotent, safe to re-run
#   AWS_PROFILE=silvicom bash infra/server/cloudwatch/ops-workers.sh status production   read-only: each alarm's state
#
# WHERE THE FIGURES COME FROM. Each AI turn writes ONE JSON line (apps/api/src/modules/ops/turn/turnMetric.ts,
# `OpsTurnMetricLine`): {"opsMetric":"turn","turns":1,…,"latencyMs":…,"fallback":0|1,"modelFallback":0|1,
# "budgetUsedPct":…,"costMicroUsd":…}. A turn that never reached the model (no key, budget spent) writes one too.
#
# ALARMS (D-ORC77, the runbook is docs/runbooks/ops-workers.md):
#   ops-worker-fallback-rate  over 20% of the last hour's turns ended with the code rule deciding (D-ORC54), at
#                             least 5 turns in the hour (fewer is not a rate)
#   ops-worker-budget-80      an org's AI spend today passed 80% of its daily ceiling (D-ORC67)
#   ops-worker-latency-p95    the hour's p95 turn latency (model time) is over 60 s
# Missing data is NOT breaching for all three: no worker on = no turn lines, and that is not a failure (the tick's
# dead-man alarm in ops-runner.sh already says when the runner itself stops).
#
# COST. Three alarms ≈ $0.30/month (the metric-math alarm counts its two metrics); six custom metrics ≈ $1.80/month.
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
NS=Silvicom/OpsWorkers/$ENV_NAME
PREFIX=silvicom-$ENV_NAME-ops-worker

if [ "$MODE" = status ]; then
  aws cloudwatch describe-alarms --region "$REGION" --alarm-name-prefix "$PREFIX-" \
    --query "MetricAlarms[].[AlarmName,StateValue]" --output text | sed 's/^/• /'
  exit 0
fi

for field in turns fallback modelFallback budgetUsedPct latencyMs costMicroUsd; do
  aws logs put-metric-filter --region "$REGION" --log-group-name "$LOGS" --filter-name "ops-turn-$field" \
    --filter-pattern '{ $.opsMetric = "turn" }' \
    --metric-transformations metricName="$field",metricNamespace="$NS",metricValue='$.'"$field",unit=None
done
echo "• metric filters ops-turn-* on $LOGS → $NS"

# Fallback rate: sum(fallback) / sum(turns) over the hour, only once the hour holds 5 turns.
aws cloudwatch put-metric-alarm --region "$REGION" --alarm-name "$PREFIX-fallback-rate" \
  --alarm-description "D-ORC77 ($ENV_NAME): over 20% of the last hour's AI turns fell back to the code rule. docs/runbooks/ops-workers.md" \
  --evaluation-periods 1 --threshold 0.2 --comparison-operator GreaterThanThreshold --treat-missing-data notBreaching \
  --alarm-actions "$TOPIC" --ok-actions "$TOPIC" \
  --metrics '[
    {"Id":"f","MetricStat":{"Metric":{"Namespace":"'"$NS"'","MetricName":"fallback"},"Period":3600,"Stat":"Sum"},"ReturnData":false},
    {"Id":"t","MetricStat":{"Metric":{"Namespace":"'"$NS"'","MetricName":"turns"},"Period":3600,"Stat":"Sum"},"ReturnData":false},
    {"Id":"rate","Expression":"IF(t >= 5, f / t, 0)","Label":"fallback rate","ReturnData":true}
  ]'
echo "• alarm $PREFIX-fallback-rate → silvicom-alarms"

aws cloudwatch put-metric-alarm --region "$REGION" --alarm-name "$PREFIX-budget-80" \
  --alarm-description "D-ORC77 ($ENV_NAME): an org's AI spend today passed 80% of its daily ceiling (D-ORC67). docs/runbooks/ops-workers.md" \
  --namespace "$NS" --metric-name budgetUsedPct --statistic Maximum --period 300 --evaluation-periods 1 \
  --threshold 80 --comparison-operator GreaterThanOrEqualToThreshold --treat-missing-data notBreaching \
  --alarm-actions "$TOPIC" --ok-actions "$TOPIC"
echo "• alarm $PREFIX-budget-80 → silvicom-alarms"

aws cloudwatch put-metric-alarm --region "$REGION" --alarm-name "$PREFIX-latency-p95" \
  --alarm-description "D-ORC77 ($ENV_NAME): the hour's p95 AI turn latency is over 60 s. docs/runbooks/ops-workers.md" \
  --namespace "$NS" --metric-name latencyMs --extended-statistic p95 --period 3600 --evaluation-periods 1 \
  --threshold 60000 --comparison-operator GreaterThanThreshold --treat-missing-data notBreaching \
  --alarm-actions "$TOPIC" --ok-actions "$TOPIC"
echo "• alarm $PREFIX-latency-p95 → silvicom-alarms"
