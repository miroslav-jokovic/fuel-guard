import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllPaged, type DispatchBoardHos, type HosSeat } from "@silvicom/shared";

/**
 * samsara's read interface for every driver's remaining HOS clocks (DISPATCH-BOARD-PLAN DB3/DB4).
 *
 * `driver_hos_clocks` is layer=raw and sealed to this module (`check-table-access.mjs`), so the board
 * reads it through here. The table is keyed by SAMSARA's driver id with no foreign key (0450 says why),
 * so this resolves each row to our driver through `drivers.samsara_driver_id` — the same lookup
 * `syncHosCurrentStatus` makes — and returns clocks keyed by OUR driver id, which is what a board row has.
 *
 * Freshness is the caller's ruling (`freshHos` in `@silvicom/shared`), not this reader's: it returns what
 * is stored with its stamp, and `newestAt` for the board's "HOS as of …" header.
 *
 * Org-scoped on both reads — the service role bypasses RLS, so these filters are the tenant boundary.
 */
/*
 * Every read here pages (`fetchAllPaged`). Until 2026-12-01 they asked for `.limit(2000)`, but PostgREST
 * answers at most 1,000 rows (`max_rows`), and production's `driver_hos_clocks` holds 1,151 — every driver
 * Samsara ever had. So ~150 drivers, a different 150 each read (no order), had no HOS: the board showed
 * them without clocks, and the idle-text detector held trucks 646 and 662 as "No driver on the truck" while
 * Samsara had Reginald Jones and Tyler Edwards logged in (production, 2026-12-01 18:46 CT).
 */

type ClockRow = {
  samsara_driver_id: string;
  duty_status: string;
  drive_remaining_ms: number | string | null;
  shift_remaining_ms: number | string | null;
  cycle_remaining_ms: number | string | null;
  break_remaining_ms: number | string | null;
  fetched_at: string;
};

