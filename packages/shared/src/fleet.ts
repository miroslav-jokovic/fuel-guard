import { z } from "zod";
import { recordId } from "./recordId.js";
import {
  FUEL_TYPES,
  VEHICLE_STATUSES,
  DRIVER_STATUSES,
  MPG_FUEL_TYPES,
  APU_TYPES,
} from "./constants.js";
import type { FuelType, VehicleStatus, DriverStatus, ApuType } from "./constants.js";
import type { DriverEmailSource } from "./driverEmail.js";
import { OWNERSHIP_TYPES, type OwnershipType } from "./equipmentFileCatalogue.js";
import type { TruckPmVerdict } from "./maintenanceDue.js";

// ── Vehicle ───────────────────────────────────────────────────────────────────

/** Empty strings from form inputs become undefined so optional fields validate cleanly. */
const optionalText = z.preprocess(
  (v) => (v === "" || v == null ? undefined : v),
  z.string().trim().min(1).optional(),
);

export const vehicleInputSchema = z
  .object({
    unit_number: z.string().trim().min(1, "Unit number is required").max(50),
    make: optionalText,
    model: optionalText,
    year: z.preprocess(
      (v) => (v === "" || v == null ? undefined : v),
      z.coerce.number().int().min(1900).max(2100).optional(),
    ),
    plate: optionalText,
    vin: optionalText,
    fuel_type: z.enum(FUEL_TYPES),
    tank_capacity_gal: z.coerce.number().nonnegative("Tank capacity must be ≥ 0"),
    baseline_mpg: z.preprocess(
      (v) => (v === "" || v == null ? undefined : v),
      z.coerce.number().positive().optional(),
    ),
    current_odometer: z.coerce.number().nonnegative().default(0),
    /**
     * Who holds the unit (0099/0100, UNIT-FILES-PLAN D-UF11): decides whether the file asks for a title
     * (owned) or a lease (leased, owner-operator). Written here for the first time at UF5 — the column
     * had never been written (null on every row, 2026-10-19). "" from the select means unknown, stored
     * as null; while it is null the file holds both items as "set ownership to check" rather than
     * counting either as missing.
     */
    ownership_type: z.preprocess((v) => (v === "" || v == null ? null : v), z.enum(OWNERSHIP_TYPES).nullable().default(null)),
    status: z.enum(VEHICLE_STATUSES).default("active"),
    assigned_driver_id: z.preprocess(
      (v) => (v === "" || v == null ? undefined : v),
      recordId().optional(),
    ),
    samsara_vehicle_id: optionalText, // maps this vehicle to its Samsara telematics id
    // Does the truck have an APU / optimized-idle option (auxiliary power unit, battery HVAC, shore power)?
    // MANUAL source of truth for the idle "avoidable" logic — telematics can't reliably detect an APU (it's a
    // separate engine off the J1939 bus), so an admin sets it. Tri-state: null = unknown/unset. Always present
    // (never omitted) so selecting "Unknown" explicitly clears the stored value.
    has_apu: z.preprocess(
      (v) => (v === "" || v == null ? null : v === "true" || v === true ? true : false),
      z.boolean().nullable().default(null),
    ),
    // Richer idle-reduction equipment (refines has_apu). Free text in DB, enum here. null = unknown/unset.
    apu_type: z.preprocess(
      (v) => (v === "" || v == null ? null : v),
      z.enum(APU_TYPES).nullable().default(null),
    ),
    // OEM optimized idle (e.g. Freightliner Cascadia): the engine auto start/stops for cab climate/battery.
    // DISTINCT from an APU — the engine cycling here is the OEM feature working, not driver waste. Tri-state:
    // null = unknown/unset. Kept separate so the idle score can treat it fairly (not as avoidable waste).
    has_optimized_idle: z.preprocess(
      (v) => (v === "" || v == null ? null : v === "true" || v === true ? true : false),
      z.boolean().nullable().default(null),
    ),
  })
  // Diesel/gasoline vehicles must have a positive tank capacity (the engine uses it for fill-up checks).
  // Baseline MPG is optional here — the VehiclesPage surfaces missing MPG as a "setup needed" warning.
  .refine((d) => !MPG_FUEL_TYPES.includes(d.fuel_type) || d.tank_capacity_gal > 0, {
    message: "Tank capacity must be greater than 0 for fuel vehicles",
    path: ["tank_capacity_gal"],
  });

