# PH-03 + PH-06 — outside uptime alarm, server memory and disk (2026-11-28)

Progress entry for `PLATFORM-HARDENING-PROGRAM-PLAN.md`. Owner ruling Q-PH9: Route 53 health checks now.

## Built

- `infra/server/cloudwatch-agent.json` + step 4 of `infra/server/host.sh`: the CloudWatch agent publishes
  `mem_used_percent` and `disk_used_percent` (root) once a minute from both servers. The package was already
  installed and the roles already allowed it, but it had never been configured (staging, measured 2026-11-28).
  Every deploy re-asserts it: staging at this merge, production at the next release.
- `infra/monitoring.sh apply` (OWNER-RUN; the classifier refuses Claude "Protected-Scope IaC Apply"):
  - Route 53 HTTPS string-match checks every 30 s from several regions on `api.360…/healthz`
    (`"status":"ok"`) and `360…/` (`<!doctype html>`), and a CloudWatch alarm each in us-east-1 (where Route 53
    metrics live) → new SNS topic `silvicom-uptime`. Its email subscribers are copied from
    `silvicom-alarms`, so the public script names no address. Each subscriber clicks one confirmation email.
  - Memory > 85 % for 5 min and root disk > 85 % alarms per server → `silvicom-alarms` (us-west-2).
- Detection time for "site down": ~2½ minutes, against 40–80 minutes through platform-health's GitHub cron.

## Not possible as planned

- **SMS through SNS is denied by the organisation's service control policy** (`GetSMSSandboxAccountStatus`:
  "explicit deny in a service control policy p-5g9gv5mm"). The alarm emails. A text through Telnyx, as
  platform-health sends, is PH-03b: a small Lambda subscribed to `silvicom-uptime`, which reads the Telnyx key
  from Parameter Store. It needs a Lambda role, which is the owner's to create.

## Owner, once

```
! aws login --profile silvicom
! AWS_PROFILE=silvicom bash infra/monitoring.sh apply
! AWS_PROFILE=silvicom bash infra/monitoring.sh status
```

Then click "Confirm subscription" in the AWS email. Drill (PH-03 "done when"): stop the staging web container
for 3 minutes, which needs a staging check. The script checks production only, so the first real proof is
the status output showing every checker up and both alarms `OK`.