/** `bigint` arrives from PostgREST as a number below 2^53 and a string above; a clock is always below. */
const ms = (v: number | string | null): number | null => {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const clockOf = (r: ClockRow): DispatchBoardHos => ({
  status: r.duty_status,
  driveRemainingMs: ms(r.drive_remaining_ms),
  shiftRemainingMs: ms(r.shift_remaining_ms),
  cycleRemainingMs: ms(r.cycle_remaining_ms),
  breakRemainingMs: ms(r.break_remaining_ms),
  fetchedAt: r.fetched_at,
});

/** Samsara's driver id → ours, through `drivers.samsara_driver_id` (the table has no foreign key, 0450). */
async function ourDriverIds(admin: SupabaseClient, orgId: string): Promise<Map<string, string>> {
  const ds = await fetchAllPaged<{ id: string; samsara_driver_id: string }>((from, to) =>
    admin
      .from("drivers")
      .select("id, samsara_driver_id")
      .eq("org_id", orgId)
      .not("samsara_driver_id", "is", null)
      .order("id", { ascending: true })
      .range(from, to),
  );
  return new Map(ds.map((d) => [d.samsara_driver_id, d.id]));
}

export async function readHosClocks(
  admin: SupabaseClient,
  orgId: string,
): Promise<{ byDriverId: Map<string, DispatchBoardHos>; newestAt: string | null }> {
  const rows = await fetchAllPaged<ClockRow>((from, to) =>
    admin
      .from("driver_hos_clocks")
      .select("samsara_driver_id, duty_status, drive_remaining_ms, shift_remaining_ms, cycle_remaining_ms, break_remaining_ms, fetched_at")
      .eq("org_id", orgId)
      .order("samsara_driver_id", { ascending: true })
      .range(from, to),
  );
  const byDriverId = new Map<string, DispatchBoardHos>();
  if (rows.length === 0) return { byDriverId, newestAt: null };

  const ours = await ourDriverIds(admin, orgId);

  let newestAt: string | null = null;
  for (const r of rows) {
    if (!newestAt || r.fetched_at > newestAt) newestAt = r.fetched_at;
    const id = ours.get(r.samsara_driver_id);
    if (!id) continue;
    byDriverId.set(id, clockOf(r));
  }
  return { byDriverId, newestAt };
}

/**
 * Every driver's clocks WITH Samsara's two cycle fields (0767, O12), keyed by our driver id — for the dispatch
 * workers' RES-3 (`driver_hours`), which hands them to the hours model (D-DSW67). A reader of its own, not a wider
 * `readHosClocks`, because the board's row carries `DispatchBoardHos` to the browser and the cycle fields are not
 * the board's. The mapping is `clockOf`'s, so the two cannot read one row differently. Org-scoped on both reads.
 */
export async function readHosClocksWithCycle(
  admin: SupabaseClient,
  orgId: string,
): Promise<Map<string, DispatchBoardHos & { cycleTomorrowMs: number | null; cycleStartedAt: string | null }>> {
  const rows = await fetchAllPaged<ClockRow & { cycle_tomorrow_ms: number | string | null; cycle_started_at: string | null }>((from, to) =>
    admin
      .from("driver_hos_clocks")
      .select("samsara_driver_id, duty_status, drive_remaining_ms, shift_remaining_ms, cycle_remaining_ms, break_remaining_ms, fetched_at, cycle_tomorrow_ms, cycle_started_at")
      .eq("org_id", orgId)
      .order("samsara_driver_id", { ascending: true })
      .range(from, to),
  );
  const out = new Map<string, DispatchBoardHos & { cycleTomorrowMs: number | null; cycleStartedAt: string | null }>();
  if (rows.length === 0) return out;
  const ours = await ourDriverIds(admin, orgId);
  for (const r of rows) {
    const id = ours.get(r.samsara_driver_id);
    if (id) out.set(id, { ...clockOf(r), cycleTomorrowMs: ms(r.cycle_tomorrow_ms), cycleStartedAt: r.cycle_started_at });
  }
  return out;
}

/**
 * ONE driver's clocks, for the driver's own app (DF-12, S8b, D-DA8): their Samsara id from `drivers`, then their
 * one `driver_hos_clocks` row. `linked` false = no Samsara id, so the app says why there are no clocks rather than
 * showing none. Freshness is the caller's (`driverHosState`). Org-scoped on both reads.
 */
export async function readDriverHosClock(
  admin: SupabaseClient,
  orgId: string,
  driverId: string,
): Promise<{ linked: boolean; hos: DispatchBoardHos | null }> {
  const { data: d, error: dErr } = await admin
    .from("drivers")
    .select("samsara_driver_id")
    .eq("org_id", orgId)
    .eq("id", driverId)
    .maybeSingle();
  if (dErr) throw new Error(`driver read failed: ${dErr.message}`);
  const samsaraId = (d as { samsara_driver_id: string | null } | null)?.samsara_driver_id ?? null;
  if (!samsaraId) return { linked: false, hos: null };
  const { data: r, error } = await admin
    .from("driver_hos_clocks")
    .select("samsara_driver_id, duty_status, drive_remaining_ms, shift_remaining_ms, cycle_remaining_ms, break_remaining_ms, fetched_at")
    .eq("org_id", orgId)
    .eq("samsara_driver_id", samsaraId)
    .maybeSingle();
  if (error) throw new Error(`driver_hos_clocks read failed: ${error.message}`);
  const row = r as ClockRow | null;
  return { linked: true, hos: row ? clockOf(row) : null };
}

/**
 * Every HOS row with the truck Samsara says its driver is logged into, keyed by SAMSARA's ids — the
 * idle-text detector's "who is in this truck" (IDLE-TEXTS-PLAN D-IT4 check 8). `readHosClocks` above
 * answers per OUR driver for the board and drops the truck; this keeps it, and leaves the judging
 * (`hosOnTruck` in `@silvicom/shared`) to the caller. Org-scoped: the service role bypasses RLS.
 */
export async function readHosSeats(admin: SupabaseClient, orgId: string): Promise<HosSeat[]> {
  const rows = await fetchAllPaged<{ samsara_driver_id: string; samsara_vehicle_id: string | null; duty_status: string; fetched_at: string }>((from, to) =>
    admin
      .from("driver_hos_clocks")
      .select("samsara_driver_id, samsara_vehicle_id, duty_status, fetched_at")
      .eq("org_id", orgId)
      .order("samsara_driver_id", { ascending: true })
      .range(from, to),
  );
  return rows.map((r) => ({
    samsaraDriverId: r.samsara_driver_id,
    samsaraVehicleId: r.samsara_vehicle_id,
    dutyStatus: r.duty_status,
    fetchedAt: r.fetched_at,
  }));
}
