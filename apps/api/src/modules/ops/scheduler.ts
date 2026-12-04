// The runner's tick (ORC-K3): every 30 seconds in the `general` lane, which one process fleet-wide holds
// (docs/WORKER-DEPLOYMENT.md, schedulers.ts). Like idle-texts it writes no job-ledger row per tick — 2,880
// rows a day to say half a minute passed — and its record is the step rows themselves.
import { randomUUID } from "node:crypto";
import { OPS_WORKER_MODEL, OPS_WORKER_MODEL_PRICES } from "@silvicom/shared";
import type { Env } from "../../env.js";
import { anthropicClient } from "../../lib/anthropic.js";
import { writeAudit } from "../../lib/audit.js";
import { getSupabaseAdmin } from "../../lib/supabaseAdmin.js";
import { runOne, type OpsRunnerDeps, type OpsRunVerdict } from "./runner.js";
import { memoSourceHealth, newTickMetrics, type OpsTickMetrics } from "./breakerRails.js";
import { openHarmCases } from "./runnerRails.js";
import { OPS_RUNNER_INTERVAL_MS, type AnyPlaybookRuntime, type OpsActionExecutor, type OpsDeferralOf, type OpsSourceHealthReader, type OpsSuppressionReader } from "./runtime.js";
import { supabaseOpsStore } from "./store.js";

export { OPS_RUNNER_INTERVAL_MS };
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
  /** D-ORC42: the tick's one structured log line, which CloudWatch's metric filters read (infra/server/cloudwatch/ops-runner.sh). */
  metric: OpsTickMetricLine;
}

/**
 * D-ORC42's per-tick figures, written as ONE JSON log line (`{"opsMetric":"tick",…}`) so a CloudWatch metric
 * filter on `/silvicom/<env>` reads each field with `$.<field>` — no agent, no SDK call, no second heartbeat.
 * Every field is a number, because a metric filter publishes numbers; `executorErrorsBy` is for a person reading
 * the line.
 */
export interface OpsTickMetricLine {
  opsMetric: "tick";
  durationMs: number;
  claimed: number;
  /** Now minus the oldest claimed run's `due_at` (the claim takes the oldest first), seconds; 0 when none was due. */
  dueLagSec: number;
  /** Runs found still `running` past their lease before this tick's claim. */
  leasesExpired: number;
  executorCalls: number;
  executorErrors: number;
  executorErrorsBy: Record<string, number>;
  deferred: number;
  /** Breakers this tick found open (org × source), and the oldest one's minutes open (0 when none). */
  breakersOpen: number;
  breakerOpenMaxMin: number;
  /** Harmful sends given their case this tick — machine and reviewer flags alike (-1 when the sweep failed). */
  harmCases: number;
  runErrors: number;
}

function metricLine(m: OpsTickMetrics, r: Omit<OpsTickResult, "metric">, now: Date, startedMs: number, dueLagSec: number, leasesExpired: number): OpsTickMetricLine {
  const open = [...m.breakers.values()].filter((b) => b.open);
  const openMin = open.map((b) => (b.openedAt ? (now.getTime() - Date.parse(b.openedAt)) / 60_000 : Number.POSITIVE_INFINITY));
  return {
    opsMetric: "tick",
    durationMs: Date.now() - startedMs,
    claimed: r.claimed,
    dueLagSec,
    leasesExpired,
    executorCalls: m.executorCalls,
    executorErrors: m.executorErrors,
    executorErrorsBy: m.executorErrorsBy,
    deferred: m.deferred,
    breakersOpen: open.length,
    // A feed that never delivered has no opening time: reported as a day, so the 30-minute alarm still fires.
    breakerOpenMaxMin: Math.round(Math.min(24 * 60, Math.max(0, ...openMin))),
    harmCases: r.harmCases ?? -1,
    runErrors: r.verdicts.error ?? 0,
  };
}

/**
 * One tick: partitions when due, then every claimed run one cycle. A run that throws is failed with the
 * message, so it cannot be re-claimed into the same throw every 30 seconds for ever.
 */
export async function opsTick(outer: OpsRunnerDeps, ensurePartitions: boolean): Promise<OpsTickResult> {
  const startedMs = Date.now();
  // Per tick: fresh counters, and each org's source freshness read once however many of its runs are due.
  const metrics = newTickMetrics();
  const d: OpsRunnerDeps = { ...outer, metrics, ...(outer.sourceHealth ? { sourceHealth: memoSourceHealth(outer.sourceHealth) } : {}) };
  const r: Omit<OpsTickResult, "metric"> = { partitionsCreated: null, claimed: 0, verdicts: {}, harmCases: 0 };
  if (ensurePartitions) r.partitionsCreated = await d.store.ensurePartitions();
  const leasesExpired = await d.store.countExpiredLeases();
  const runs = await d.store.claimRuns(d.worker, OPS_CLAIM_LIMIT, OPS_LEASE_SECONDS);
  r.claimed = runs.length;
  const now = d.now();
  const oldestDue = runs.reduce((m, x) => Math.min(m, Date.parse(x.due_at)), now.getTime());
  const dueLagSec = Math.max(0, Math.round((now.getTime() - oldestDue) / 1000));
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
  return { ...r, metric: metricLine(metrics, r, d.now(), startedMs, dueLagSec, leasesExpired) };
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
  /** D-ORC36: each fact source's freshness, from which the breakers are derived (orchestration/opsRails.ts). */
  sourceHealth: OpsSourceHealthReader;
}

export function startOpsRunner(env: Env, { playbooks, executors, dayStart, suppression, deferralOf, sourceHealth }: OpsRunnerInputs): void {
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
    sourceHealth,
    breakerCases: new Set(),
    // ORC-W1: the workers' model. No key on this host → every turn falls back to the code rule (D-ORC54), visibly.
    turn: { client: env.ANTHROPIC_API_KEY ? anthropicClient(env) : null, model: OPS_WORKER_MODEL, prices: OPS_WORKER_MODEL_PRICES },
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
      // D-ORC42: one line every tick, idle ones included — the dead-man alarm is "no such line for 3 minutes".
      console.log(JSON.stringify(r.metric));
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