export type VehicleInput = z.infer<typeof vehicleInputSchema>;

/**
 * Derive has_apu (ENGINE-OFF capable at rest) from the idle-reduction equipment type, so the two can never
 * contradict. Any real device (diesel APU / battery HVAC / fuel heater / shore power) -> true; "none" -> false;
 * null/undefined (unknown/unset) -> null. Single source that maps equipment -> the avoidable-idle flag.
 */
export function deriveHasApu(apuType: ApuType | null | undefined): boolean | null {
  if (apuType == null) return null;
  return apuType !== "none";
}

export interface Vehicle {
  id: string;
  org_id: string;
  unit_number: string;
  make: string | null;
  model: string | null;
  year: number | null;
  plate: string | null;
  vin: string | null;
  fuel_type: FuelType;
  tank_capacity_gal: number;
  baseline_mpg: number | null;
  current_odometer: number;
  status: VehicleStatus;
  /** D-UF11; null = unknown, and the file says so rather than calling a title missing. */
  ownership_type?: OwnershipType | null;
  assigned_driver_id: string | null;
  samsara_vehicle_id: string | null;
  samsara_fuel_percent: number | null;
  samsara_fuel_at: string | null;
  /** Stamped by the identity sync when the mapped Samsara vehicle no longer exists (likely replaced);
   *  cleared if it reappears. Surfaces a "retire?" prompt — never auto-retires (0184). */
  samsara_missing_since?: string | null;
  /** `dbo.tractor.id` once the McLeod roster sweep has matched this truck; null until then. */
  mcleod_tractor_id?: string | null;
  /** Who owns this row's identity (`samsara`, `mcleod`, `efs`, `manual`). With `mcleod_tractor_id` it
   *  decides whether the office may edit `status` at all — `isStatusFromTms` (Q-7). Optional on the
   *  wire for the same reason as the driver's: the column is NOT NULL, not every read selects it. */
  identity_source?: string;
  /** The TMS reports the truck is being wound down — sold and awaiting pickup, or retiring (McLeod
   *  `tractor_status = 'I'`, 0462, D-DB11). A fact, never membership: `status` stays `active` until
   *  McLeod deactivates it. Null = not reported yet. Optional for the same reason as `identity_source`. */
  winding_down?: boolean | null;
  /** The truck's McLeod home fleet code (`tractor.fleet_id`, 0450), verbatim; null until the roster
   *  sweep writes it. Fleet '1' is the Unassigned pool the dispatch board leaves out (Q-DB2,
   *  `isUnassignedPool`). Optional for the same reason as `winding_down`. */
  mcleod_fleet_code?: string | null;
  /** The second driver of a team truck, placed by the Samsara seat sync (0475); null = solo. Optional
   *  because not every read selects it — and a read that does not, counts no teammate. */
  co_driver_id?: string | null;
  /** Manual source of truth: is the truck ENGINE-OFF capable at rest (real APU / battery HVAC / shore power)? null = unknown/unset. */
  has_apu?: boolean | null;
  /** Idle-reduction equipment detail (refines has_apu). null = unknown/unset. */
  apu_type?: ApuType | null;
  /** Manual source of truth: does the truck have OEM optimized idle (e.g. Freightliner Cascadia)? Distinct from has_apu. null = unknown/unset. */
  has_optimized_idle?: boolean | null;
  /** Learned from engine-state park sessions (cross-check vs has_apu). */
  idle_capability?: "apu" | "ecu_optimized" | "continuous_only" | "unknown" | null;
  /** Learned/overridden odometer calibration (dash − Samsara), applied before the mismatch check. */
  odometer_offset?: number;
  odometer_offset_source?: "auto" | "manual";
  /** Provenance of tank_capacity_gal: 'manual' = human-entered, 'auto' = self-healed from the
   *  sensor-measured capacity (WP-CAP decideCapacityAutoFix; every correction audit-logged). */
  tank_capacity_source?: "auto" | "manual" | null;
  /** CARGO tank capacity for straight trucks/bobtails (H-C2) — distinct from tank_capacity_gal (FUEL). */
  cargo_capacity_gal?: number | null;
  cargo_compartments?: Array<{ index: number; capacityGal: number }> | null;
  created_at: string;
  updated_at: string;
  /**
   * When this unit's annual inspection lapses — projected by the maintenance module when an
   * inspection is completed, and claimed to `manual` so the TMS sweep cannot revert it (D-AVI9).
   * Null means none has been recorded, which the roster shows as unknown rather than as overdue.
   */
  dot_annual_inspection_expires_at?: string | null;
  /**
   * When the plate lapses — a calendar date (0099), written by the McLeod roster sweep where McLeod
   * has one. Null is unknown, never "fine": the Operations tab counts it as "not on file".
   */
  registration_expires_at?: string | null;
  /**
   * The next PM due point and its verdict, projected by FleetPal's F11 pass (`projectPmDue`) from the
   * truck's non-annual schedules. Null due point and null verdict mean "no schedule"; a verdict of
   * `unknown` means a schedule exists that cannot be judged (Q11, 0628). Read by the Vehicles list.
   */
  next_pm_due_at?: string | null;
  next_pm_due_odometer?: number | string | null;
  next_pm_verdict?: TruckPmVerdict | null;
}

