# Runbook — the AI workers and their kill switches (ORC-O1, D-ORC77)

For whoever is paged by an `ops-worker-*` or `ops-*` alarm, or is told "stop the automatic checks now".
Plan: `docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md` (D-ORC11 switches, D-ORC50 Off·Shadow·On, D-ORC54
fallback, D-ORC66–D-ORC71 the turn, D-ORC77 these alarms). Alarm definitions: `infra/server/cloudwatch/ops-runner.sh`
(the tick) and `infra/server/cloudwatch/ops-workers.sh` (the turns), both owner-run.

## Stop everything — the three switches, fastest first

Each is read before EVERY action (D-ORC11), so it bites on the runner's next action, not the next deploy.

| Switch | Who | How | Scope |
|---|---|---|---|
| Global `ops.disabled` | platform admin | SQL editor: `update public.ops_global_switch set disabled = true, reason = '<why>', changed_by = '<your auth uid>', changed_at = now();` | every carrier, every check |
| Company cap | the carrier's admin | Settings › Automatic checks › "Company cap" → Off (one click, no password) | that carrier, every check |
| One check | the carrier's admin | Settings › Automatic checks › the check › **Off** (one click, no password) | that carrier, that check |

Undo the global switch: `update public.ops_global_switch set disabled = false, reason = null, changed_by = '<uid>', changed_at = now();`.
Turning a check back ON asks the admin for their password (D-ORC50) and is audited (`ops.mode.raise`).

What a switch does to work in flight: a run whose switch reads Off is **cancelled** (`kill_switch`), its pending
actions cancelled first; an action already claimed (`mark_sent`) is never resent (D-ORC15). A switch that cannot be
READ is not Off: the run holds and reads again in 2 minutes, nothing acting meanwhile (audit 2026-12-04).

**IDLE-TEXTS is separate.** Its scheduler does not read these switches (audit 2026-12-04). It has its own mode,
`idle_text_settings.mode` per org (no row = Watch), set in Settings › Notifications. To stop idle texts, set that
to Off as well. Until the D-ORC45 handover is live it must stay in Watch; check it:
`select org_id, mode from idle_text_settings where mode <> 'watch';` (expect no rows) and
`select count(*) from idle_texts where mode = 'sent';` (expect 0 while in Watch).

## The alarms

| Alarm | Means | First look | Usual fix |
|---|---|---|---|
| `ops-worker-fallback-rate` | > 20 % of the last hour's turns (≥ 5) ended with the code rule deciding | the turn lines' `result` in `/silvicom/production`: `{ $.opsMetric = "turn" && $.fallback = 1 }` | `failed:no_api_key` → `ANTHROPIC_API_KEY` missing on the scheduler host (SSM `/silvicom/production/api/ANTHROPIC_API_KEY`); `failed:api_error`/`deadline` → Anthropic status, then latency below; `failed:budget` → the budget alarm; `failed:decide_invalid`/`no_decide` → a prompt or card regression: put the check in Shadow and open an issue |
| `ops-worker-budget-80` | an org's AI spend today passed 80 % of its ceiling (`OPS_AI_DAILY_BUDGET_MICRO_USD`) | `budgetUsedPct` by `orgId` on the turn lines; `select sum((ai->>'costMicroUsd')::bigint) from ops_playbook_steps where kind='turn' and org_id=… and created_at >= <org's day start>` | at 100 % every turn falls back to the code rule by itself — no action needed to stop spend. Look for a run looping (same `runId` many times) |
| `ops-worker-latency-p95` | the hour's p95 model time per turn > 60 s | `latencyMs`, `rounds`, `modelFallback` on the turn lines | many rounds → a card's `maxToolCalls`; `modelFallback = 1` → Anthropic served the default substitute; a turn is cut at 120 s (`OPS_TURN_DEADLINE_MS`) and falls back, so this is cost and freshness, not a stuck runner |
| `ops-dead-man` (tick) | no runner tick line for 3 min | `docs/WORKER-DEPLOYMENT.md`: which process holds the `general` lane | restart the scheduler worker |
| `ops-due-lag` (tick) | the oldest due run waited > 5 min | tick line `claimed`, `released`, `durationMs` | `released > 0` on many ticks → ticks run out of their 150 s budget: fewer runs or shorter turns |
| `ops-breaker-open` (tick) | a data source stale > 30 min | the connector's case on the desk | fix the feed; runs hold `connector_stale` meanwhile |
| `ops-harmful-send` (tick) | a send was judged harmful | the urgent case it opened | the harm breaker has already put the check in Shadow; read the case |
| `repair-detectors-failing` (D-RW66, `repair-detectors.sh`) | the breakdown detectors failed 3+ times in the last hour, so breakdown cases may not be opening | `{ $.opsMetric = "repairDetector" }` in `/silvicom/production` (which org, `signal` or `tire`), then `[warning-desk] repairs … detector failed` beside it for the error | a Samsara or database read failing → fix the feed (the next clean pass opens the cases); a code error → put `repairs_cases` off and open an issue. No breakdown is lost meanwhile: the lamp or defect is still on the warning desk |

## The kill-switch drill (O1, once on production, logged)

Proves the global switch stops the runner on production, and that IDLE-TEXTS is in Watch. A production WRITE: run
only with the owner's go, in a quiet hour, and log it in `docs/plans/architecture/orchestrator-log/`.

1. Before: the read-only IDLE-TEXTS check above (no non-Watch row, 0 sent), and note the open runs:
   `select state, count(*) from ops_playbook_runs where state in ('scheduled','waiting','running') group by 1;`
2. Flip the global switch on (SQL above), reason `O1 drill <date>`.
3. Within 2 minutes: the tick line keeps coming (`ops-dead-man` stays OK), and the open runs move to `cancelled`
   with reason `kill_switch` as they come due; no `act` step with outcome `acted`/`would_act` is written after the
   flip: `select count(*) from ops_playbook_steps where kind='act' and created_at > '<flip time>' and outcome in ('acted','would_act');` = 0.
4. Flip it back (SQL above). Detectors open fresh runs on their next minute; the tick shows `claimed > 0` again.
5. Log: the times, the counts from 1 and 3, and the IDLE-TEXTS check. Cost of the drill: the open Watch runs are
   cancelled and restarted under new keys — no driver is affected while every check is in Watch/Shadow.
