#!/bin/bash
# The orchestrator runner's CloudWatch metrics and alarms (OPERATIONS-ORCHESTRATOR-PLAN D-ORC42, ORC-K6b).
# OWNER-RUN with `!`, like infra/monitoring.sh: creating alarms is refused to Claude ("Protected-Scope IaC Apply",
# 2026-11-28). Every alarm is in us-west-2 and notifies silvicom-alarms, the platform on-call topic.
#
#   AWS_PROFILE=silvicom bash infra/server/cloudwatch/ops-runner.sh apply  production   idempotent, safe to re-run
#   AWS_PROFILE=silvicom bash infra/server/cloudwatch/ops-runner.sh status production   read-only: each alarm's state
#
# WHERE THE FIGURES COME FROM. The runner writes ONE JSON line per tick to stdout (apps/api/src/modules/ops/
# scheduler.ts, `OpsTickMetricLine`), idle ticks included: {"opsMetric":"tick","durationMs":…,"claimed":…,
# "dueLagSec":…,"leasesExpired":…,"executorCalls":…,"executorErrors":…,"deferred":…,"breakersOpen":…,
# "breakerOpenMaxMin":…,"harmCases":…,"runErrors":…,"released":…}. Compose's awslogs driver ships it to /silvicom/<env>
# (infra/server/compose.yml) as one event, so a metric filter reads each field with `$.<field>` — no agent, no
# SDK call in the API, no second heartbeat. Only the `scheduler` worker holds the `general` lane, so only it
# writes the line (docs/WORKER-DEPLOYMENT.md).
#
# ALARMS (D-ORC42):
#   ops-due-lag        the oldest due run waited over 5 minutes, on 2 ticks' minutes in a row (SLO: p95 < 90 s —
#                      read it from the metric's p95; the alarm is the plan's 5-minute line)
#   ops-dead-man       no tick line for 3 minutes. Missing data is BREACHING: silence is the failure
#   ops-breaker-open   a data source's breaker has been open over 30 minutes (D-ORC36), over a 15-minute window:
#                      `breakerOpenMaxMin` is a SAMPLE, not a level — a tick reports only the breakers its own
#                      claimed runs derived, so between a held run's rechecks (every OPS_BREAKER_RECHECK_MIN = 5,
#                      claimed up to the due-lag line later) ticks say 0. On a 5-minute window those 0s won
#                      whenever a recheck landed just past the window: production 2026-12-11 sent 22 ALARM/OK
#                      pairs, OK for one minute every ~11, on one breaker open all along. The window must exceed
#                      recheck + due-lag line + one tick (5 + 5 + 0.5 min); breakerAlarm.test.ts holds it there.
#   ops-harmful-send   any harmful send got its case (D-ORC33): machine or reviewer flag, once per harm
# The other figures (claimed, durationMs, leasesExpired, executorCalls/Errors, deferred) are published as
# metrics with no alarm: the SLOs "no run stuck past its lease" and "executor success ≥ 99%, deferrals excluded"
# are read from them (errors ÷ calls), and /operations shows the same figures (D-ORC26/27).
#
# COST. Four alarms ≈ $0.40/month; twelve custom metrics ≈ $3.60/month per environment.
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
NS=Silvicom/Ops/$ENV_NAME
PREFIX=silvicom-$ENV_NAME-ops

if [ "$MODE" = status ]; then
  aws cloudwatch describe-alarms --region "$REGION" --alarm-name-prefix "$PREFIX-" \
    --query "MetricAlarms[].[AlarmName,StateValue]" --output text | sed 's/^/• /'
  exit 0
fi

# One metric filter per figure (CloudWatch allows one transformation per filter). `ticks` counts lines: the dead-man.
for field in ticks durationMs claimed dueLagSec leasesExpired executorCalls executorErrors deferred breakersOpen breakerOpenMaxMin harmCases runErrors released; do
  value='$.'"$field"; [ "$field" = ticks ] && value=1
  aws logs put-metric-filter --region "$REGION" --log-group-name "$LOGS" --filter-name "ops-tick-$field" \
    --filter-pattern '{ $.opsMetric = "tick" }' \
    --metric-transformations metricName="$field",metricNamespace="$NS",metricValue="$value",unit=None
done
echo "• metric filters ops-tick-* on $LOGS → $NS"

alarm() { # name, description, metric, statistic, period, periods, threshold, operator, missing
  aws cloudwatch put-metric-alarm --region "$REGION" --alarm-name "$PREFIX-$1" \
    --alarm-description "D-ORC42 ($ENV_NAME): $2. infra/server/cloudwatch/ops-runner.sh" \
    --namespace "$NS" --metric-name "$3" --statistic "$4" --period "$5" --evaluation-periods "$6" \
    --threshold "$7" --comparison-operator "$8" --treat-missing-data "$9" --alarm-actions "$TOPIC" --ok-actions "$TOPIC"
  echo "• alarm $PREFIX-$1 → silvicom-alarms"
}
alarm due-lag "the oldest due run waited over 5 minutes" dueLagSec Maximum 60 2 300 GreaterThanThreshold notBreaching
alarm dead-man "no runner tick for 3 minutes — the scheduler worker stopped, or its general lane is held by nobody" ticks Sum 60 3 1 LessThanThreshold breaching
alarm breaker-open "a data source's breaker has been open over 30 minutes; runs reading it are held connector_stale" breakerOpenMaxMin Maximum 900 1 30 GreaterThanThreshold notBreaching
alarm harmful-send "a send was judged harmful (machine check or reviewer) and its urgent case opened" harmCases Maximum 60 1 1 GreaterThanOrEqualToThreshold notBreaching
