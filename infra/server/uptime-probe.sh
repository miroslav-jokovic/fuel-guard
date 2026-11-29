#!/bin/bash
# One uptime probe pass (PLATFORM-HARDENING-PROGRAM-PLAN PH-03), run every minute by
# silvicom-uptime-probe.timer on every server whose <env>.env names UPTIME_TARGETS.
#
# WHY THE OTHER SERVER CHECKS. Route 53 health checks were the plan, but they publish only to us-east-1,
# and the organisation's service control policy denies SNS there (measured 2026-11-29: CreateTopic and
# GetSMSSandboxAccountStatus, "explicit deny", p-5g9gv5mm), so an alarm in us-east-1 cannot tell anybody.
# So each server checks the OTHER environment from outside it: staging probes production and production
# probes staging, over the public internet through Caddy, exactly as a person's browser reaches them.
# The result is a CloudWatch metric in us-west-2, whose alarms already reach silvicom-alarms
# (infra/monitoring.sh). The instance roles already allow cloudwatch:PutMetricData
# (CloudWatchAgentServerPolicy), so no permission was added.
#
# WHAT IT CANNOT SEE. A whole-region AWS outage takes both servers and CloudWatch down together. The
# alarm treats MISSING data as down, so a probe server that dies also alarms. That is noisy when
# staging is down, and right: it is a server down.
#
# UPTIME_TARGETS: `url|must-contain` pairs separated by `;` (a match string may contain spaces). 1 = answered 2xx within 10 s with that text, else 0.
# The api check matches the SERVICE NAME, not `"status":"ok"`: /healthz says "degraded" whenever the schema
# is ahead of the code — every release, between its migration and its deploy (measured 2026-11-29 05:55Z,
# schema 0669 against code 0663) — and that is a serving site. "Is everything healthy" is /api/version's
# question, which platform-health already pages with the right words; this one asks only "does it answer".
set -uo pipefail
STACK=/opt/silvicom
ENV_NAME=$(sed -n 's/^ENV_NAME=//p' "$STACK/release.env")
targets=$(sed -n 's/^UPTIME_TARGETS=//p' "$STACK/$ENV_NAME.env")
[ -n "$targets" ] || exit 0
data=()
IFS=';' read -ra list <<<"$targets"
for t in "${list[@]}"; do
  url=${t%%|*}; want=${t#*|}
  body=$(curl -fsS --max-time 10 -A "silvicom-uptime-probe/$ENV_NAME" "$url" 2>/dev/null | head -c 20000)
  if [ -n "$body" ] && grep -qF -- "$want" <<<"$body"; then up=1; else up=0; echo "[uptime] DOWN $url"; fi
  host=${url#https://}; host=${host%%/*}
  data+=("MetricName=Up,Dimensions=[{Name=Target,Value=$host}],Value=$up,Unit=Count")
done
aws cloudwatch put-metric-data --region us-west-2 --namespace Silvicom/Uptime --metric-data "${data[@]}"
