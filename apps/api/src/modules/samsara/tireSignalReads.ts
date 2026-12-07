/**
 * The tire data contract as the tire playbook reads it (ORC-T1 v2, T1-8): the signal episodes that start runs, each
 * tire's newest reading (the fact the engine dates), and each truck's encoding with its evidence. The tables are this
 * collector's (0729, D-ARC3); orchestration reaches them only through here.
 *
 * A sensor's fold state is a few kilobytes (its day ring, its slope); the playbook needs two numbers of it, so only
 * those are selected (`state->lastKpa`), never the whole state — the world is read every runner tick.
 * Every query is org-scoped: the API reads with the service role, which bypasses RLS.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { TireEncoding, TireEncodingSource, TireSignalEpisode, TireSignalKind } from "@silvicom/shared";
import { SIGNAL_COLUMNS, signalEpisodeOf } from "./tireStateStore.js";

const LIMIT = 20_000;

export interface TireSignalReads {
  /** Episodes of the asked kinds, open or ended since `sinceIso`. */
  episodes: TireSignalEpisode[];
  /** Every position the poll keeps, with its newest reading (null before the first). */
  positions: Array<{ vehicleId: string; position: string; lastKpa: number | null; lastAt: string | null }>;
  /** Each truck's encoding and its evidence. */
  encodings: Map<string, { encoding: TireEncoding; encodingSource: TireEncodingSource }>;
}

export async function readTireSignals(admin: SupabaseClient, orgId: string, kinds: readonly TireSignalKind[], sinceIso: string): Promise<TireSignalReads> {
  const [e, s, t] = await Promise.all([
    admin.from("tire_signal_episodes").select(SIGNAL_COLUMNS).eq("org_id", orgId).in("kind", [...kinds]).or(`ended_at.is.null,ended_at.gte.${sinceIso}`).limit(LIMIT),
    admin.from("tire_sensor_states").select("vehicle_id, position, last_at, last_kpa:state->lastKpa").eq("org_id", orgId).limit(LIMIT),
    admin.from("tire_truck_states").select("vehicle_id, encoding, encoding_source").eq("org_id", orgId).limit(LIMIT),
  ]);
  if (e.error) throw new Error(`tire_signal_episodes: ${e.error.message}`);
  if (s.error) throw new Error(`tire_sensor_states: ${s.error.message}`);
  if (t.error) throw new Error(`tire_truck_states: ${t.error.message}`);
  return {
    episodes: ((e.data ?? []) as Array<Record<string, unknown>>).map(signalEpisodeOf),
    positions: ((s.data ?? []) as Array<Record<string, unknown>>).map((r) => ({
      vehicleId: String(r.vehicle_id),
      position: String(r.position),
      lastKpa: typeof r.last_kpa === "number" ? r.last_kpa : null,
      lastAt: r.last_at ? new Date(Date.parse(String(r.last_at))).toISOString() : null,
    })),
    encodings: new Map(
      ((t.data ?? []) as Array<Record<string, unknown>>).map((r) => [String(r.vehicle_id), { encoding: r.encoding as TireEncoding, encodingSource: r.encoding_source as TireEncodingSource }]),
    ),
  };
}