// ── Trailer (reefer) ────────────────────────────────────────────────────────────

/**
 * Trailer equipment type (migration `0100`, surfaced by D-H4).
 *
 * The column and its `'tanker'` value have existed since 0100 and were dead in the application — no
 * TypeScript declared it, no query selected it, no form set it. That absence is why the hazmat engine
 * had to assume a cargo tank: there was no way to ask what the trailer actually was.
 */
export const TRAILER_TYPES = ["dry_van", "reefer", "flatbed", "tanker", "hopper", "other"] as const;
export type TrailerType = (typeof TRAILER_TYPES)[number];

export const TRAILER_TYPE_LABELS: Record<TrailerType, string> = {
  dry_van: "Dry van",
  reefer: "Reefer",
  flatbed: "Flatbed",
  tanker: "Tanker",
  hopper: "Hopper",
  other: "Other",
};

/** The two carrier contexts the hazmat engine distinguishes (§171.8 bulk vs non-bulk). */
export type HaulVehicleKind = "cargo_tank" | "van_or_flatbed";

export interface VehicleKindResolution {
  kind: HaulVehicleKind;
  /** False when the answer is a fallback rather than a fact — the caller must say so out loud. */
  confident: boolean;
  because: string;
  /**
   * What a fresh product line on this equipment should default its packaging to (H-P1). Distinct
   * from `kind` because a HOPPER is `van_or_flatbed` for the engine's tank-specific rules (tank
   * state, §172.542/544 wording, the N/X endorsement) yet IS bulk packaging under §171.8 — its
   * lines must default bulk or the 1,001-lb Table 2 threshold gets applied to a bulk load, which
   * under-placards. Editable per line; this is only the starting answer.
   */
  defaultLinePackaging: "bulk" | "non_bulk";
}

