# Platform hardening programme — stable, fast, secure, cheap, ready for a second carrier (2026-11-28)

**Status: PLAN — nothing built.** Decision log per house convention: decisions `D-PH*`, owner questions
`Q-PH*`, work items `PH-*`. The progress log is at the END (append there, never into the tables).

Opened 2026-11-28 from the owner: *"analyze and lets plan this updates to be precise and 100% production
ready also plan upgrades and stabilization and optimization steps … our goal is to have this app as main
work point for all users in company and that no one has to open any other application … we dont want this
to be expensive to run … fast and reliable … secure and safe … use all solutions that are used by
enterprises for Database transfers and setups and optimizations so this dont become expensive in future."*

This plan does **not** replace the architecture plans already in flight. It sequences them and adds what
none of them owns. Where an item continues an existing plan, the row names it, and that plan's decisions
still hold:
`PLATFORM-RELIABILITY-PLAN` (D-RLY*), `AWS-MIGRATION-PLAN` (D-AWS*), `DATA-LIFECYCLE-PLAN` (D-LIFE*),
`TELEMETRY-SEPARATION-PLAN` (D-TEL*), `RAILWAY-REMOVAL-PLAN`, `SEPARATION-PROGRAM-PLAN` (D-SEP*),
`PRODUCTION-READINESS-AND-DATA-SEPARATION-PLAN`.

---

## 0. The goals, as numbers we can check

"Enterprise grade" is not a list of products. It is a set of promises that are written down, measured,
and kept. These are the promises this programme makes. Each is read from a source that already exists,
or from one that a `PH-*` item below creates.

| Goal | Target (proposal; owner confirms in Q-PH1) | Read from |
|---|---|---|
| Available | **99.9 %** a month for `api.360` + `360` (≈ 43 min down/month), measured from outside | PH-03 health check |
| Fast | Interactive screens **p95 < 800 ms**; screens polled every minute **p95 < 300 ms**; no route p95 > 2 s | `[metrics]` `slowest` (CloudWatch) |
| Never freezes | API event loop **p99 < 200 ms** per minute | `[metrics]` `eventLoopMaxMs` |
| Data loss on disaster (RPO) | ≤ 24 h for every row, **with a copy outside Supabase**; ≤ 5 min if Q-PH2 buys PITR | PH-02 |
| Time to recover (RTO) | Server lost: **< 30 min**, rehearsed; database restore: **< 2 h**, rehearsed | PH-04 / PH-02 drills |
| Secure | Zero open critical CVEs in the image that serves people; tenant isolation **guaranteed by the database**, not only by code review | ECR scan, PH-50 |
| Cheap | Run cost **≤ $250/month** at today's size; a 10× fleet must not need a 10× bill (§6) | invoices |

## 1. Corrections to my first review the same day

The first review (in chat, 2026-11-28) was measured on a local branch **3,135 commits behind `main`**. Three
of its claims were wrong for `main`. They are corrected here so nobody plans from them:

- *"Background work runs in the web server"* — mostly fixed already. `infra/server/compose.yml` runs a
  `worker` container with the `general` lane. The API containers still hold `egress` and `mail` (PH-10
  finishes the job).
- *"CLAUDE.md still says Railway"* — false on `main`; it describes AWS. `RAILWAY_*` reads remain in code
  (PH-05).
- *"audit_logs is mostly bloat"* — false. It holds **5,075,221** real rows. The 8,929 figure was a stale
  `n_live_tup` statistic.

## 2. Baseline, measured 2026-11-28 (production unless stated)

