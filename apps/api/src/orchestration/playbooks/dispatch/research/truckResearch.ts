/**
 * The read halves of RES-1 `truck_state`, RES-3 `driver_hours`, RES-6 `unit_shop` and RES-7 `booked_state`, for the
 * whole fleet in one pass (DISPATCH-WORKERS-PLAN §5.2, §5.7 flow C: "RES-1 … RES-7 for the fleet (the board is one
 * read)"). Each unit's answer is its shared pure half (`packages/shared/src/dispatch/research/`); this file only
 * reads and hands rows over.
 *
 * ── WHAT IT READS, AND THROUGH WHOM ──────────────────────────────────────────────────────────────
 * - The dispatch board's rows (`readBoardRows`, livemap): position, free place and time, miles left, the next load,
 *   the shop warnings and in-shop status, the seated drivers. One composition, so a worker and a dispatcher read
 *   one answer about each truck.
 * - Every driver's clocks with 0767's cycle fields (`readHosClocksWithCycle`, samsara) and the seated drivers'
 *   duty periods over `DUTY_PERIOD_DAYS` (`readDutySegments`, samsara, M28).
 * - Which trucks and trailers FleetPal knows (`readMatchedUnitIds`, fleetpal).
 * - When the McLeod connector last posted anything (`getTmsIntegrationStatus`, mcleod — `touchLastSynced` stamps it
 *   from every TMS route, which is the positive sign D-DSW100 asks for).
 *
 * It lives in orchestration by D-DSW86 (board ruling, 2026-12-11): it reads five modules. It is not listed in
 * `opsPlaybooks` (D-DSW96).
 *
 * ── A FAILED READ IS THAT UNIT'S UNKNOWN, NOT THE RUN'S FAILURE ──────────────────────────────────
 * Only the board read is required: without it there is no list of trucks, and the answer is unknown as a whole.
 * Any other read that fails makes its own unit unknown on every truck, with the reason, and the rest stand
 * (D-DSW18, D-DSW81 "one outage does not blank everything").
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  bookedState,
  driverHours,
  dutyPeriodsFrom,
  truckState,
  unitShop,
  unknownAnswer,
  type BookedState,
  type DriverClockRow,
  type DriverHoursSeat,
  type HosDriverFacts,
  type TruckState,
  type UnitAnswer,
  type UnitShop,
} from "@silvicom/shared";
import { readMatchedUnitIds } from "../../../../modules/fleetpal/index.js";
import { readBoardRows } from "../../../../modules/livemap/index.js";
import { getTmsIntegrationStatus } from "../../../../modules/mcleod/index.js";
import { readDutySegments, readHosClocksWithCycle, type DutySegmentRead } from "../../../../modules/samsara/index.js";

/**
 * How long the McLeod mirror may be quiet and still count as current. **Not measured yet (U46)**, so it is null and
 * RES-7 answers unknown on every truck (board ruling on RSCH Q2, 2026-12-11). PLAT's R1 records the mirror's quiet
 * stretches on staging; the measured figure replaces this null, and nothing else changes.
 */
export const MIRROR_QUIET_WINDOW_MS: number | null = null;

export interface TruckResearch {
  vehicleId: string;
  unitNumber: string;
  truckState: UnitAnswer<TruckState>;
  driverHours: UnitAnswer<HosDriverFacts[]>;
  unitShop: UnitAnswer<UnitShop>;
  bookedState: UnitAnswer<BookedState>;
}

const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export async function readFleetResearch(admin: SupabaseClient, orgId: string, now: Date): Promise<UnitAnswer<TruckResearch[]>> {
  let rows: Awaited<ReturnType<typeof readBoardRows>>["rows"];
  try {
    rows = (await readBoardRows(admin, orgId, now)).rows;
  } catch (e) {
    return unknownAnswer(`the dispatch board's rows could not be read: ${why(e)}`.slice(0, 300));
  }
  const seatIds = rows.flatMap((r) => [r.driver?.id, r.coDriver?.id]).filter((id): id is string => !!id);
  const [clocks, periods, matched, mirror] = await Promise.allSettled([
    readHosClocksWithCycle(admin, orgId),
    readDutySegments(admin, orgId, seatIds, dutyPeriodsFrom(now), now.toISOString()),
    readMatchedUnitIds(admin, orgId),
    getTmsIntegrationStatus(admin, orgId, "mcleod"),
  ]);

  const periodsOf = new Map<string, DutySegmentRead[]>();
  if (periods.status === "fulfilled") for (const p of periods.value) periodsOf.set(p.driverId, [...(periodsOf.get(p.driverId) ?? []), p]);
  const seat = (driverId: string): DriverHoursSeat => ({
    driverId,
    clock: clocks.status === "fulfilled" ? ((clocks.value.get(driverId) as DriverClockRow | undefined) ?? null) : null,
    periods: periods.status === "fulfilled" ? { ok: true, rows: periodsOf.get(driverId) ?? [] } : { ok: false, error: why(periods.reason) },
  });

  return rows.map((row) => {
    const seats = [row.driver, row.coDriver].filter((d): d is { id: string; name: string } => !!d).map((d) => seat(d.id));
    return {
      vehicleId: row.vehicleId,
      unitNumber: row.unitNumber,
      truckState: truckState(row, now),
      driverHours:
        clocks.status === "rejected"
          ? unknownAnswer(`the HOS clocks could not be read: ${why(clocks.reason)}`.slice(0, 300))
          : driverHours({ unitNumber: row.unitNumber, seats }, now),
      unitShop:
        matched.status === "rejected"
          ? unknownAnswer(`FleetPal's unit matches could not be read: ${why(matched.reason)}`.slice(0, 300))
          : unitShop({
              row,
              truckMatched: matched.value.vehicleIds.has(row.vehicleId),
              trailerMatched: row.trailerId != null && matched.value.trailerIds.has(row.trailerId),
            }),
      bookedState:
        mirror.status === "rejected"
          ? unknownAnswer(`the McLeod mirror's last posting could not be read: ${why(mirror.reason)}`.slice(0, 300))
          : bookedState({ row, mirrorPostedAt: mirror.value.lastSyncedAt, quietWindowMs: MIRROR_QUIET_WINDOW_MS }, now),
    };
  });
}
