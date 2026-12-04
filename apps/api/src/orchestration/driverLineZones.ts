// src/orchestration/ — where a driver is, for the one quiet-hours rule (OPERATIONS-ORCHESTRATOR-PLAN D-ORC74,
// ORC-CN0). Composed from each owner's exported read — which truck the driver is on from roster, where that truck
// is from samsara — so no table is named here, and messaging receives the answer as a function (lint:boundaries).
import type { SupabaseClient } from "@supabase/supabase-js";
import { smsZonesFor, stateFromFormattedLocation } from "@silvicom/shared";
import { readFleetIdentities } from "../modules/roster/index.js";
import { readVehiclePositions } from "../modules/samsara/index.js";

/**
 * A truck position older than this does not say where its driver is. A day, because a driver covers at most about
 * one time zone a day and the 9–20 window keeps an hour of margin at each end (`smsQuietHours.ts`); older than
 * that, the truck may be parked at a yard while the driver is home elsewhere.
 */
export const ZONE_POSITION_MAX_AGE_MS = 24 * 60 * 60_000;

/**
 * The time zones a driver may be in now: those of the state each truck they sit on (either seat of a team) last
 * reported, within a day. `[]` when the driver is unknown, has no truck, or no truck reported — and `[]` is the
 * all-US strict window to `canSendSmsInZones`, never "send". A read error is `[]` too, for the same reason: the
 * question "is it a civil hour for this person" has no safe default other than "civil for everybody".
 */
export async function driverLineZones(admin: SupabaseClient, orgId: string, driverId: string | null, now: Date = new Date()): Promise<string[]> {
  if (!driverId) return [];
  try {
    const { byVehicleId } = await readFleetIdentities(admin, orgId);
    const trucks = new Set([...byVehicleId.values()].filter((v) => v.driver?.id === driverId || v.coDriver?.id === driverId).map((v) => v.vehicleId));
    if (trucks.size === 0) return [];
    const { rows } = await readVehiclePositions(admin, orgId);
    const zones = new Set<string>();
    for (const p of rows) {
      if (!trucks.has(p.vehicle_id) || now.getTime() - Date.parse(p.sampled_at) > ZONE_POSITION_MAX_AGE_MS) continue;
      const here = smsZonesFor(stateFromFormattedLocation(p.formatted_location));
      // One truck whose place cannot be read makes the whole answer unknown: a union that skipped it would be
      // looser than the truth, and looser is the direction a quiet-hours rule may not err in.
      if (here.length === 0) return [];
      here.forEach((z) => zones.add(z));
    }
    return [...zones];
  } catch (e) {
    console.error(`[driver-line] zone read failed org=${orgId} — strict window: ${e instanceof Error ? e.message : e}`);
    return [];
  }
}
