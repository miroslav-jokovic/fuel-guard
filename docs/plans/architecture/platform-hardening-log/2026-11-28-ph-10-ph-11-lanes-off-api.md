# PH-10 + PH-11 — every scheduler lane off the API; the scheduler switch defaults to off (2026-11-28)

Progress entry for `PLATFORM-HARDENING-PROGRAM-PLAN.md` (D-PH6).

## Before (measured 2026-11-28, production, 24 h of `[metrics]`)

`api` ×2 held `egress` (EFS feeds, card sync, cert watcher, EFS re-fetch drain) and `mail` (broker-mail
texts) and served every person. Event loop worst stall per minute: median 33 ms, **p99 814 ms, max 1,136 ms**.

## Change

- `infra/server/compose.yml`: `api` gets `RUN_SCHEDULERS_IN_PROCESS: "false"` and no lane. New
  `worker-egress` (same image, settings and `worker.ts`) holds `EGRESS_LANES` from `<env>.env`: production
  `egress,mail`, staging `mail`. `deploy.sh` runs one copy when the list is set and none when it isn't
  (`EGRESS_WORKER_REPLICAS` in `release.env`). A copy started without a list fails its boot (`none` is not a lane).
- Why it is safe on AWS: one server = one Elastic IP for every container, so WEX's card-management
  allowlist and Med-Stop's IP-bound key match whichever container calls. Med-Stop has been called from the
  `general` worker since AWS11. The EFS login breaker and session cache are per process
  (`efsSoapSession.ts`); before, two api processes already held their own (card actions in both), and now the
  feeds live in exactly one.
- PH-11: `RUN_SCHEDULERS_IN_PROCESS` defaults to **false**, and only the literal `true` turns it on.
  `envScheduling.test.ts` pins this; `envSplit.golden.json`'s four default fixtures are updated in the same PR, as its header requires.
- Docs: `WORKER-DEPLOYMENT.md` gains a current-topology section that outranks its Railway-era text;
  root `CLAUDE.md`; `apps/api/.env.example` (now `false`, with the warning about a production `.env`).

## Rollout and rollback

Staging at merge: `worker-egress` takes `mail` from the api, and `/api/version.schedulers` shows `mail` held
by `worker-egress:*`. Production at the next release. Leases hand over within a TTL (≤ 75 s) as containers
are replaced. Rollback = deploy the previous tag: its `compose.yml` has no `worker-egress` (`--remove-orphans`
removes it), and its api takes the lanes back.

## Verify after the release

1. `/api/version` → `schedulers`: `egress` and `mail` held by a `worker-egress:…` holder, `general` by `worker:…`.
2. Three days: Silvicom's `efs_card_sync` done jobs/day ≈ 1,820 (the baseline in database-audit-2026-11-15).
3. `[metrics]` `eventLoopMaxMs` p99 on the api, compared with 814 ms (record the number here).
