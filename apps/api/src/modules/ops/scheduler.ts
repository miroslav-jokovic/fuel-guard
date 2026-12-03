// The runner's tick (ORC-K3): every 30 seconds in the `general` lane, which one process fleet-wide holds
// (docs/WORKER-DEPLOYMENT.md, schedulers.ts). Like idle-texts it writes no job-ledger row per tick — 2,880
// rows a day to say half a minute passed — and its record is the step rows themselves.
import { randomUUID } from "node:crypto";
import type { Env } from "../../env.js";
import { writeAudit } from "../../lib/audit.js";
import { getSupabaseAdmin } from "../../lib/supabaseAdmin.js";
import { runOne, type OpsRunnerDeps, type OpsRunVerdict } from "./runner.js";
import { openHarmCases } from "./runnerRails.js";
import type { AnyPlaybookRuntime, OpsActionExecutor, OpsDeferralOf, OpsSuppressionReader } from "./runtime.js";
import { supabaseOpsStore } from "./store.js";

export const OPS_RUNNER_INTERVAL_MS = 30_000;
/** Runs claimed per tick, and how long a claim holds before another runner may take it (> any action timeout). */
export const OPS_CLAIM_LIMIT = 20;
export const OPS_LEASE_SECONDS = 300;
/**
 * How often the tick makes sure the coming months' partitions exist (Q-ORC1 amendment, condition 3). Hourly,
 * not every tick: the function is idempotent but takes a lock per check, and a month is created 2 ahead, so an
 * hour's gap — or a day's — never reaches the catch-all. Platform health pages if one ever does.
 */
export const OPS_PARTITIONS_EVERY_MS = 60 * 60_000;
/** First tick after the deploy window (docs/MIGRATION-DISCIPLINE.md §the-deploy-window), as the desk's. */
const FIRST_DELAY_MS = 6 * 60_000;

export interface OpsTickResult {
  partitionsCreated: string[] | null;
  claimed: number;
  verdicts: Partial<Record<OpsRunVerdict | "error", number>>;
  /** Urgent engine cases opened this tick for harmful sends (D-ORC33, D-ORC40); null when the sweep failed. */
  harmCases: number | null;
}

/**
 * One tick: partitions when due, then every claimed run one cycle. A run that throws is failed with the
 * message, so it cannot be re-claimed into the same throw every 30 seconds for ever.
 */
export async function opsTick(d: OpsRunnerDeps, ensurePartitions: boolean): Promise<OpsTickResult> {
  const r: OpsTickResult = { partitionsCreated: null, claimed: 0, verdicts: {}, harmCases: 0 };
  if (ensurePartitions) r.partitionsCreated = await d.store.ensurePartitions();
  const runs = await d.store.claimRuns(d.worker, OPS_CLAIM_LIMIT, OPS_LEASE_SECONDS);
  r.claimed = runs.length;
  for (const run of runs) {
    let v: OpsRunVerdict | "error";
    try {
      v = await runOne(d, run);
    } catch (e) {
      v = "error";
      const msg = e instanceof Error ? e.message : String(e);
      console.error(`[ops-runner] run ${run.id} (${run.playbook_key}) failed:`, msg);
      try {
        await d.store.settleRun(run, d.worker, { event: "fail", reason: msg.slice(0, 500) });
      } catch {
        // The lease lapses and the run is claimed again; the step rows already written make that a replay.
      }
    }
    r.verdicts[v] = (r.verdicts[v] ?? 0) + 1;
  }
  // After the runs, so a harm this tick's sends recorded gets its case this tick. Its own try: a sweep that fails
  // is retried next tick (a day's look-back, idempotent per action key) and never fails the tick's runs.
  try {
    r.harmCases = await openHarmCases(d, d.now());
  } catch (e) {
    r.harmCases = null;
    console.error("[ops-runner] harm case sweep failed:", e instanceof Error ? e.message : e);
  }
  return r;
}

/** What the runner is handed by `orchestration/opsRegistry.ts`, which may compose modules where this one may not. */
export interface OpsRunnerInputs {
  playbooks: readonly AnyPlaybookRuntime[];
  executors: Readonly<Record<string, OpsActionExecutor>>;
  /** First instant of the org's local day — the carrier's calendar is org's to define (orgToday.ts). */
  dayStart: OpsRunnerDeps["dayStart"];
  /** D-ORC35's suppression, composed where modules may meet (orchestration/opsRails.ts). */
  suppression: OpsSuppressionReader;
  /** D-ORC38: lane M's `samsaraDeferralOf`, so a governed read's "not now" defers instead of failing. */
  deferralOf?: OpsDeferralOf;
}

export function startOpsRunner(env: Env, { playbooks, executors, dayStart, suppression, deferralOf }: OpsRunnerInputs): void {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return;
  const admin = getSupabaseAdmin(env);
  const deps: OpsRunnerDeps = {
    store: supabaseOpsStore(admin),
    playbooks: new Map(playbooks.map((p) => [p.contract.key, p])),
    executors,
    audit: (entry) => writeAudit(admin, entry),
    dayStart,
    suppression,
    ...(deferralOf ? { deferralOf } : {}),
    worker: `ops-runner:${randomUUID()}`,
    now: () => new Date(),
  };
  let running = false;
  let partitionsAt = 0;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const due = Date.now() - partitionsAt >= OPS_PARTITIONS_EVERY_MS;
      const r = await opsTick(deps, due);
      if (due) partitionsAt = Date.now();
      if (r.partitionsCreated?.length) console.log(`[ops-runner] created partitions: ${r.partitionsCreated.join(", ")}`);
      if (r.claimed) console.log(`[ops-runner] ${r.claimed} run(s):`, JSON.stringify(r.verdicts));
      if (r.harmCases) console.log(`[ops-runner] opened ${r.harmCases} harm case(s)`);
    } catch (e) {
      console.error("[ops-runner] tick failed:", e instanceof Error ? e.message : e);
    } finally {
      running = false;
    }
  };
  setTimeout(tick, FIRST_DELAY_MS);
  setInterval(tick, OPS_RUNNER_INTERVAL_MS);
  console.log(`[ops-runner] enabled — ${playbooks.length} playbook(s), every ${OPS_RUNNER_INTERVAL_MS / 1000}s`);
}