| Fact | Measured | How |
|---|---|---|
| Codebase (`main`) | **570k lines of source** (api 214k, web 199k, shared 104k, driver 26k) + **356k lines of tests**; 35 api modules; largest are `ads` 67k, `recruiting` 45k, `efs` 24k | `git ls-files \| wc -l` |
| Schema | **648 migrations, 385 tables, 730 SQL functions** (317 `security definer`); 6,979 commits, 6,513 since 2026-08-01 | migrations grep, `pg_proc` |
| Data access | API: **2,800** `.from(` + 209 `.rpc(` call sites, all with the service role (bypasses RLS). Web: 34 direct PostgREST reads, 18 `supabase.auth` uses | `git grep` |
| Tenants | **2 organizations** (Silvicom + EFS QA), 23 members, 272 vehicles | SQL |
| Database | Postgres **17.6**, **4,784 MB**, shared_buffers 512 MB (Small compute), 21 of 90 connections used, **PITR off**, 0 partitioned tables (pg_partman installed by 0360 but unused) | SQL, `supabase backups list` |
| Largest tables | `audit_logs` 1,237 MB (5.07M rows; 663 MB of it index), `scoring_attempts` 1,079 MB (**64k rows ≈ 17 KB/row**, no retention rule), `hos_duty_segments` 784 MB (1.75M rows, 521 MB index on 264 MB heap), `jobs` 324 MB, `idle_events` 178 MB, `weather_cache` 164 MB | `pg_total_relation_size` |
| Where DB time goes (since 2026-10-05) | Reads of `driver_vehicle_assignments` **14,678 s** (146k + 64k calls, 62–73 ms mean); `hos_duty_segments` 6,817 s (122k calls, 56 ms); `idle_park_sessions` 2,755 s (107 ms) | `pg_stat_statements` |
| Chatty writes | `efs_cards` **4.30M single-row UPDATEs** in 54 days (one per card per sweep); `samsara_feed_cursors` 910k; `drivers` 894k; `weather_cache` 3.31M point reads; `integration_credentials` 1.01M reads | `pg_stat_statements` by calls |
| Unused indexes | 610 with `idx_scan = 0`, 82 MB (many are PK/unique — not all droppable) | `pg_stat_user_indexes` |
| API health (~24 h, 2,000 metric windows) | 15,535 requests, **0 × 5xx, 0 × 429**, median p95 **63 ms**; event loop median 33 ms, **p99 814 ms, max 1,136 ms** | CloudWatch `/silvicom/production` `[metrics]` |
| Slow tail | `livemap/loads/:id/route` **9.3 s**, `roster/drivers/retire` 4.5 s, `dispatch/loads` 3.4 s, `dispatch-board` 2.2 s (polled each minute), `lumper` 2.1 s, `roster/checkpoint` 2.0 s, `compliance/unit-files` 1.7 s, `dashboard` 1.6 s, `fleet-mpg` 1.5 s, `me/notifications` 0.9 s (142 calls) | same, `slowest` |
| Server | One `t4g.large` (prod) + one `t4g.medium` (staging), us-west-2. CPU avg **~10 %**, daily max 60–96 %; CPU credit balance **pinned at ~858** (never draws down); credit mode `unlimited`. **No memory or disk metric exists** | CloudWatch |
| Alarms | 8: EC2 status checks (system check auto-**recovers**) + mail-gateway. **No uptime, latency, DB or disk alarm** | `describe-alarms` |
| Account security | CloudTrail on (1 trail). **Root MFA off** (`AccountMFAEnabled=0`). GuardDuty off (declined earlier on cost) | IAM, GuardDuty |
| Image | `node:22-bookworm-slim` + Debian **ffmpeg** — used only by `modules/ads` motion ads, yet shipped in the one image that serves api, worker and web; ECR scan 2026-11-19: **2 critical + 78 high, all in Debian OS packages** (ffmpeg 58) | `infra/image/Dockerfile`, aws-server-hardening memory |
| Runtime | Production runs TypeScript through `tsx` at boot (`node --import tsx …`); no build step for api | compose.yml |
| Anonymous access | `anon` holds **1,504** table grants and can EXECUTE 39 definer functions, **but sees 0 rows** on 13 sensitive tables tested (`set local role anon`, read-only txn). Most policies are written `TO public` instead of `TO authenticated` | SQL |
| Web delivery | Assets brotli + `immutable`; entry chunks 53 KB + 28 KB + 128 KB brotli; 42 JS preloads on first load | `curl` |
| Logs | CloudWatch, 30-day retention, prod 139 MB stored | `describe-log-groups` |
| Spend | AWS November shows ~$0 net — **credits hide the gross**, so it was not measured. AWS-MIGRATION-PLAN estimated ~$145/mo; Supabase Pro + Small + staging Micro ≈ $50. The unreferenced Supabase project "Fleetup's Project" (Q-RLY4) **still exists** | Cost Explorer, `supabase projects list` |

**In one line:** the product is healthy for one carrier today: no errors, fast at the median, the server
is mostly idle. The risks are what happens **on a bad day** (one copy of the data, no outside alarm, root
without MFA, an unrehearsed rebuild) and **with a second carrier** (isolation enforced only by code). The
cost risk is three telemetry/audit tables growing without a lifecycle.

## 3. What is already right and must not be rebuilt

The modular monolith (D-ARC1) and TypeScript everywhere with the shared Zod contracts (D-ARC2). The
release train and expand/contract migration discipline. Append-only evidence tables. RLS on every table
(0 without). The Postgres job queue with `SKIP LOCKED`. Scheduler lanes with leases (D-RLY2). The hardened
compose stack (read-only, `cap_drop ALL`). Secrets in Parameter Store through the instance role.
Storage backup to our own S3 with Object Lock. Auto-recovery on the EC2 system check. Sentry. The test
corpus (356k lines). None of these is replaced below; several are finished.

## 4. Decisions

