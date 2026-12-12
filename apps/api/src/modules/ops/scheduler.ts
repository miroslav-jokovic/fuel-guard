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
import { OPS_RUNNER_INTERVAL_MS, type AnyPlaybookRuntime, type OpsActionExecutor, type OpsDeferralOf, type OpsPositionReader, type OpsSourceHealthReader, type OpsSuppressionReader } from "./runtime.js";
import { supabaseOpsStore } from "./store.js";
import { sweepWakes } from "./wakes.js";

export { OPS_RUNNER_INTERVAL_MS };
/** Runs claimed per tick, and how long a claim holds before another runner may take it (> any action timeout). */
export const OPS_CLAIM_LIMIT = 20;
export const OPS_LEASE_SECONDS = 300;
/**
 * How long one tick may START runs (audit 2026-12-04, should-fix "lease vs an AI tick"): half the lease. A claimed run
 * not started by then is handed back due now — settled `wait`, which releases the claim — so the next tick takes it
 * instead of the lease lapsing under a run nobody is walking. With a turn bounded at `OPS_TURN_DEADLINE_MS`, a run
 * started inside this budget settles inside its lease.
 */
export const OPS_TICK_BUDGET_MS = (OPS_LEASE_SECONDS * 1000) / 2;
/**
 * A run that THROWS is not a run that failed (audit 2026-12-04, should-fix): a dropped connection used to end it
 * `failed`, and its detector opened a new run under new keys — a new episode, its history lost, its sends' keys new.
 * Now it waits and is walked again, `2^(claims-1)` minutes later up to 30, the step and action keys making the replay
 * safe; only after this many claims that all threw is it failed, so a run that throws for ever does not loop for ever.
 */
export const OPS_ERROR_WAIT_CLAIMS = 5;
const errorBackoffMin = (claims: number) => Math.min(30, 2 ** Math.max(0, claims - 1));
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
  /** Claimed runs handed back unstarted because the tick used its budget (`OPS_TICK_BUDGET_MS`). */
  released: number;
  verdicts: Partial<Record<OpsRunVerdict | "error", number>>;
  /** Urgent engine cases opened this tick for harmful sends (D-ORC33, D-ORC40); null when the sweep failed. */
  harmCases: number | null;
  /** ORC-W2: runs an answer woke before this tick's claim (wakes.ts); null when the sweep failed. */
  woken: number | null;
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
  /** Claimed runs handed back unstarted: the tick ran out of budget (audit 2026-12-04). */
  released: number;
  /** ORC-W2: runs a driver's answer woke this tick (-1 when the sweep failed). */
  woken: number;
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
    // Only the breakers THIS tick's claimed runs derived: a tick between a held run's rechecks says 0 while the
    // breaker stays open, so the alarm's window must span a recheck cycle (breakerAlarm.test.ts, 2026-12-12).
    breakerOpenMaxMin: Math.round(Math.min(24 * 60, Math.max(0, ...openMin))),
    harmCases: r.harmCases ?? -1,
    runErrors: r.verdicts.error ?? 0,
    released: r.released,
    woken: r.woken ?? -1,
  };
}

/**
 * One tick: partitions when due, then every claimed run one cycle, inside the tick's budget. A run that throws
 * waits and is walked again (`OPS_ERROR_WAIT_CLAIMS`), and is failed only when it keeps throwing.
 */
export async function opsTick(outer: OpsRunnerDeps, ensurePartitions: boolean): Promise<OpsTickResult> {
  const startedMs = Date.now();
  // Per tick: fresh counters, and each org's source freshness read once however many of its runs are due.
  const metrics = newTickMetrics();
  const d: OpsRunnerDeps = { ...outer, metrics, ...(outer.sourceHealth ? { sourceHealth: memoSourceHealth(outer.sourceHealth) } : {}) };
  const r: Omit<OpsTickResult, "metric"> = { partitionsCreated: null, claimed: 0, released: 0, verdicts: {}, harmCases: 0, woken: 0 };
  if (ensurePartitions) r.partitionsCreated = await d.store.ensurePartitions();
  const leasesExpired = await d.store.countExpiredLeases();
  // ORC-W2: before the claim, so a run an answer woke is taken by THIS tick — a reply is read within one tick.
  r.woken = await sweepWakes(d.store, d.now());
  const runs = await d.store.claimRuns(d.worker, OPS_CLAIM_LIMIT, OPS_LEASE_SECONDS);
  r.claimed = runs.length;
  const now = d.now();
  const oldestDue = runs.reduce((m, x) => Math.min(m, Date.parse(x.due_at)), now.getTime());
  const dueLagSec = Math.max(0, Math.round((now.getTime() - oldestDue) / 1000));
  for (const run of runs) {
    if (Date.now() - startedMs >= OPS_TICK_BUDGET_MS) {
      r.released += 1;
      try {
        await d.store.settleRun(run, d.worker, { event: "wait", dueAt: d.now().toISOString() });
      } catch {
        // The lease lapses and the run is claimed again: later, never twice at once.
      }
      continue;
    }
    let v: OpsRunVerdict | "error";
    try {
      v = await runOne(d, run);
    } catch (e) {
      v = "error";
      const msg = e instanceof Error ? e.message : String(e);
      const claims = Math.max(1, run.attempts);
      const giveUp = claims >= OPS_ERROR_WAIT_CLAIMS;
      console.error(`[ops-runner] run ${run.id} (${run.playbook_key}) threw on claim ${claims}${giveUp ? ", failing it" : ", it waits"}:`, msg);
      try {
        await d.store.settleRun(
          run,
          d.worker,
          giveUp ? { event: "fail", reason: msg.slice(0, 500) } : { event: "wait", dueAt: new Date(d.now().getTime() + errorBackoffMin(claims) * 60_000).toISOString() },
        );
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
  /** D-ORC118's position re-read before an action (orchestration/opsRails.ts), required for the same reason. */
  position: OpsPositionReader;
  /** D-ORC38: lane M's `samsaraDeferralOf`, so a governed read's "not now" defers instead of failing. */
  deferralOf?: OpsDeferralOf;
  /** D-ORC36: each fact source's freshness, from which the breakers are derived (orchestration/opsRails.ts). */
  sourceHealth: OpsSourceHealthReader;
}

export function startOpsRunner(env: Env, { playbooks, executors, dayStart, suppression, position, deferralOf, sourceHealth }: OpsRunnerInputs): void {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return;
  const admin = getSupabaseAdmin(env);
  const deps: OpsRunnerDeps = {
    store: supabaseOpsStore(admin),
    playbooks: new Map(playbooks.map((p) => [p.contract.key, p])),
    executors,
    audit: (entry) => writeAudit(admin, entry),
    dayStart,
    suppression,
    position,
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
      if (r.woken) console.log(`[ops-runner] ${r.woken} run(s) woken by an answer`);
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
