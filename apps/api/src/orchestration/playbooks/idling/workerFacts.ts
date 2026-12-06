// The idling worker's extra facts for one turn (ORC-I1 part 4; the five read-tool gaps of
// orchestrator-log/2026-12-04-orc-i1-read-tools.md), composed from each owner's exported reader — no table is named
// here (P1.8):
//   · fuel level        → roster's `readFleetIdentities` (`vehicles.samsara_fuel_*`, what the dispatch board shows)
//   · optimized idle    → idle's `readIdleTrucks` (`vehicles.has_optimized_idle`, 0048)
//   · trailer type      → loads' `readTruckLoadPlans` (the current load's trailer) → roster's `getEquipmentIdentity`
//   · consent per channel → messaging's `readDriverContactConsents` (CN0, 0713)
//   · 30-day history    → idle's `readPastIdleStops`, summarised by shared `idleHistoryFacts`
//   · driver's first name → roster's `readFleetIdentities` (the seat whose driver is the run's): its display name is
//                           first_name then last_name, so its first word is the first name (`callFirstName`)
//
// Called once per worker turn by the engine's turn hook (W1), never on the minute tick: only a run the rails do not
// hold wakes the worker (D-ORC68), and these are five reads. A read that fails leaves ITS fact unknown and the rest
// stand — the gate never reads these, and the prompt says unknown is never a reason (D-ORC69). Consent here is what
// the worker is told; whether a message may go is still the send path's own check (`notify_driver`), never this.
import type { SupabaseClient } from "@supabase/supabase-js";
import { IDLE_HISTORY_DAYS, idleHistoryFacts, type IdlingWorkerFacts } from "@silvicom/shared";
import { readPastIdleStops, readIdleTrucks } from "../../../modules/idle/index.js";
import { readTruckLoadPlans } from "../../../modules/loads/index.js";
import { readDriverContactConsents } from "../../../modules/messaging/index.js";
import { getEquipmentIdentity, readFleetIdentities, UNNAMED_DRIVER, type FleetIdentity } from "../../../modules/roster/index.js";

export interface WorkerFactsSubject {
  vehicleId: string;
  driverId: string | null;
  /** The stop's `idle_since`: excluded from its own history. */
  idleSince: string;
  at: { lat: number; lng: number };
}

/** The truck's seat (driver or co-driver) held by the run's driver; none when the roster pairs someone else. */
function seatOf(t: FleetIdentity | undefined, driverId: string | null) {
  if (!t || !driverId) return null;
  return [t.driver, t.coDriver].find((d) => d?.id === driverId) ?? null;
}

/**
 * The name a call greets the driver by: the first word of the roster's display name, in title case — most production
 * names are stored in capitals (2026-12-06), and the voice reads them as written. Null for no name or the roster's
 * placeholder: the call's input then refuses the call, never a guess. Production 2026-12-06: all 187 drivers on a
 * truck have a first name.
 */
export function callFirstName(displayName: string | null | undefined): string | null {
  if (!displayName || displayName === UNNAMED_DRIVER) return null;
  const first = displayName.trim().split(/\s+/)[0] ?? "";
  if (!first) return null;
  return first.toLowerCase().replace(/(^|[-'])(\p{L})/gu, (_m, sep: string, ch: string) => sep + ch.toUpperCase()).slice(0, 60);
}

async function settled<T>(what: string, orgId: string, read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (e) {
    console.error(`[idling-worker] ${what} unknown for org ${orgId}:`, e instanceof Error ? e.message : e);
    return null;
  }
}

export async function gatherIdlingWorkerFacts(admin: SupabaseClient, orgId: string, s: WorkerFactsSubject, now: Date): Promise<IdlingWorkerFacts> {
  const since = new Date(now.getTime() - IDLE_HISTORY_DAYS * 86_400_000).toISOString();
  const [fleet, trucks, plans, consents, past] = await Promise.all([
    settled("fuel level", orgId, () => readFleetIdentities(admin, orgId)),
    settled("optimized idle", orgId, () => readIdleTrucks(admin, orgId, [s.vehicleId])),
    settled("trailer", orgId, () => readTruckLoadPlans(admin, orgId)),
    s.driverId ? settled("consent", orgId, () => readDriverContactConsents(admin, orgId, [s.driverId!])) : Promise.resolve(null),
    settled("idle history", orgId, () => readPastIdleStops(admin, orgId, { vehicleId: s.vehicleId, driverId: s.driverId }, since)),
  ]);
  const trailerId = plans?.byVehicleId.get(s.vehicleId)?.currentTrailerId ?? null;
  const trailerRow = trailerId ? await settled("trailer", orgId, () => getEquipmentIdentity(admin, orgId, "trailer", trailerId)) : null;
  const trailer = trailerRow && !("error" in trailerRow) ? { type: trailerRow.trailerType, isReefer: trailerRow.isReefer } : null;
  const consent = s.driverId ? consents?.get(s.driverId) : undefined;
  return {
    gatheredAt: now.toISOString(),
    fuel: fleet?.byVehicleId.get(s.vehicleId)?.fuel ?? null,
    hasOptimizedIdle: trucks?.get(s.vehicleId)?.hasOptimizedIdle ?? null,
    trailer,
    consent: consent ? { texts: consent.texts, calls: consent.calls } : null,
    history: past ? idleHistoryFacts(past.stops, s) : null,
    driverFirstName: callFirstName(seatOf(fleet?.byVehicleId.get(s.vehicleId), s.driverId)?.name),
  };
}