/**
 * What kind of carrier is this equipment, for placarding purposes.
 *
 * WHY THE UNKNOWN CASE ANSWERS `cargo_tank`. The two mistakes are not symmetric. Calling a van a tank
 * is over-restrictive — every line becomes bulk, ID panels are demanded, DANGEROUS is withheld, and the
 * driver needs an N/X endorsement — which blocks a load that should have cleared. Calling a tank a van
 * applies the 1,001 lb Table 2 threshold to bulk packaging, which can UNDER-placard. Under-placarding
 * is the failure this engine exists to prevent (D2), so the unknown case takes the restrictive answer.
 *
 * The difference from the hard-code it replaces is not the value; it is that this one is flagged and
 * fixable. Set the trailer's type and the assumption goes away.
 *
 * Since 2026-10-29 (TWO-CLICK-READER-PLAN TC1.4, Q-TC4 (a)) no analysis computes a verdict on the fallback:
 * `confident: false` makes every hazmat analysis WITHHOLD (`HAZMAT_EQUIPMENT_UNKNOWN_FLAG`), because a tank answer
 * shown as THE answer is not conservative — it is a different, wrong verdict for a van. The fallback's values
 * remain only as the form's starting packaging default, and the load form asks for the type before submit.
 */
export function resolveVehicleKind(input: {
  trailerType?: string | null;
  /** Cargo-tank data (capacity/compartments) only ever exists for tank equipment — evidence. */
  hasCargoTankProfile?: boolean;
}): VehicleKindResolution {
  const type = input.trailerType?.trim().toLowerCase();
  if (type === "tanker") {
    return {
      kind: "cargo_tank",
      confident: true,
      because: "the trailer is marked as a tanker",
      defaultLinePackaging: "bulk",
    };
  }
  if (type === "hopper") {
    // A hopper is NOT a cargo tank (no tank state, no §172.542 wording, no N/X endorsement), but it
    // IS bulk packaging under §171.8 (>882 lb solids capacity) — lines default bulk so the Table 2
    // 1,001-lb exception is never applied to a bulk load (H-P1; the old mapping under-classified).
    return {
      kind: "van_or_flatbed",
      confident: true,
      because: "the trailer is marked as a hopper — bulk packaging (§171.8), not a cargo tank",
      defaultLinePackaging: "bulk",
    };
  }
  if (type && (TRAILER_TYPES as readonly string[]).includes(type)) {
    return {
      kind: "van_or_flatbed",
      confident: true,
      because: `the trailer is marked as ${TRAILER_TYPE_LABELS[type as TrailerType].toLowerCase()}`,
      defaultLinePackaging: "non_bulk",
    };
  }
  if (input.hasCargoTankProfile) {
    return {
      kind: "cargo_tank",
      confident: true,
      because: "this equipment has cargo-tank capacity on file",
      defaultLinePackaging: "bulk",
    };
  }
  return {
    kind: "cargo_tank",
    confident: false,
    because: "the equipment type is not set — assuming a cargo tank, the conservative reading",
    defaultLinePackaging: "bulk",
  };
}