| ID | Decision | Why |
|---|---|---|
| **D-PH1** | **Enterprise means right-sized, not maximal.** We adopt the practice (backups outside the vendor, rehearsed restores, SLOs, least privilege, partitioning, an isolation guarantee, infrastructure as code) and buy the *product* only when a measured trigger in §5 Phase 7 fires. No Kubernetes, no microservices, no Kafka, no Multi-AZ RDS, no data warehouse at 2 orgs / 272 trucks. | Each of these costs $100–$1,000+/month and an operator. At ~1 request every 5 s they buy nothing we can measure. The triggers keep the door open. |
| **D-PH2** | **Postgres stays on Supabase; Supabase stays standard Postgres.** No new features on Supabase-only runtime pieces (Edge Functions, Realtime as a data path). New business reads go through the API, not browser PostgREST. | Keeps the exit to RDS a `pg_dump` + DNS change if price or reliability ever demand it (Phase 7). The lock-in today is Auth + Storage + the 34 browser reads — PH-52 shrinks the last one. |
| **D-PH3** | **One copy of the data is no copy.** Every database row and every stored file has a second copy in an AWS account we own, in a different region, write-once (Object Lock). Restores are **rehearsed on a calendar**, timed, and logged. | Supabase daily backups live in Supabase. The storage half already exists (storageBackup, 2026-10-21); the database half does not. |
| **D-PH4** | **Tenant isolation becomes a database guarantee before a second paying carrier is onboarded.** The API moves module by module from service-role PostgREST to a Postgres connection that runs every request in a transaction with `set local role api_tenant` + `app.org_id`, with RLS policies for that role (§5 Phase 5). System sweeps that span orgs use a separate, named, audited path. | Today 2,800 call sites must each remember `org_id`; `expectOrgScoped` catches most of them in tests. "Most" is not a guarantee a customer's security review accepts. With 2 orgs today this is not urgent. With a second carrier it is the first question asked. |
| **D-PH5** | **Kysely + postgres.js over the Supavisor transaction pooler** for that connection (`prepare: false`), types generated from the migrations. | Query builder, not an ORM: our SQL functions and set-based RPCs stay usable as they are. Real transactions remove the RPCs that exist only for atomicity, and the PostgREST 1,000-row cap and the serial round trips behind the slow screens go with them. Drizzle is equivalent; Kysely fits raw-SQL-heavy code better. |
| **D-PH6** | **The API containers serve people only.** All scheduler lanes (`egress`, `mail`, `general`) run in worker containers. | The lane split was built because Railway gave per-*service* IPs (`schedulerLanes.ts` header). On one EC2 host every container leaves through the same Elastic IP, so the WEX and Med-Stop allowlists still match. The API's event loop p99 is 814 ms; requests should not wait behind EFS sweeps. |
| **D-PH7** | **Production runs compiled JavaScript, and the image that holds customer data carries no media toolchain.** api/worker/web run an esbuild bundle on a slim base; ffmpeg moves to a separate `media` image that runs only ads render jobs. | Removes `tsx` at runtime (boot time, memory, the Node 24.10 loader incident class) and the 2 critical CVEs from the containers that hold card control and applicant PII. |
| **D-PH8** | **Every table that grows with time declares its lifecycle, and the big ones are partitioned.** Continues D-LIFE (declared → enforced → observed); pg_partman (already installed) partitions time-series tables by month; cold partitions are exported to S3 as Parquet before they are detached. | 3 tables are 64 % of the database. Keeping the DB small keeps it on Small compute ($15); a Medium is $60, a Large $110. |
| **D-PH9** | **Collectors write only what changed.** Each sync pass is one set-based statement per batch with a run-level "seen" clock, not one UPDATE per row. | `efs_cards` alone took 4.3M single-row UPDATEs in 54 days. The `synced_at` semantics that block a naive skip are recorded in database-audit-2026-11-15; the run clock answers them. |
| **D-PH10** | **Measure every index or setting in a rolled-back transaction on production first** (`begin; create index …; explain (analyze, buffers) …; rollback;`). Never put a role-level setting on a PostgREST role without a real PostgREST request on staging. | Two first-pass index ideas on 2026-11-15 measured worse, and a role setting caused a 25-minute outage (`postgrest-lowercases-role-settings`). |
| **D-PH11** | **The platform lane goes first.** Phases 0–2 take the first chat lane until done (≈ 2–3 weeks). Feature lanes continue, but no new module starts until Phase 2 is done (Q-PH8). | The largest module is `ads` (67k lines), which is not where office users spend the day. Each new module adds tables, schedulers and call sites that Phases 2 and 5 then have to migrate. |

## 5. The programme

Every row lists: what it is, the measurement that justifies it, **done when** (checkable), who acts, and
what it depends on. "Owner" means the step needs the owner's hands (account, money, production secrets,
or a classifier-refused production write). Everything else is Claude's.

### Phase 0 — Safety net (week 1; ~$5/month)

