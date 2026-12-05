/**
 * The `tires` playbook's reads of what the TPMS poll keeps (OPERATIONS-ORCHESTRATOR-PLAN ORC-P3): each position's
 * state and the episodes. The tables are this collector's (D-ARC3); the playbook (`orchestration/playbooks/tires/`)
 * reads them only through these. Every query is org-scoped: the API reads with the service role, which bypasses RLS.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { TireEpisode, TirePositionState } from "@silvicom/shared";
import { BASELINE_COLUMNS, EPISODE_COLUMNS, episodeOf } from "./tirePressureFeed.js";

export interface TirePositionRead {
  vehicleId: string;
  position: string;
  state: Pick<TirePositionState, "baselineKpa" | "samples" | "lastKpa" | "lastAt" | "dropoutCount">;
}
export type TireEpisodeRead = TireEpisode & { id: string; vehicleId: string; position: string };

/** Every position the poll keeps for the org (one row per truck × tire; ~700 for 70 trucks). */
export async function readTirePositions(admin: SupabaseClient, orgId: string): Promise<TirePositionRead[]> {
  const { data, error } = await admin.from("tire_pressure_baselines").select(BASELINE_COLUMNS).eq("org_id", orgId).limit(10_000);
  if (error) throw new Error(`tire_pressure_baselines: ${error.message}`);
  return ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
    vehicleId: String(r.vehicle_id),
    position: String(r.position),
    state: {
      baselineKpa: r.baseline_kpa === null ? null : Number(r.baseline_kpa),
      samples: Number(r.samples),
      lastKpa: r.last_kpa === null ? null : Number(r.last_kpa),
      lastAt: r.last_at ? new Date(Date.parse(String(r.last_at))).toISOString() : null,
      dropoutCount: Number(r.dropout_count),
    },
  }));
}

/** Episodes still open, and those that ended since `sinceIso` — a run whose episode ended reads it to resolve. */
export async function readTireEpisodes(admin: SupabaseClient, orgId: string, sinceIso: string): Promise<TireEpisodeRead[]> {
  const { data, error } = await admin
    .from("tire_pressure_episodes")
    .select(EPISODE_COLUMNS)
    .eq("org_id", orgId)
    .or(`ended_at.is.null,ended_at.gte.${sinceIso}`)
    .order("started_at", { ascending: true })
    .limit(10_000);
  if (error) throw new Error(`tire_pressure_episodes: ${error.message}`);
  return ((data ?? []) as Parameters<typeof episodeOf>[0][]).map(episodeOf);
}
