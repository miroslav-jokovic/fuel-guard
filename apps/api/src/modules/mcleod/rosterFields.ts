import type { TmsDriverInput, TmsVehicleInput, TmsTrailerInput } from "@silvicom/shared";
import { deriveFullName, deriveVehicleStatus } from "@silvicom/shared";

/**
 * What the McLeod sync is allowed to write to a row it owns, and nothing else (M4).
 *
 * `CODEBASE-IMPACT-ANALYSIS.md §5` states the rule this file implements: **the sync writes a fixed
 * allowlist of columns, never a row.** Twelve services write to these three tables, and several own
 * columns that are LEARNED rather than recorded — `tank_capacity_gal` and the sensor-reliability
 * estimates come out of real fill history (`scoring/learnVehicle`), trailer `assigned_vehicle_id` and
 * `pairing_confidence` are inferred from telemetry (`reeferPairing`), the whole 20-column idle
 * envelope is derived. McLeod offers a static spec field for some of those and it is worse than what
 * the product computes. So the allowlist is expressed here as data, and a column added to `drivers` in
 * six months is excluded by default rather than included by accident.
 *
 * ── NEVER WRITE A NULL OVER A GOOD VALUE ────────────────────────────────────────────────────────
 * Every builder below omits a field McLeod did not supply, rather than setting it null. This is not
 * fussiness: McLeod's coverage is uneven — 175 of 190 tractors carry a plate, 209 of 235 trailers a
 * plate state — so a blind full-row write would erase perfectly good data on every sweep for the rows
 * where the carrier simply has not filled a field in. `samsaraDriverSync` learned the same rule the
 * hard way ("a null in one response must never wipe a good stored value").
 *
 * Status and termination are deliberately ABSENT from the DRIVER and TRAILER builders. Retiring a
 * person is M6, it has retention consequences (`drivers.termination_date` starts the clock and the
 * evidence tables are append-only), and it needs the mass-deactivation guard that M6 brings with it.
 *
 * The VEHICLE builder gained `status` on 2026-09-22 (E0) and the distinction is the retention clock,
 * not a change of heart: a tractor's lifecycle state starts no clock and holds no evidence, and
 * leaving it unwritten meant a truck in the shop and a reserved unit number were both stored as a
 * running truck. Retirement still does NOT happen here — `rosterRetire.ts` owns taking a truck out,
 * with its own bad-fetch cap and its own telematics guard.
 */

/** Fields McLeod owns on a driver row it has claimed. Phone is NOT here — see below. */
export function driverPatch(r: TmsDriverInput): Record<string, unknown> {
  const p: Record<string, unknown> = {};
  const set = (k: string, v: unknown) => {
    if (v !== null && v !== undefined && v !== "") p[k] = v;
  };

  // McLeod stores the surname in `name` and the given name separately, so the display name is
  // COMPOSED here and never parsed. Only written when a surname actually arrived — `full_name` is NOT
  // NULL, and half a name is worse than a stale one.
  const full = deriveFullName({
    first_name: r.first_name ?? null,
    middle_name: r.middle_name ?? null,
    last_name: r.last_name ?? null,
  });
  if (r.last_name && full) set("full_name", full);
  set("first_name", r.first_name);
  set("middle_name", r.middle_name);
  set("last_name", r.last_name);

  // The licence and medical card are the reason this milestone exists. D6 made the Samsara sync write
  // `cdl_number` ONLY when empty, because for telematics the licence is a convenience field and a
  // hand-corrected value must not be reverted. McLeod is the carrier's system of record for driver
  // qualification: these are the values their safety department maintains and would defend in an
  // audit, and they are refreshed on every sweep. The office's escape hatch is unchanged — editing an
  // identity field claims the row to 'manual' (resolveDriverUpdate), after which nothing here runs.
  set("cdl_number", r.cdl_number);
  set("cdl_state", r.cdl_state);
  set("cdl_expires_at", r.cdl_expires_at);
  set("medical_card_expires_at", r.medical_card_expires_at);

  set("hire_date", r.hire_date);
  set("date_of_birth", r.date_of_birth);
  // The carrier keeps this in McLeod's `name_of_spouse` column; the agent knows that and validates it,
  // so by the time it arrives it is either a usable address or absent. Writing it records that McLeod
  // wrote it (0724, D-ORC114); an address the office typed is held back by `applyOutcome`, both
  // columns together, so the sweep fills an empty email and never overwrites a typed one.
  set("email", r.email);
  if (p.email) p.email_source = "mcleod";
  set("address_line1", r.address_line1);
  set("city", r.city);
  set("state", r.state);
  set("postal_code", r.postal_code);

  // `phone` is absent on purpose and must stay absent. McLeod holds no phone number for ANY of its
  // 1,463 driver rows, and `samsaraDriverSync` is the only writer of the 164 Silvicom 360 has. SMS
  // consent, driver-app invitations and messaging all depend on them.
  return p;
}