| # | Item | Done when | Who | Dep |
|---|---|---|---|---|
| PH-01 | **Root MFA + run `infra/aws-account-hardening.sh`'s remaining parts** (account S3 Block Public Access, EBS default encryption). | `AccountMFAEnabled = 1`; script's verify prints all green | Owner (15 min) | — |
| PH-02 | **Nightly logical backup of production to our S3** — systemd timer on the prod host runs a pinned `postgres:17` client container: `pg_dump -Fc` over the session pooler → `s3://silvicom360-storage-backup-…/db/YYYY-MM-DD.dump` (us-east-2, Object Lock GOVERNANCE 35 days, then Glacier IR). Instance role gets `PutObject` on `db/*` only. Result goes to `/api/version` → `dbBackup.state`, same states as `storageBackup`. | 3 consecutive nightly objects; `dbBackup.state = ok`; platform-health pages on `stale` | Claude builds; owner applies IAM change | — |
| PH-03 | **Outside uptime check** — Route 53 health checks (HTTPS + string match) on `api.360…/api/version/ready` and `360…/`, every 30 s, from 3+ regions → CloudWatch alarm → SNS `silvicom-alarms` (email + SMS). Supersedes Q-RLY1's vendor unless the owner wants phone calls (Q-PH9). | Alarm fires within 2 min of stopping the api container on **staging** (drill logged) | Claude (IaC); owner confirms SMS number | — |
| PH-04 | **Server rebuild drill** — `infra/` already builds the host; add a launch template + Elastic IP re-association script, then rebuild **staging** from nothing in a different AZ and time it. | Runbook in §runbooks; measured rebuild < 30 min | Claude | — |
| PH-05 | **Finish RAILWAY-REMOVAL-PLAN** — the 10 `RAILWAY_*` reads (3 live defects: release name null, console release-approval 409, web build id = timestamp), `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` in compose. | `git grep RAILWAY_` returns 0 outside history docs; `/api/version.release` non-null | Claude | — |
| PH-06 | **Memory + disk metrics** — CloudWatch agent on both hosts (mem_used_percent, disk_used_percent for `/` and `/var/lib/docker`), alarms at 85 %. | Metrics visible; alarm tested on staging | Claude | — |
| PH-07 | **Delete the unreferenced Supabase project** "Fleetup's Project" (Q-RLY4). | Project gone; next invoice ≈ $10 lower | Owner | — |

### Phase 1 — Stabilise the runtime (weeks 1–2; ~$0)

| # | Item | Done when | Who | Dep |
|---|---|---|---|---|
| PH-10 | **All lanes off the API (D-PH6).** New `worker-egress` service in compose (`SCHEDULER_LANES=egress,mail`, `EFS_SOAP_ENABLED=true`); `API_LANES` → empty; api runs `RUN_SCHEDULERS_IN_PROCESS=false`. The EFS login circuit breaker stays per process — the one egress process. Staging rehearsal first; production in a normal release. | `/api/version.schedulers` shows all three lanes held by worker processes; EFS card sync done-jobs/day unchanged (≈1,820) for 3 days; api `eventLoopMaxMs` p99 recorded before/after | Claude | PH-05 |
| PH-11 | **Flip the scheduler default** — `RUN_SCHEDULERS_IN_PROCESS` defaults to **false**; local `pnpm dev` sets it true explicitly. A forgotten variable then runs nothing (visible as `missing` on `/api/version`), instead of running twice. | env.ts default false; `env.test.ts` pins it; WORKER-DEPLOYMENT.md updated | Claude | PH-10 |
| PH-12 | **Compiled production build (D-PH7)** — esbuild bundles `apps/api/src/index.ts` and `worker.ts` (and admin-api) to `dist/*.mjs`, externals for native modules (sharp, heic-decode), data files copied; image runs `node dist/index.mjs`. Measure boot time and RSS before/after on staging. | Staging boots on JS; smoke green; boot time and RSS logged in §progress; `tsx` absent from the runtime image | Claude | — |
| PH-13 | **Split the media toolchain (D-PH7)** — `app` image without ffmpeg; `media` image = app + ffmpeg, run as one worker that claims only ads render job kinds. | ECR scan of `app`: 0 critical; ads motion render still green on staging | Claude | PH-12 |
| PH-14 | **Image scan as a gate** — CI fails on a *new* critical CVE in the `app` image against a checked-in baseline (same shape as `check-advisories.mjs`). | Gate in `ci.yml`, documented in `"//lint:*"` | Claude | PH-13 |
| PH-15 | **Latency + event-loop alarms** — CloudWatch metric filters on `[metrics]` (`latencyMs.p95`, `eventLoopMaxMs`, `errors5xx`) → alarms on the §0 targets. | Alarms exist; one deliberately triggered on staging | Claude | PH-03 |
| PH-16 | **Known flakes to zero** — capture-engine `docalignerDecode` (~5.1 s, 3 CI fails 11-27), e2e-apply tapTargets 390 px. | 50 consecutive green CI runs without a rerun | Claude | — |