export const trailerInputSchema = z.object({
  unit_number: z.string().trim().min(1, "Unit number is required").max(50),
  make: optionalText,
  model: optionalText,
  year: z.preprocess(
    (v) => (v === "" || v == null ? undefined : v),
    z.coerce.number().int().min(1900).max(2100).optional(),
  ),
  plate: optionalText,
  /**
   * 17-character VIN (column since 0100). The McLeod roster sweep fills it from
   * `dbo.trailer.serial_number`; an office edit that CHANGES it claims the row
   * (`claim_identity_for_office`, 0241/0242), same as a truck's.
   */
  vin: optionalText,
  /** Equipment type (0100). Drives the hazmat carrier context — `tanker` means bulk. */
  trailer_type: z.enum(TRAILER_TYPES).nullish(),
  /**
   * Cargo-tank capacity + compartment plan (H-C2 / D-H3): moved here from the dropped
   * `hazmat_cargo_tank_profiles` table — a tank is a trailer, not a parallel entity. CARGO capacity;
   * `reefer_tank_capacity_gal` below is the reefer's FUEL tank and is unrelated.
   */
  cargo_capacity_gal: z.preprocess(
    (v) => (v === "" || v == null ? null : v),
    z.coerce.number().nonnegative().nullable().default(null),
  ),
  cargo_compartments: z
    .array(z.object({ index: z.number().int(), capacityGal: z.number().nonnegative() }))
    .default([]),
  /** Whether this trailer is a reefer (refrigerated). Only reefers drive the reefer fuel checks. */
  is_reefer: z.coerce.boolean().default(false),
  /** Reefer (refrigeration) tank capacity in gallons. Standard reefer tank ≈ 50 gal. */
  reefer_tank_capacity_gal: z.coerce.number().nonnegative().default(50),
  /**
   * Who holds the unit (0099/0100, UNIT-FILES-PLAN D-UF11): decides whether the file asks for a title
   * (owned) or a lease (leased, owner-operator). Written here for the first time at UF5 — the column
   * had never been written (null on every row, 2026-10-19). "" from the select means unknown, stored
   * as null; while it is null the file holds both items as "set ownership to check" rather than
   * counting either as missing.
   */
  ownership_type: z.preprocess((v) => (v === "" || v == null ? null : v), z.enum(OWNERSHIP_TYPES).nullable().default(null)),
  status: z.enum(VEHICLE_STATUSES).default("active"),
  /** Manual tractor pairing fallback when Samsara assignments aren't available. */
  assigned_vehicle_id: z.preprocess(
    (v) => (v === "" || v == null ? undefined : v),
    recordId().optional(),
  ),
  samsara_asset_id: optionalText,
});

export type TrailerInput = z.infer<typeof trailerInputSchema>;

export interface Trailer {
  id: string;
  org_id: string;
  unit_number: string;
  make: string | null;
  model: string | null;
  year: number | null;
  plate: string | null;
  vin: string | null;
  trailer_type: TrailerType | null;
  /** Cargo-tank capacity in gallons (H-C2) — null = unknown → engine conservative path. */
  cargo_capacity_gal: number | null;
  /** Cargo-tank compartment plan [{index, capacityGal}] (H-C2). Empty = single tank / not a tank. */
  cargo_compartments: Array<{ index: number; capacityGal: number }>;
  is_reefer: boolean;
  reefer_tank_capacity_gal: number;
  status: VehicleStatus;
  ownership_type?: OwnershipType | null;
  assigned_vehicle_id: string | null;
  samsara_asset_id: string | null;
  /** `dbo.trailer.id` once the McLeod roster sweep has matched this trailer; null until then. */
  mcleod_trailer_id?: string | null;
  /** See `Vehicle.identity_source` — with `mcleod_trailer_id` it decides `isStatusFromTms` (Q-7). */
  identity_source?: string;
  created_at: string;
  updated_at: string;
  /** See `Vehicle.dot_annual_inspection_expires_at`. */
  dot_annual_inspection_expires_at?: string | null;
  /** See `Vehicle.registration_expires_at` — the same column on trailers (0099), a calendar date. */
  registration_expires_at?: string | null;
  /** Who made the pairing: 'inferred' (GPS), 'samsara' (assignment feed), 'manual' (a person), or null. */
  pairing_source?: string | null;
  /** When the pairing was last seen to hold (0488, TRAILER-LINK-PLAN TL2); null = age unknown. */
  pairing_confirmed_at?: string | null;
}

// ── Driver ────────────────────────────────────────────────────────────────────

export const driverInputSchema = z.object({
  full_name: z.string().trim().min(1, "Name is required").max(120),
  employee_id: optionalText,
  phone: optionalText,
  status: z.enum(DRIVER_STATUSES).default("active"),
  samsara_driver_id: optionalText, // maps this driver to its Samsara telematics id
});

export type DriverInput = z.infer<typeof driverInputSchema>;

