// The Operations page's read of the engine (OPERATIONS-ORCHESTRATOR-PLAN D-ORC28, D-ORC26, D-ORC33; asked for by lane
// R's ORC-R2, added to lane K's module and exported from its index rather than read from outside it). Per playbook:
// its saved mode under the org cap, its pilot and holdout sizes, what it did since the carrier's day began, the runs
// waiting for a person to confirm, and the harm breaker's last word. Same rules as store.ts: only this module names
// an `ops_*` table, and every read names its org (`expectOrgScoped`) — the global switch (0700) is the one table with
// none, read through `readGlobalSwitch` exactly as the settings view reads it.
//
// ── EACH COUNT IS A HEAD COUNT, NEVER A PAGE OF ROWS ───────────────────────────────────────────────────
// A check in Watch over the whole fleet records hundreds of decisions a day; the page needs how many, not which. So
// every figure is PostgREST's `count: exact` with no rows sent, and none of them can be cut short by a row cap the
// way a `.limit()` read would be (storeReads.ts's audit, 2026-12-03).
//
// ── WHAT EACH FIGURE MEANS ─────────────────────────────────────────────────────────────────────────────
//  · runs — runs started today (`ops_playbook_runs.created_at`).
//  · wouldAct / acted — `act` steps recorded today with that outcome, counted as the runner's own daily limit counts
//    them (store.ts `countSteps`: `detail->>playbook`). A confirmed action still waiting to run is not yet `acted`.
//  · held — runs that ENDED held today (`ended_at`), whatever day they started; a hold that is re-checked every 15
//    minutes writes a step each time, so counting held steps would count one run many times.
//  · awaitingConfirm — runs in `awaiting_confirm` now, whatever day: each is a prepared action on the desk.
//  · harmBreaker — 0703 writes the breaker's demotion as an `ops_promotions` row decided as `policy:ops-breaker`.
//    The check is still `lowered` while that row is its newest mode change: a re-promotion is a newer row (D-ORC33).
import type { SupabaseClient } from "@supabase/supabase-js";
import { orgPlaybookMode, type OpsMode } from "@silvicom/shared";
import { readGlobalSwitch } from "./settingsStore.js";

export interface OpsPlaybookOverview {
  mode: OpsMode;
  pilotVehicles: number;
  pilotAll: boolean;
  holdoutVehicles: number;
  today: { runs: number; wouldAct: number; acted: number; held: number };
  awaitingConfirm: number;
  harmBreaker: { lowered: boolean; lastTrippedAt: string | null };
}

export interface OpsOverviewRead {
  global: { disabled: boolean; reason: string | null };
  orgCap: OpsMode | null;
  playbooks: Map<string, OpsPlaybookOverview>;
}

const BREAKER = "policy:ops-breaker";

const fail = (what: string, error: { message: string } | null): never => {
  throw new Error(`ops overview: ${what} failed: ${error?.message ?? "no data"}`);
};

type CountQuery = PromiseLike<{ count: number | null; error: { message: string } | null }>;
async function counted(what: string, q: CountQuery): Promise<number> {
  const { count, error } = await q;
  if (error) fail(what, error);
  return count ?? 0;
}

async function readOne(admin: SupabaseClient, orgId: string, key: string, since: string): Promise<Omit<OpsPlaybookOverview, "mode" | "pilotVehicles" | "pilotAll" | "holdoutVehicles">> {
  const runs = () => admin.from("ops_playbook_runs").select("id", { count: "exact", head: true }).eq("org_id", orgId).eq("playbook_key", key);
  const acts = (outcome: "would_act" | "acted") =>
    admin
      .from("ops_playbook_steps")
      .select("id", { count: "exact", head: true })
      .eq("org_id", orgId)
      .eq("kind", "act")
      .eq("outcome", outcome)
      .gte("created_at", since)
      .eq("detail->>playbook", key);
  const promotions = () => admin.from("ops_promotions").select("decided_as, created_at").eq("org_id", orgId).eq("playbook_key", key).order("created_at", { ascending: false }).limit(1);
  const [started, wouldAct, acted, held, awaitingConfirm, newest, tripped] = await Promise.all([
    counted("runs today", runs().gte("created_at", since)),
    counted("would-act steps today", acts("would_act")),
    counted("acted steps today", acts("acted")),
    counted("runs held today", runs().eq("state", "held").gte("ended_at", since)),
    counted("runs awaiting confirmation", runs().eq("state", "awaiting_confirm")),
    promotions(),
    promotions().eq("decided_as", BREAKER),
  ]);
  if (newest.error) fail("newest mode change", newest.error);
  if (tripped.error) fail("newest breaker trip", tripped.error);
  type Row = { decided_as: string | null; created_at: string };
  const last = ((newest.data ?? []) as Row[])[0];
  const trip = ((tripped.data ?? []) as Row[])[0];
  return {
    today: { runs: started, wouldAct, acted, held },
    awaitingConfirm,
    harmBreaker: { lowered: last?.decided_as === BREAKER, lastTrippedAt: trip?.created_at ?? null },
  };
}

/** The overview of each playbook in `keys` for one org, its counts since `since` (the carrier's day start). */
export async function readPlaybookOverview(admin: SupabaseClient, orgId: string, keys: readonly string[], since: string): Promise<OpsOverviewRead> {
  const [settings, global, each] = await Promise.all([
    admin.from("ops_playbook_settings").select("playbook_key, mode, pilot_vehicle_ids, holdout_vehicle_ids, pilot_all").eq("org_id", orgId).limit(1000),
    readGlobalSwitch(admin),
    Promise.all(keys.map(async (k) => [k, await readOne(admin, orgId, k, since)] as const)),
  ]);
  if (settings.error) fail("read ops_playbook_settings", settings.error);
  type Row = { playbook_key: string; mode: OpsMode; pilot_vehicle_ids: string[] | null; holdout_vehicle_ids: string[] | null; pilot_all: boolean | null };
  const rows = new Map(((settings.data ?? []) as Row[]).map((r) => [r.playbook_key, r]));
  const orgCap = rows.get("*")?.mode ?? null;
  const playbooks = new Map<string, OpsPlaybookOverview>();
  for (const [key, read] of each) {
    const own = rows.get(key);
    playbooks.set(key, {
      mode: orgPlaybookMode(own?.mode ?? null, orgCap),
      pilotVehicles: own?.pilot_vehicle_ids?.length ?? 0,
      pilotAll: own?.pilot_all === true,
      holdoutVehicles: own?.holdout_vehicle_ids?.length ?? 0,
      ...read,
    });
  }
  return { global, orgCap, playbooks };
}