### Phase 2 — Database lifecycle and cost (weeks 2–4; saves future compute)

All migrations here go through **one chat lane** (migration-number race). Each table change follows D-PH10.

| # | Item | Done when | Who | Dep |
|---|---|---|---|---|
| PH-20 | **`scoring_attempts` retention** — the attempts behind a verdict kept 90 days, the winning attempt forever; drop the 0-scan `idx_scoring_attempts_org_started` (164 MB, D-LIFE measurement). Then `VACUUM FULL`/`pg_repack` in a quiet window. | Table < 150 MB; retention rule in `RETENTION_RULES`; daily job logs rows removed | Claude; owner picks the window | — |
| PH-21 | **`audit_logs` sync noise** — the ~4.7M actor-less pre-0352 sync rows (database-audit-2026-11-15). It is an evidence table: removal is an explicit, audited service-role act with a summary row per run, never retention. Then partition by month (PH-23). | Owner ruling Q-PH3; row count and size recorded before/after | Owner rules; Claude builds | Q-PH3 |
| PH-22 | **`jobs` retention live** (90 days, D-LIFE) + `weather_cache` TTL (rows older than the forecast horizon) and fix its 3.31M point reads (one batched read per pass). | `jobs` < 100 MB; `weather_cache` reads/day ÷ 10 | Claude | — |
| PH-23 | **Partition the time series (D-PH8)** — `hos_duty_segments`, `audit_logs`, `jobs`, `idle_events` by month with pg_partman, created new-and-swapped (expand/contract; renames need the four-step dance from MIGRATION-DISCIPLINE). Continues TELEMETRY-SEPARATION-PLAN — its D-TEL order governs `hos_duty_segments`. | `pg_partman` shows monthly children; dropping an old month is `detach` not `DELETE`; matrices green | Claude | PH-20…22 |
| PH-24 | **Cold archive** — before a partition is detached, it is exported to `s3://…/archive/<table>/<yyyy-mm>.parquet` (DuckDB in the worker); the history API reads Parquet for ranges older than the hot window. | One month of `hos_duty_segments` archived and read back byte-equal | Claude | PH-23 |
| PH-25 | **Collectors write only what changed (D-PH9)** — `efs_cards` sweep → one set-based RPC per sweep with a run clock (`efs_card_sweeps.seen_at`), tombstoning by "not seen in this run"; same for `drivers` (894k updates) and `samsara_feed_cursors` (910k); `integration_credentials` (1.01M reads) cached per process for 60 s. | `pg_stat_statements` calls for those 4 statements ÷ 50 over 7 days; card-control tests unchanged | Claude | — |
| PH-26 | **Hot read fixes** — `driver_vehicle_assignments` (14,678 s), `hos_duty_segments` (6,817 s), `idle_park_sessions` (107 ms mean): measure each candidate index or a rewrite with D-PH10; ship only what measures better. | Each statement's mean ÷ 3 or a written "not improvable, why" | Claude | — |
| PH-27 | **Settings that cost nothing** — `pg_stat_statements.track = all`; `idle_in_transaction_session_timeout = 30s` on the future `api_app` role only (not a PostgREST role); an index review that drops only non-constraint 0-scan indexes after 30 days of fresh stats. | Applied on staging, measured, then production; list of dropped indexes in §progress | Claude; owner approves the list | — |
| PH-28 | **Lifecycle gate** — `lint:table-lifecycle`: every table in `scripts/table-modules.json` declares `lifecycle` (forever / retention N days / partitioned); a new table without it fails CI (D-LIFE "enforced"). | Gate in `ci.yml` | Claude | PH-20…23 |
| PH-29 | **Restore drill, monthly** — restore the newest PH-02 dump into a throwaway Postgres container **on the staging host** (data never leaves AWS), run row-count + checksum queries on 10 key tables, time it, delete. Automated as an SSM run; result logged. | First drill < 2 h, logged; repeats monthly | Claude | PH-02 |

### Phase 3 — Fast (weeks 3–5; ~$0)

Target: §0. Each route is fixed by measurement (count round trips, then parallelise, batch or move into
one SQL statement). These continue PLATFORM-RELIABILITY RLY9-style work.