export interface Driver {
  id: string;
  org_id: string;
  user_id: string | null;
  full_name: string;
  employee_id: string | null;
  phone: string | null;
  status: DriverStatus;
  samsara_driver_id: string | null;
  samsara_username: string | null; // Samsara alpha login (e.g. "aaron"), shown as Driver ID
  current_hos_status: string | null; // live HOS duty status (Samsara clocks)
  current_hos_vehicle: string | null; // current truck unit
  current_hos_at: string | null;
  current_location: string | null; // current "City, ST" from the truck's GPS snapshot (0112)
  app_username: string | null; // company-issued driver-app login (0116; password lives in Supabase Auth)
  app_access_enabled: boolean | null; // active/disabled flag for the app login (0098)
  created_at: string;
  updated_at: string;
  /**
   * Set = hidden from the ROSTER LIST, and from nothing else (migration 0235).
   *
   * ⚠ Deliberately NOT filtered out of `useDriversQuery`, which five surfaces use as a NAME LOOKUP —
   * anomaly detail, assignment history, hazmat load detail, dashboard readiness, driver-app settings.
   * An archived driver whose name stopped resolving would turn a historical anomaly into one
   * attributed to nobody, which is the opposite of what an archive is for. `DriversPage` filters on
   * this field itself; everybody else keeps the whole set.
   */
  archived_at: string | null;
  /**
   * The roster's email and who wrote it (0724, D-ORC114). Optional for the same reason as
   * `return_to_duty_required`: the name-lookup surfaces never select them. The Drivers list does, for
   * its "Email to fix" filter (D-ORC116, `driverEmailProblem`).
   */
  email?: string | null;
  email_source?: DriverEmailSource | null;
  /**
   * §40.25(j) (migration 0237) — this driver's application admitted a positive or refused
   * pre-employment test for a job they applied for but did not obtain, within the preceding two
   * years. They may not perform a safety-sensitive function until §40.305 return-to-duty
   * documentation is filed as a `return_to_duty` qualification record.
   *
   * ⚠ **Optional on the type because it is optional on the wire, not because it is optional in the
   * database.** The column is `not null default false`; the five surfaces that use `useDriversQuery`
   * as a name lookup select what they need, and a required field here would make each of them lie
   * about a row they never asked for it on. Read it as `Boolean(driver.return_to_duty_required)`.
   *
   * ⚠ **The FLAG is readable by anyone who can see the driver; the DOCUMENT that lifts it is not.**
   * It is a §382.401(a) testing record — admin and safety_manager only. A recruiter is meant to know
   * the driver cannot be dispatched and is not meant to read why.
   */
  return_to_duty_required?: boolean;
  /**
   * The date of birth and licence PSP and the driving record are run on (AF3, D-AF8). Written by
   * `record_applicant_identity` (0365) for an applicant, and by the roster edit for a driver.
   *
   * ⚠ Optional on the type for the reason `return_to_duty_required` gives: the name-lookup surfaces
   * select what they need, and these are PII they have no business asking for. The applicant record
   * page selects the whole row and hands these three to the identity correction.
   */
  date_of_birth?: string | null;
  cdl_number?: string | null;
  cdl_state?: string | null;
  /**
   * Who owns this row's identity — `samsara`, `mcleod`, `efs`, or `manual` once the office has
   * claimed it (`resolveDriverUpdate`).
   *
   * ⚠ **Optional on the type because it is optional on the WIRE, not in the database.** The column is
   * NOT NULL; the five surfaces that use `useDriversQuery` as a name lookup select what they need.
   *
   * The roster list selects it because an edit form has to be able to say what the edit MEANS before
   * Save: on a row this is not `manual`, changing a name or phone claims the driver away from the
   * sync permanently (D-ROS1/D-ROS4). Read it as `driver.identity_source ?? "manual"` only where a
   * missing value genuinely cannot occur.
   */
  identity_source?: string;
}
