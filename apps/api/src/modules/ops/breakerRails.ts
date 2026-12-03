// D-ORC36 (OPERATIONS-ORCHESTRATOR-PLAN §4b; ORC-K6): the breaker per org × data source, and D-ORC42's per-tick
// figures. Beside runner.ts, as runnerRails.ts is, so the cycle stays readable and inside the file budget.
//
// ── WHAT THE BREAKER DOES ──────────────────────────────────────────────────────────────────────────────
// Before a run gathers, every source its playbook's facts declare (`OpsFactSpec.source`, validated against
// OPS_FACT_SOURCES) is looked up in the org's freshness — read once per org per tick — and `opsBreaker` derives
// whether it is open. An open one holds the run `connector_stale` WITHOUT gathering, cancels what the run still
// holds (the gate cannot be asked again on facts that are not there, D-ORC38), and opens ONE `connector_stale`
// engine case per org × playbook × source for that opening. The run asks again every OPS_BREAKER_RECHECK_MIN,
// spending no attempt; the first fresh read closes the breaker and the run gathers as before.
//
// A freshness read that FAILS opens nothing: it is logged once per org per tick and the run gathers, because the
// facts' own freshness hold (`freshnessHold`, D-ORC6) still answers for every fact the run reads. A failed read
// is not evidence a feed is down, and holding the whole fleet on it would be the outage it was meant to report.
import { opsBreaker, type OpsBreakerState } from "@silvicom/shared";
import type { OpsRunnerDeps } from "./runner.js";
import { openEngineCase } from "./runnerRails.js";
import type { AnyPlaybookRuntime, OpsSourceHealthReader } from "./runtime.js";
import type { OpsRunRow } from "./store.js";

/**
 * D-ORC42's counters for one tick, filled as the tick runs and written as its one `opsMetric: "tick"` log line
 * (scheduler.ts). Executor errors are `failed` and `unknown` answers; a deferral or an opt-out hold is not one
 * (the SLO says "deferrals excluded").
 */
export interface OpsTickMetrics {
  executorCalls: number;
  executorErrors: number;
  executorErrorsBy: Record<string, number>;
  /** Actions an executor said "not now" to this tick (D-ORC38). */
  deferred: number;
  /** Every breaker the tick derived, by `org|source` — the open ones are the figure. */
  breakers: Map<string, OpsBreakerState>;
}

export const newTickMetrics = (): OpsTickMetrics => ({ executorCalls: 0, executorErrors: 0, executorErrorsBy: {}, deferred: 0, breakers: new Map() });

/** One read per org per tick: every run of that org in the tick shares it (and its failure). */
export function memoSourceHealth(read: OpsSourceHealthReader): OpsSourceHealthReader {
  const byOrg = new Map<string, ReturnType<OpsSourceHealthReader>>();
  return (orgId, now) => {
    if (!byOrg.has(orgId)) byOrg.set(orgId, read(orgId, now));
    return byOrg.get(orgId)!;
  };
}

/** The first open breaker among the sources this playbook reads, or null (no reader, a failed read, all closed). */
export async function openBreakerFor(d: OpsRunnerDeps, run: OpsRunRow, c: AnyPlaybookRuntime["contract"], now: Date, tickMs: number): Promise<OpsBreakerState | null> {
  if (!d.sourceHealth) return null;
  let health: Awaited<ReturnType<OpsSourceHealthReader>>;
  try {
    health = await d.sourceHealth(run.org_id, now);
  } catch (e) {
    console.error("[ops] source freshness could not be read; runs gather and their facts' own freshness holds answer", { orgId: run.org_id, error: e instanceof Error ? e.message : String(e) });
    return null;
  }
  const sources = new Set(c.facts.map((f) => f.source));
  for (const f of health) {
    if (!sources.has(f.source)) continue;
    const b = opsBreaker(f, now, tickMs);
    d.metrics?.breakers.set(`${run.org_id}|${b.source}`, b);
    if (b.open) return b;
  }
  return null;
}

/**
 * ONE `connector_stale` case per org × playbook × source per opening (D-ORC36). The desk already dedupes an open
 * case (D-ORC8: rule key `play:<key>:connector_stale`, subject = the source); `breakerCases` keeps the runner
 * from asking it again for every held run, every recheck. Process-scoped on purpose: a restarted runner asks
 * once more and the desk attaches it to the case already open.
 */
export async function openConnectorCase(d: OpsRunnerDeps, run: OpsRunRow, pb: AnyPlaybookRuntime, b: OpsBreakerState, cycle: number, now: Date): Promise<void> {
  const key = `${run.org_id}|${pb.contract.key}|${b.source}|${b.openedAt ?? "never_delivered"}`;
  if (d.breakerCases?.has(key)) return;
  const r = await openEngineCase(d, run, pb, { kind: "connector_stale", attempt: cycle, severity: "high", subjectKey: b.source, subjectName: b.label, why: { source: b.source, openedAt: b.openedAt } }, now);
  // "skipped" is the playbook switched off, or this run's case already asked for — neither needs asking again.
  d.breakerCases?.add(key);
  if (r === "opened") console.warn("[ops] breaker open: connector case asked for", { orgId: run.org_id, playbook: pb.contract.key, source: b.source, openedAt: b.openedAt });
}