| # | Route (24 h p95) | Likely cause to confirm first | Done when |
|---|---|---|---|
| PH-30 | `livemap/loads/:id/route` 9.3 s | HERE routing call on a cache miss | p95 < 1.5 s; `route_geometries` hit rate logged |
| PH-31 | `roster/{drivers,vehicles,trailers}/retire` 4.5 / 1.4 / 0.8 s, `roster/checkpoint` 2.0 s | per-row loop on the McLeod connector's writes | one set-based call; p95 < 500 ms |
| PH-32 | `dispatch/loads` 3.4 s, `dispatch-board` 2.2 s (polled) | serial reads remaining after RLY | board p95 < 300 ms; loads < 800 ms |
| PH-33 | `dashboard` 1.6 s, `compliance/unit-files` 1.7 s, `fleet-mpg` 1.5 s, `shop-summary` 1.35 s | many reads per render | each < 800 ms |
| PH-34 | `me/notifications` 0.9 s, `messages` 0.7 s (both polled) | polling + an unindexed read | < 300 ms, or replaced by push (web push already exists) |
| PH-35 | **Route budget gate** — a checked-in `route-budgets.json`; the nightly job reads 24 h of `[metrics]` and opens an issue for any route over budget. | budget file + nightly job in CI list |

### Phase 4 — Security hardening (weeks 2–6; ~$10–25/month)

| # | Item | Done when | Who | Dep |
|---|---|---|---|---|
| PH-40 | **Close the anonymous surface** — measure every pre-login anon call first (771 in 41 d, incl. `org_modules`), move them behind the API, then `revoke all on all tables in schema public from anon` + matching `alter default privileges`; `revoke execute on all functions … from public, anon`, re-grant only what PostgREST must call. | `anon` grants = only the intended list; anon E2E on staging green; policies changed in PH-41 | Claude | — |
| PH-41 | **Policies say who they are for** — every `TO public` policy rewritten `TO authenticated` (same predicate). Gate: `check-rls.mjs` refuses `TO public` in a new migration. | 0 `TO public` policies outside the intended list | Claude | PH-40 |
| PH-42 | **"Sign in with Microsoft" for office staff (Q-PH4)** — Supabase Auth Azure provider bound to the Silvicom Entra tenant; Entra's MFA and offboarding then apply; drivers keep emailed codes. | Office member signs in with Microsoft on staging; a disabled Entra user is refused | Claude; owner + IT (Simo) register the app | Q-PH4 |
| PH-43 | **GuardDuty** (re-ask, Q-PH5) — EC2 + S3 + runtime findings → SNS. ~$5–10/month at our volume. | Detector on; a sample finding reaches SNS | Owner | Q-PH5 |
| PH-44 | **CloudFront + AWS WAF in front of `360` and `api.360` (Q-PH11)** — managed common + known-bad-inputs rule groups, rate rule; Caddy accepts only CloudFront's origin header. Static assets served from the edge. ~$10–15/month. WEX/Med-Stop *outbound* is unaffected. | WAF logs show traffic; origin refuses direct hits | Claude; owner approves | Q-PH11 |
| PH-45 | **Secrets two-key reseal** (AWS0a) so `SECRETS_ENCRYPTION_KEY` can be rotated without downtime; rotation runbook. | Rotation rehearsed on staging | Claude; owner runs prod | — |
| PH-46 | **Quarterly access review** — script lists every member, role, last sign-in, device; owner signs off; result stored as an audit row. | First review recorded | Claude builds; owner reviews | — |

### Phase 5 — Tenant isolation by structure (starts after Phase 2; 8–12 weeks interleaved; gate for carrier #2)

| # | Item | Done when | Who | Dep |
|---|---|---|---|---|
| PH-50 | **The tenant connection (D-PH4, D-PH5)** — migration creates `api_app` (LOGIN, NOBYPASSRLS) and `api_tenant` (NOLOGIN); `lib/tenantDb.ts` exposes `withOrg(orgId, tx => …)`: one transaction, `set local role api_tenant`, `set_config('app.org_id', …, true)`. RLS policies `TO api_tenant USING (org_id = current_setting('app.org_id')::uuid)` generated per table from `table-modules.json`. Kysely types generated from a PGlite build of the migrations in CI (no live DB needed). | A matrix proves `api_tenant` sees 0 rows of another org on every org-scoped table | Claude | Phase 2 |
| PH-51 | **Migrate module by module** — smallest first (`inventory`) to prove the pattern, then by risk: `efs`, `fuel-spend`, `recruiting`, `roster`… Cross-org schedulers use `withSystem(reason, …)`, named and counted. Gate `lint:service-role-calls` ratchets the 2,800 `.from(` count **down only**. RPCs that exist only for atomicity collapse into transactions as their module moves. | Ratchet at 0 outside `withSystem`; `expectOrgScoped` becomes a second net, not the only one | Claude | PH-50 |
| PH-52 | **Browser business reads behind the API** — the 34 web PostgREST reads move to API routes; the web keeps Supabase only for auth and signed storage URLs. | `git grep "supabase.from("` in apps/web = 0 | Claude | PH-40 |

### Phase 6 — "Nobody opens another app" (product + integration platform; ongoing)

