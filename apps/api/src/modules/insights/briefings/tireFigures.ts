import type { SupabaseClient } from "@supabase/supabase-js";
import { briefingTiresView, dayRangeInstants, type BriefingPeriod, type BriefingTireWarning, type BriefingTiresView } from "@silvicom/shared";
import { orgTimezone } from "../../org/index.js";
import { readSamsaraSubjects, type SamsaraSubjects, type SubjectDriver } from "../../roster/index.js";
import { listTireWarnings, type StoredWarning } from "../../samsara/index.js";

/**
 * The briefing's tire list (ORC-R1 detail, 2026-12-04): which trucks and trailers had a tire warning on the
 * briefing's days, and who was driving them.
 *
 * The warnings are the desk's own rows (`listTireWarnings` over `samsara_warnings`: the truck's TPMS alert,
 * trigger 1043, and the trailer's ATIS lamp episodes), and the names are the roster's answer to "who holds
 * this unit" (`readSamsaraSubjects`) — the same read the Follow-ups desk draws its lines with, so the email
 * and the desk name the same truck and driver.
 *
 *  · A truck alert names its driver from Samsara's driver on the incident; failing that, the truck's
 *    assigned driver — the person who would be called.
 *  · A trailer has no driver of its own: its truck is the one it was with when the lamp came on — found
 *    from GPS at that moment and recorded on the episode by the collector (Q-BD1, atisHauler.ts) — and
 *    the driver is that truck's. Never the trailer's five-day pairing (`trailers.assigned_vehicle_id`):
 *    measured 2026-12-04 it named the wrong truck for 11 of 88 lamps, the moment's GPS for none of the
 *    75 McLeod could check. No truck recorded (not yet looked up, or none was with it) is "not known".
 *  · A shared yard or shop login is never named as the driver (0667, Q-WD17): it reaches nobody.
 *
 * The window is the briefing's days on the carrier's own clock (`dayRangeInstants`), the same instants the
 * Idling page's day uses. ORG-SCOPED: every read filters `org_id`.
 */
export async function readBriefingTires(admin: SupabaseClient, orgId: string, period: Pick<BriefingPeriod, "from" | "to">, now: Date): Promise<BriefingTiresView> {
  const zone = await orgTimezone(admin, orgId);
  const { start, endExclusive } = dayRangeInstants(period.from, period.to, zone);
  const warnings = await listTireWarnings(admin, orgId, start, endExclusive);
  const ids = (pick: (w: StoredWarning) => string | null) => warnings.map(pick).filter((x): x is string => !!x);
  const subjects = await readSamsaraSubjects(admin, orgId, {
    vehicleSamsaraIds: ids((w) => w.vehicleSamsaraId),
    trailerSamsaraIds: ids((w) => (w.source === "atis" ? w.trailerSamsaraId : null)),
    driverSamsaraIds: ids((w) => w.driverSamsaraId),
  });
  const named = warnings.map((w) => tireWarningOf(w, subjects)).filter((w): w is BriefingTireWarning => w !== null);
  return briefingTiresView(named, { fromIso: start, toIso: endExclusive, nowMs: now.getTime() });
}

const person = (d: SubjectDriver | undefined): string | null => (d && !d.sharedLogin ? d.name : null);

/** One warning, named. Null for a warning about no unit at all (nothing to list it under). */
export function tireWarningOf(w: StoredWarning, s: SamsaraSubjects): BriefingTireWarning | null {
  const base = { happenedAt: w.happenedAt, endedAt: w.endedAt, stillActive: w.stillActive };
  if (w.source === "atis") {
    if (!w.trailerSamsaraId) return null;
    const trailer = s.trailersBySamsaraId.get(w.trailerSamsaraId);
    const truck = w.vehicleSamsaraId ? s.trucksBySamsaraId.get(w.vehicleSamsaraId) : undefined;
    return {
      ...base,
      kind: "trailer",
      unitKey: w.trailerSamsaraId,
      // A trailer Samsara knows and the roster does not is still a leaking tire: say so, do not drop it.
      unit: trailer?.unitNumber ?? w.unitName ?? "Trailer not in the roster",
      truck: truck?.unitNumber ?? null,
      driver: person(truck?.driverId ? s.driversById.get(truck.driverId) : undefined),
    };
  }
  if (!w.vehicleSamsaraId) return null;
  const truck = s.trucksBySamsaraId.get(w.vehicleSamsaraId);
  const onIncident = w.driverSamsaraId ? s.driversBySamsaraId.get(w.driverSamsaraId) : undefined;
  const assigned = truck?.driverId ? s.driversById.get(truck.driverId) : undefined;
  return {
    ...base,
    kind: "truck",
    unitKey: w.vehicleSamsaraId,
    unit: truck?.unitNumber ?? w.unitName ?? "Truck not in the roster",
    truck: null,
    driver: person(onIncident) ?? (onIncident ? null : w.driverName) ?? person(assigned),
  };
}