export function vehiclePatch(r: TmsVehicleInput): Record<string, unknown> {
  const p: Record<string, unknown> = {};
  const set = (k: string, v: unknown) => {
    if (v !== null && v !== undefined && v !== "") p[k] = v;
  };
  set("vin", r.vin);
  set("make", r.make);
  set("model", r.model);
  set("year", r.year);
  set("plate", r.plate);
  set("plate_state", r.plate_state);
  set("registration_expires_at", r.registration_expires_at);

  // McLeod's `inspection_date` is the date the annual inspection was PERFORMED — 175 of 175 in the
  // past, the exact opposite of every driver date on the same row — while Silvicom 360's column is an
  // EXPIRY. The derivation is §396.17's annual interval, done here rather than in the agent so the
  // raw observation crosses the wire unchanged and this assumption stays visible and reviewable.
  if (r.annual_inspection_performed_at) {
    const d = new Date(`${r.annual_inspection_performed_at}T00:00:00Z`);
    if (!Number.isNaN(d.getTime())) {
      d.setUTCFullYear(d.getUTCFullYear() + 1);
      set("dot_annual_inspection_expires_at", d.toISOString().slice(0, 10));
    }
  }

  set("purchased_at", r.purchased_at);

  /**
   * ── THE ONE FIELD THIS BUILDER WRITES UNCONDITIONALLY, AND WHY ──────────────────────────────────
   * Every other line above omits a value McLeod did not supply, because McLeod's coverage is uneven
   * and a blind write would erase good data. `status` is the exception on purpose: it is not a field
   * the carrier fills in, it is DERIVED from fields it does (`deriveVehicleStatus`), so there is no
   * "McLeod did not supply it" case to protect — the derivation always has an answer.
   *
   * This is E0, and it exists because the pre-implementation audit found the sweep had no path to a
   * status at all (§4a G1): `vehiclePatch` never wrote the column and `rosterIngest` hardcoded
   * `"active"` on INSERT only, so a truck moving into the shop, a reserved unit number becoming a
   * real truck, and a retired row McLeod still carries as active were all silent no-ops. Measured
   * against McLeod 2026-09-22: 12 trucks are in the shop right now and 12 currently-retired rows are
   * in the active sweep.
   *
   * Un-retiring is the intended direction, not an accident of it. D-FC0: membership in the roster is
   * McLeod's decision, and a row it reports as active is active — the owner's example was unit 552,
   * retired here while a driver ran it. Rows the office owns never reach this patch at all; the
   * `CLAIMABLE` check in `applyOutcome` drops them before it is applied.
   */
  p.status = deriveVehicleStatus(r);

  // `tank_capacity_gal` is NOT here. It is NOT NULL, it drives fuel detection, and `learnVehicle`
  // refines it from observed fills. McLeod's `tractor.fuel_capacity` is a static spec number, and
  // overwriting a learned capacity with it would silently degrade every fuel anomaly on that truck.
  // Same reasoning excludes the idle envelope and `odometer_offset`.
  return p;
}

export function trailerPatch(r: TmsTrailerInput): Record<string, unknown> {
  const p: Record<string, unknown> = {};
  const set = (k: string, v: unknown) => {
    if (v !== null && v !== undefined && v !== "") p[k] = v;
  };
  set("vin", r.vin);
  set("make", r.make);
  set("year", r.year);
  set("plate", r.plate);
  set("plate_state", r.plate_state);
  // A boolean is written even when false: `is_reefer` defaults to false and McLeod's trailer_type is
  // authoritative in both directions, so `set`'s null-skip would wrongly pin a mis-flagged trailer.
  if (typeof r.is_reefer === "boolean") p.is_reefer = r.is_reefer;

  set("purchased_at", r.purchased_at);
  set("axle_count", r.axle_count);

  // Identical derivation to the tractor's, and for the identical reason: measured 2026-08-24,
  // `trailer.inspection_date` is populated on 228 of 235 and 228 of those are in the PAST, so it
  // records when the annual was performed while Silvicom 360's column is an expiry. §396.17's interval
  // is applied here rather than in the agent so the raw observation crosses the wire unchanged.
  if (r.annual_inspection_performed_at) {
    const d = new Date(`${r.annual_inspection_performed_at}T00:00:00Z`);
    if (!Number.isNaN(d.getTime())) {
      d.setUTCFullYear(d.getUTCFullYear() + 1);
      set("dot_annual_inspection_expires_at", d.toISOString().slice(0, 10));
    }
  }

  // `registration_expires_at` is absent and stays absent: McLeod's `tag_expire_date` is populated on
  // ZERO of 235 active trailers. The tractor path writes it because there the column has 175 values.

  // `status`, unconditionally, for E0's reason (see `vehiclePatch`): until 2026-09-22 this builder
  // never wrote it, so a trailer McLeod carries as active and we had retired stayed retired through
  // every sweep — trailer 532167, 17 settled movements in 60 days, is in exactly that state (E5).
  // Always `active` rather than derived, and that is measured, not skipped: trailers have no
  // reservation shape (every `'A'` row without a purchase date is a fixture or carries a model year)
  // and McLeod's `trailer_status = 'S'` is not a shop — all 39 such trailers are moving. A trailer
  // in the active sweep is a trailer in service. Office-owned rows never reach this patch
  // (`CLAIMABLE` in `applyOutcome`), and the hand-edit question is the vehicles' Q-7.
  p.status = "active";

  // `unit_number` is NOT written. Silvicom 360 prefixes reefers with `R` and McLeod does not; the ingest
  // normalises for MATCHING and leaves the stored value alone, because renaming ~46 trailers is a
  // user-visible decision for a human (D-MR11). `assigned_vehicle_id`, `pairing_source` and
  // `pairing_confidence` are excluded for a stronger reason: reeferPairing INFERS them from telemetry,
  // and McLeod's `tractor_id`/`is_hooked` are dispatch's intent — a measured answer beats a planned one.
  return p;
}
