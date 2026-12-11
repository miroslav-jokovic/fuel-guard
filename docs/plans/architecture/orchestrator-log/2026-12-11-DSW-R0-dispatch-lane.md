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
  `DISPATCH_LANE=true` (both servers) and refuses any other value.

## The memory limit: 1750m

From the 12-09 measurement, as each container's whole cgroup peak: a text-layer read is 0.55 – 0.59 GB for a
planted three-page rate confirmation and 1.40 – 1.46 GB for the largest file the intake accepts. 1.75 GB holds
the larger with about 0.3 GB to spare and fits inside the about 2 GB production has free at its worst hour
(E35). Two of the largest at once would not fit, hence one job at a time. With OCR a read peaked at 3.4 – 4.1 GB,
which is why the container mounts no OCR models (D-DSW116). Staging gets the same limit so that it proves what
production runs.

An idle compiled Node container holds about 350 MiB (PH-12, measured 2026-11-29). That is permanent from the
release that carries this: production's free memory at its worst hour goes from about 2 GB to about 1.65 GB
before the lane reads anything.

## Checked

`apps/api` tests: `queue/dispatchLane.test.ts`, `schedulers.test.ts`, `envSplit.test.ts` (the golden's lane list
and error text gain `dispatch`), `envScheduling.test.ts`, `lib/schedulerLease.test.ts`, `src/queue`. `docker
compose config` renders with production's values (worker-dispatch at 1,835,008,000 bytes). `bash -n deploy.sh`.
api typecheck before push.
