import { z } from "zod";
import { parseSchedulerLanes } from "./schedulerLanes.js";

/**
 * Which process runs which background work, split out of `env.ts` on the `envDispatchBoard.ts`
 * precedent: one concern (docs/WORKER-DEPLOYMENT.md, PLATFORM-RELIABILITY-PLAN D-RLY2), and `env.ts`
 * sits at its 500-line budget. Spread into the one schema, so a deployment still gets one parse.
 */
export const schedulingEnvFields = {
  // Whether the API process (index.ts) also runs background schedulers. Default FALSE since 2026-11-28
  // (PLATFORM-HARDENING-PROGRAM-PLAN PH-11): a forgotten variable must run NOTHING — visible at once as a
  // `missing` lane on /api/version — rather than a second copy of every scheduler. Until then the default
  // was true, and it is how `@fleetguard/web` ran the whole scheduler fleet beside the api on Railway
  // (requestMetrics.ts). Only the literal `true` turns it on; local development sets it in apps/api/.env.
  // The workers (worker.ts) never read it: their WORKER_ROLE and SCHEDULER_LANES decide. Since D-RLY2 a
  // process that runs a lane must also hold that lane's database lease (0506).
  RUN_SCHEDULERS_IN_PROCESS: z
    .string()
    .default("false")
    .transform((s) => s.trim().toLowerCase() === "true"),

  // Which scheduler lanes this process competes for (schedulerLanes.ts): "all" (default — the
  // single-service deploy, unchanged), or a comma list. Production since D-RLY2: `@fleetguard/api`
  // runs `egress` (the WEX-whitelisted EFS work), the worker service runs `general`.
  // A typo fails the boot with the one env error, rather than running no schedulers in silence.
  SCHEDULER_LANES: z
    .string()
    .default("all")
    .transform((s, ctx) => {
      try {
        return parseSchedulerLanes(s);
      } catch (e) {
        ctx.addIssue({ code: "custom", message: e instanceof Error ? e.message : String(e) });
        return z.NEVER;
      }
    }),

  // Whether this environment runs the `dispatch` lane (DISPATCH-WORKERS-PLAN D-DSW73, D-DSW122). compose.yml hands
  // the api the same `DISPATCH_LANE` line of <env>.env that deploy.sh reads to start `worker-dispatch`, so the lane
  // health on /api/version derives from the one switch: off reads `off`, never `missing` (schedulerHealth.ts).
  // Default TRUE (local and tests run every lane): a deploy that forgets the line expects the lane, and a lane
  // nobody runs is then visible as `missing` — the PH-11 rule that a forgotten variable must not hide a gap.
  DISPATCH_LANE: z
    .string()
    .default("true")
    .transform((s, ctx) => {
      const v = s.trim().toLowerCase();
      if (v === "true") return true;
      if (v === "false") return false;
      ctx.addIssue({ code: "custom", message: `DISPATCH_LANE must be true or false, is "${s}"` });
      return z.NEVER;
    }),

  // Job execution mode (plan Q8, docs/plans/P0-WORKER-QUEUE-PLAN.md). "inprocess" (default) runs job
  // `work` inline via runJob() as today; "queue" makes callers enqueue and the worker pool execute.
  // Migrated per-kind; reversible by flipping this flag.
  JOB_EXECUTION_MODE: z.enum(["inprocess", "queue"]).default("inprocess"),

  // Worker role split (plan WQ3): a worker process runs schedulers, the queue consumer, or both.
  // Deploy 1 `scheduler` replica (owns the setInterval schedulers, single-owner) + N `consumer`
  // replicas (claim + execute jobs, horizontally scalable). Default `both` = the single-worker deploy.
  WORKER_ROLE: z.enum(["scheduler", "consumer", "both"]).default("both"),
};
