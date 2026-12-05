// Wakes from outside (OPERATIONS-ORCHESTRATOR-PLAN ORC-W2; migrations 0719, 0725; orchestrator-log/2026-12-04-orc-w2-wakes.md).
//
// A driver who answers a run's message, or a call the run placed that has ended, should not wait the worker's whole
// recheck to be read. Each tick, BEFORE it claims, the runner sweeps the communications ledger (0725
// `ops_wake_from_events`, which replaced 0719's kind-only sweep): every event matching `OPS_WAKE_EVENTS` — a text
// `replied`, a call's one `call:summary` — on a communication a run placed makes that run due now, so the same tick's
// claim takes it — "a reply wakes the run within one tick". Once per event (its `wake_<event>` step); never on a STOP:
// `opted_out` is refused as a wake kind and a summary saying `optedOut` is skipped, by the SQL itself. A person's
// approval needs nothing here: 0701 already schedules its run due now.
//
// Two reads the woken cycle needs live here too, beside the sweep that makes them necessary:
// - `countElapsedWaits`: a wake ENDS the wait it cut short. Counting only waits whose due time had passed left a woken
//   run on the same cycle, so the worker answering the driver would have reused the cycle's action key, `actOne`
//   would have found the earlier step and sent nothing, and the model would have been told "Done.".
// - `readLastActAt`: a woken turn can come minutes after the run's last act, inside a fact's freshness bound. Its
//   `resolved` must cite a fact OBSERVED after that act (D-ORC69), not one merely read later (turn/runTurn.ts).
//
// ORG-SCOPED as store.ts: the sweep is fleet-wide like `ops_claim_runs` (it is the runner's own work) and each row
// carries its org; the two reads name their org.
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllPaged, OPS_WAKE_EVENTS, OPS_WAKE_LOOKBACK_MIN, OPS_WAKE_STEP_PREFIX, type OpsWakeEvent } from "@silvicom/shared";
import type { OpsRunRow, OpsStore } from "./store.js";

/** One run the sweep woke (0725's row). */
export interface OpsWake {
  orgId: string;
  runId: string;
  eventId: string;
  eventKind: string;
  eventKey: string;
  playbookKey: string;
}

const fail = (what: string, error: { message: string } | null): never => {
  throw new Error(`ops store: ${what} failed: ${error?.message ?? "no data"}`);
};

export async function wakeFromEvents(admin: SupabaseClient, since: string, events: readonly OpsWakeEvent[]): Promise<OpsWake[]> {
  const { data, error } = await admin.rpc("ops_wake_from_events", { p_since: since, p_events: events.map((e) => (e.key === undefined ? { kind: e.kind } : { kind: e.kind, key: e.key })) });
  if (error) fail("ops_wake_from_events", error);
  type Row = { org_id: string; run_id: string; event_id: string; event_kind: string; event_key: string; playbook_key: string };
  return ((data ?? []) as Row[]).map((r) => ({ orgId: r.org_id, runId: r.run_id, eventId: r.event_id, eventKind: r.event_kind, eventKey: r.event_key, playbookKey: r.playbook_key }));
}

/**
 * The run's waits that are OVER: due time passed, or cut short by a later wake. Only a wake step written after a wait
 * ends it — and 0719/0725 wake only a scheduled/waiting run, so a wake is never written between a claim's `wait` step and
 * its settle: a run re-claimed after a crash still finds the same cycle (store.ts `countWaits`).
 */
export async function countElapsedWaits(admin: SupabaseClient, orgId: string, run: OpsRunRow, now: Date): Promise<number> {
  const steps = await fetchAllPaged<{ kind: string; detail: { dueAt?: string } | null; created_at: string }>((from, to) =>
    admin
      .from("ops_playbook_steps")
      .select("kind, detail, created_at")
      .eq("org_id", orgId)
      .eq("run_id", run.id)
      .eq("run_created_at", run.created_at)
      .or(`kind.eq.wait,and(kind.eq.recheck,step_key.like.${OPS_WAKE_STEP_PREFIX}*)`)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  ).catch((e: Error) => fail("count waits", e));
  return elapsedWaits(steps.map((s) => ({ kind: s.kind, dueAt: s.detail?.dueAt ?? null, at: s.created_at })), now);
}

/** Pure: of a run's wait and wake steps, how many waits are over at `now`. Times compared as instants, never as text. */
export function elapsedWaits(steps: ReadonlyArray<{ kind: string; dueAt: string | null; at: string }>, now: Date): number {
  const lastWake = steps.filter((s) => s.kind === "recheck").reduce((m, s) => Math.max(m, Date.parse(s.at)), Number.NEGATIVE_INFINITY);
  return steps.filter((s) => s.kind === "wait" && ((s.dueAt !== null && Date.parse(s.dueAt) <= now.getTime()) || Date.parse(s.at) < lastWake)).length;
}

/** When the run last acted — `acted`, or `would_act` in Shadow, which is the worker's act as far as it knows. */
export async function readLastActAt(admin: SupabaseClient, orgId: string, run: OpsRunRow): Promise<string | null> {
  const { data, error } = await admin
    .from("ops_playbook_steps")
    .select("created_at")
    .eq("org_id", orgId)
    .eq("run_id", run.id)
    .eq("run_created_at", run.created_at)
    .eq("kind", "act")
    .in("outcome", ["acted", "would_act"])
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) fail("last act", error);
  return (data as { created_at: string } | null)?.created_at ?? null;
}

/**
 * The tick's sweep: wakes what was answered in the look-back and says how many. Its own failure (the function not yet
 * applied in a deploy window, a dropped connection) is logged and returns null: the runs still wake at their recheck,
 * as they did before ORC-W2, and the next tick's overlapping look-back catches up.
 */
export async function sweepWakes(store: Pick<OpsStore, "wakeFromEvents">, now: Date): Promise<number | null> {
  try {
    const woke = await store.wakeFromEvents(new Date(now.getTime() - OPS_WAKE_LOOKBACK_MIN * 60_000).toISOString(), OPS_WAKE_EVENTS);
    for (const w of woke) console.log("[ops-runner] woke run", { orgId: w.orgId, runId: w.runId, playbook: w.playbookKey, by: w.eventKind, key: w.eventKey });
    return woke.length;
  } catch (e) {
    console.error("[ops-runner] wake sweep failed; runs wake at their recheck:", e instanceof Error ? e.message : e);
    return null;
  }
}