This is a product goal with an architecture part. Product part: we do not yet have a list of the apps each
role still opens and for which tasks (Q-PH7). Without it, "one app" cannot be measured and features get
chosen by who asks loudest.

| # | Item | Done when | Who |
|---|---|---|---|
| PH-60 | **Replacement matrix** — per role (dispatch, fuel, shop, safety/DQ, recruiting, finance, owner): each outside app (McLeod, Samsara, EFS portal, FleetPal, Tenstreet, Indeed, Outlook, Excel, FMCSA portals…), the tasks done there, minutes per day, and whether 360 covers it today (yes / partly / no). A seed from project memory, corrected by the owner and one person per role. | Matrix checked in; coverage % per role; gaps ranked by minutes/day | Claude seeds; owner + staff correct |
| PH-61 | **One collector contract** — the EFS `registry` shape generalised to every source: cursor/watermark, idempotency key, write-only-what-changed (D-PH9), run ledger (counts in/changed/rejected), freshness SLO on `/api/version`, nightly reconcile against the source, dead-letter on repeated failure. FleetPal expirations (no watermark today) and Pilot SFTP are the first two to conform. | Every collector reports freshness on `/api/version`; one shared test harness | Claude |
| PH-62 | **Write-backs through an outbox** — every write to an outside system (McLeod, FleetPal work orders, EFS card changes, Outlook) is a row in a transactional outbox with an idempotency key, sent by the worker, verified by reading back, visible on the record. | Outbox in use by ≥ 2 targets; a killed worker mid-send replays without duplicates (matrix) | Claude |
| PH-63 | **Ranked gap list → feature lanes** — the top gaps from PH-60 become the feature queue; new modules start only from this list (D-PH11). | Queue published in the release notes area | Owner rules |

### Phase 7 — Scale steps, triggered by numbers (not scheduled)

| Trigger (measured) | Step | Added cost |
|---|---|---|
| DB > 6 GB after Phase 2, or cache hit < 99 % with swap in use | Supabase Small → Medium | +$45/mo |
| Signed second carrier, or finance/evidence written in-app that no vendor can re-send | PITR 7 days (Q-PH2) | +$100/mo |
| Prod memory > 75 % sustained (PH-06) | `t4g.large` → `t4g.xlarge`, or move the media worker to its own small host | +$50/mo / +$15/mo |
| Availability promise in a customer contract > 99.9 %, or two unplanned host outages in a quarter | Second EC2 in another AZ + ALB (~$20) | +$75/mo |
| Reporting queries slow the live DB (p95 on board > budget while reports run) | Read replica for reports / Ask AI | +$60–110/mo |
| Supabase price or reliability worse than RDS for the same size | Move Postgres to RDS (standard `pg_dump`/logical replication cutover; D-PH2 keeps it possible) | ≈ equal |

## 6. What it costs

| | Monthly |
|---|---|
| Today (estimate — credits hide the AWS gross) | AWS ~$145 + Supabase ~$50 ≈ **$195** |
| Phase 0–4 additions | DB dump + Parquet in S3 ~$2 · Route 53 health checks ~$3 · CloudWatch agent metrics + alarms ~$4 · GuardDuty ~$5–10 · CloudFront + WAF ~$10–15 → **+$24–34** |
| Savings | Unreferenced Supabase project −$10 · Savings Plan (AWS13) −$20 · Phase 2 keeps the DB on Small (avoids +$45 in ~6–9 months at the current growth) |
| **After Phases 0–4** | **≈ $190–200/month**, inside the §0 ceiling, with every Phase 7 step still optional |

At 10× the fleet, the costs that grow are compute steps in Phase 7, each a known price. The tables that
would otherwise grow 10× are partitioned and archived to S3 at ~$0.02/GB-month.

## 7. Order, lanes, and what can run in parallel

Parallel chats share one working tree and one migration sequence, so lanes are split by files:

- **Lane A — infra/ops** (`infra/`, workflows): PH-01…07, PH-10…15, PH-29, PH-43…44. Week 1–3.
- **Lane B — database** (the only lane that writes migrations in Phases 2 and 4): PH-20…28, then PH-40…41.
- **Lane C — API speed** (`apps/api/src/modules/*` routes, no migrations without Lane B): PH-30…35, PH-25 code side.
- **Lane D — security app side**: PH-42, PH-45, PH-46.
- **Phase 5** starts only after Lane B finishes Phase 2; it then owns the migration sequence.
- **Phase 6** PH-60 can start on day 1 (it is a document, not code).

## 8. Open questions — owner rulings required

- **Q-PH1 — the targets in §0.** 99.9 % monthly, p95 < 800 ms interactive / < 300 ms polled, RPO 24 h /
  RTO 30 min server and 2 h database, ≤ $250/month. **Recommend: accept as written**; they are met or
  close today except RTO, which nobody has measured.
