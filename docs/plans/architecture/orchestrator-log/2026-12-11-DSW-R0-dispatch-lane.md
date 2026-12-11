# DSW-R0 — the `dispatch` lane, its container and its memory limit

Dispatch workers, Build 1, 2026-12-11, lane PLAT (board orders-v 1, step 2). Plan: `../DISPATCH-WORKERS-PLAN.md`
§9 DSW-R0, D-DSW73 (a lane and a container of its own), D-DSW116 (no OCR in production in Build 1, closing
Q-DSW37 as its answer (b)), D-DSW60. The measurement it rests on: `2026-12-09-DSW-R0-reader-memory.md`
(this branch's first commit). No migration. Nothing a person sees changes.

## Built

- **Lane `dispatch`** in `apps/api/src/schedulerLanes.ts`, with one scheduler, `dispatch-claim`
  (`schedulers.ts`). Monitored the day it exists: `/api/version`'s lane health and `platform-health.mjs`
  derive from `SCHEDULER_LANES`, and the alarm names the lane's work.
- **The claim loop** (`apps/api/src/queue/dispatchLane.ts`) is the queue consumer's own loop
  (`startQueueWorker`), given only the kinds in `modules/loads/dispatchWorkers/flow/dispatchJobKinds.ts`,
  polling every 2 s plus jitter (D-DSW73: seconds, not the general drain's two minutes), one job at a time.
  It runs only in the lease holder. The list is empty until DSW-F1b adds the flow job; until then the lane is
  held and idle, which still proves the container is deployed.
- **Disjoint claims.** The general queue consumer (`worker.ts`) now consumes every registered kind except the
  dispatch kinds, and a test checks no other lane's in-process drain names one.
- **Container `worker-dispatch`** (`infra/server/compose.yml`): the worker image and settings, `SCHEDULER_LANES:
  dispatch`, no OCR model volume, `mem_limit: DISPATCH_MEM`. `deploy.sh` runs one copy where `<env>.env` says
  `DISPATCH_LANE=true` (staging; production is `false`, below) and refuses any other value.

## The memory limit, and production off (D-DSW122)

From the 12-09 measurement, as each container's whole cgroup peak: a text-layer read is 0.55 – 0.59 GB for a
planted three-page rate confirmation and 1.40 – 1.46 GB for the largest file the intake accepts (25 MB, ten pages).
An idle compiled worker holds about 350 MiB (PH-12), so on production (about 2 GB free at its worst hour, E35) the
largest read would leave about 0.2 GB, at which the host's out-of-memory killer can take the api. MAIN ruled
**D-DSW122**: production runs the lane only from DSW-B3, with its read bounded and its limit measured at the bound.

- **Production: `DISPATCH_LANE=false`.** No container starts; `/api/version` reports the lane `off`, not `missing`
  (the api gets the same `<env>.env` line through compose.yml; `schedulerHealth.ts` `switchedOffLanes`), and
  `platform-health.mjs` counts `off` as healthy.
- **Staging: `DISPATCH_LANE=true`, `DISPATCH_MEM=1750m`** (8 GB since E50).
- **The bound:** `DISPATCH_READ_LIMITS` = 6 pages, 5 MB (MAIN, orders-v 3: many rate confirmations carry 2–3 pages of terms; U72 counts those over 6) (`dispatchReadBound.ts`); over it the unit answers
  `{ unknownWhy }` naming the limit and the document stays with the dispatcher.

### Measured at the bound (2026-12-11)

`measureDispatchReader.ts bounded`: full-page 300-DPI noise pages at the lane's page cap, as heavy as the 5 MB cap
lets through, built from `DISPATCH_READ_LIMITS` itself. Server image's `source` stage, Node 26.15.0 arm64, OrbStack
on a Mac, two cores (`--cpuset-cpus 0-1`), OCR off, one fresh container per run.

| Case | cgroup peak, three runs | draw | size |
|---|---|---|---|
| **6 pages, 4.6 MB (the cap)** | **1,184 / 1,033 / 1,023 MB** | 17 – 24 s | 8 – 12 s |
| 10 pages, 4.4 MB (the first cap) | 1,110 / 1,168 / 1,237 MB | 34 – 46 s | 14 – 18 s |
| 10 pages, 2.7 MB | 1,142 / 1,124 / 1,027 MB | 31 – 37 s | 11 – 22 s |
| typical, 3 pages, planted text | 521 MB | 2.8 s | 1.2 s |

**Production's `DISPATCH_MEM` when it turns on: 1,184 MB × 1.25 ≈ 1480m** (set already in production.env, unused
while off).

*What the figures show:* the six-page cap was expected at about 0.85 GB, interpolated by page count between the
3-page and the 10-page points. It measured 1.02 – 1.18 GB: at six pages the 5 MB is spread over fewer pages, so each
embedded image is larger to decode, and the bytes, not the page count, set the peak. Against the intake's largest
file (1.40 – 1.46 GB) the bound saves about 0.3 GB; against ten pages at 5 MB, about 0.05 GB. A scanned page of noise
is the worst case for its bytes; a born-digital rate confirmation (the one Build 1 reads, D-DSW116) is the typical
row.

## Checked

`apps/api` tests: `queue/dispatchLane.test.ts`, `schedulers.test.ts`, `envSplit.test.ts` (the golden's lane list
and error text gain `dispatch`), `envScheduling.test.ts`, `lib/schedulerLease.test.ts`, `src/queue`. `docker
compose config` renders with production's values. `bash -n deploy.sh`.
api typecheck before push.