- **Q-PH2 — PITR ($100/month) now or on trigger?** (a) now; (b) when carrier #2 signs or in-app evidence
  that no vendor can re-send grows (signatures, hiring decisions, card overrides are those today).
  **Recommend (b) plus PH-02 now.** Most rows (EFS, Samsara, McLeod, FleetPal) can be re-pulled from
  their source; the nightly dump covers the rest at 24 h.
- **Q-PH3 — the ~4.7M actor-less sync rows in `audit_logs`** (open since 2026-11-15). (a) delete as one
  audited act after exporting them to S3 Parquet; (b) keep. **Recommend (a)**: they record no change
  (D-LIFE), and the export keeps them retrievable.
- **Q-PH4 — "Sign in with Microsoft" for office staff?** **Recommend yes**: one identity, Entra MFA, and
  leaving the company in Entra ends access to 360 the same minute. Needs Simo/IT to register the app (one
  complete request, per it-requests rule).
- **Q-PH5 — GuardDuty (~$5–10/month)**, declined 2026-10-24 on cost. **Recommend yes**, given "secure and
  safe": it is the only thing that would notice a stolen instance credential.
- **Q-PH6 — when is a second carrier expected?** It decides when Phase 5 is a gate. **Recommend:** Phase 5
  starts after Phase 2 regardless, and onboarding a carrier waits for PH-51's ratchet to reach the
  modules that carrier will use.
- **Q-PH7 — who fills in the replacement matrix (PH-60)?** One person per role, 20 minutes each, after
  Claude's seed. **Recommend:** owner names them.
- **Q-PH8 — D-PH11: no new module until Phase 2 is done (≈ 3–4 weeks)?** Features in existing modules
  continue. **Recommend yes.**
- **Q-PH9 — outside alarm: Route 53 + SMS (~$3) or Better Stack (~$29, adds phone calls and a status
  page)?** **Recommend Route 53 now**; Better Stack only if a customer wants a public status page.
- **Q-PH10 — maintenance window** for the `VACUUM FULL`/repack steps (PH-20, PH-21) and the SSL
  enforcement reboot still open from 2026-11-15. **Recommend** a Sunday 02:00–04:00 CT.
- **Q-PH11 — CloudFront + WAF (~$10–15/month)?** **Recommend yes**, after PH-03 so its effect is
  measured.

### 8.1 Rulings — owner, 2026-11-28

Owner, the same evening: *"Ok proceed with recommended steps and proposed solutions, also use Supabase CLI
and finish this as proposed."* Every recommendation in §8 is therefore ruled as written:

| Q | Ruling |
|---|---|
| Q-PH1 | §0 targets accepted as written |
| Q-PH2 | (b) PITR on trigger (carrier #2 signs, or un-re-sendable in-app evidence grows); PH-02 nightly dump **now** |
| Q-PH3 | (a) export the ~4.7M actor-less sync rows to S3 Parquet, then delete them as one audited act |
| Q-PH4 | Yes — Sign in with Microsoft for office staff; one complete request to IT |
| Q-PH5 | Yes — GuardDuty |
| Q-PH6 | Phase 5 starts after Phase 2 regardless; onboarding carrier #2 waits for PH-51 on its modules |
| Q-PH7 | Owner names one person per role after Claude's seed — **still open: the names** |
| Q-PH8 | Yes — no new module until Phase 2 is done; features inside existing modules continue |
| Q-PH9 | Route 53 health checks + SMS now; Better Stack only if a customer asks for a status page |
| Q-PH10 | Maintenance window Sunday 02:00–04:00 CT |
| Q-PH11 | Yes — CloudFront + WAF, after PH-03 |

"Use Supabase CLI" — every database read, measurement and rolled-back test in this programme goes through
`supabase db query --linked` (production) / `--project-ref` (staging); migrations still ship only through
the numbered files and `migrate.yml`, never applied by hand (CLAUDE.md hard rule).

## 9. Runbooks (filled in as items land)

- Server rebuild (PH-04) — *to be written by PH-04 with its measured time.*
- Database restore from the S3 dump (PH-02/PH-29) — *to be written by PH-29.*
- Secrets key rotation (PH-45).

## 10. Progress log

- 2026-11-28 — plan written from the measurements in §2. Nothing built.
- 2026-11-28 — owner ruled every §8 recommendation (§8.1). PH-05 part 1 (RAILWAY-REMOVAL-PLAN §3 steps 1
  and 3): R1 release name, R2 console approval, R3 web build id fixed; every `RAILWAY_*` read in `apps/`
  and `infra/` renamed to the AWS names (`GIT_COMMIT_SHA`, `GIT_BRANCH`, `DEPLOY_ENVIRONMENT`,
  `SERVICE_NAME`, `DEPLOY_REGION`, `DRAIN_SECONDS`), each with a test that fails on the Railway name.
