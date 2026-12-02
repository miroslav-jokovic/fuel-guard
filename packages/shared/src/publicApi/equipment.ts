import { z } from "zod";
import { FUEL_TYPES, VEHICLE_STATUSES } from "../constants.js";
import { OWNERSHIP_TYPES } from "../equipmentFileCatalogue.js";
import { TRAILER_TYPES, type Trailer, type Vehicle } from "../fleet.js";
import { recordId } from "../recordId.js";
import { v1DaySchema, v1InstantSchema } from "./envelope.js";

/**
 * `GET /v1/trucks` and `GET /v1/trailers` — the carrier's equipment (INTEGRATION-API-PLAN API-4b).
 *
 * ── WHERE THE CONTRACT COMES FROM ────────────────────────────────────────────────────────────────
 * The product's own contract for these rows is the `Vehicle` and `Trailer` interfaces in `fleet.ts`:
 * TypeScript only, because the web reads both tables straight from PostgREST and never needed a
 * parser. `/v1` needs a Zod schema (it is what the OpenAPI file is generated from), so these are
 * written here — and TIED to the interfaces at compile time below (`TiedTo`): a field the interface
 * renames, retypes or drops fails `tsc` here, so the two cannot drift apart silently.
 *
 * ── WHAT IS PUBLISHED, AND WHAT IS NOT ───────────────────────────────────────────────────────────
 * Every field published is one we promise to keep for six months, so the list is what a partner can
 * act on — identity, papers, who drives it, what it pulls — and nothing of how our syncs work:
 * no Samsara or McLeod ids, identity sources, fuel-sensor readings, idle calibration or the
 * maintenance module's projections. More can be ADDED later without breaking anyone; nothing can be
 * taken back quickly.
 *
 * ── ENUMS ONLY WHERE THE DATABASE HOLDS ONE ──────────────────────────────────────────────────────
 * `vehicles.status` and `fuel_type` are Postgres enums, `trailer_type` and `ownership_type` have CHECK
 * constraints: those are published as enums. `trailers.status` is unconstrained text (measured
 * 2026-12-02, 0030), so it is published as a string — an enum there would be a promise the database
 * does not keep.
 */

/** Compile-time: every key of `S`'s output exists on `T` with a type `T` accepts. */
type TiedTo<S extends z.ZodType, T> = z.output<S> extends Pick<T, Extract<keyof z.output<S>, keyof T>> ? (keyof z.output<S> extends keyof T ? true : never) : never;

const ownership = z.enum(OWNERSHIP_TYPES).nullable().meta({ description: "Owned, leased, or an owner-operator's; null when not recorded." });
const annual = v1DaySchema.nullable().meta({ description: "When the DOT annual inspection lapses; null when none is recorded." });
const registration = v1DaySchema.nullable().meta({ description: "When the plate's registration lapses; null when not recorded." });

const v1TruckFields = z.object({
  id: recordId(),
  unit_number: z.string(),
  make: z.string().nullable(),
  model: z.string().nullable(),
  year: z.number().int().nullable(),
  plate: z.string().nullable(),
  vin: z.string().nullable(),
  status: z.enum(VEHICLE_STATUSES),
  fuel_type: z.enum(FUEL_TYPES),
  tank_capacity_gal: z.number().meta({ description: "Fuel tank capacity, US gallons." }),
  current_odometer: z.number().meta({ description: "Last known odometer, miles." }),
  ownership_type: ownership,
  assigned_driver_id: recordId().nullable().meta({ description: "The driver assigned to the truck (`/v1/drivers` id); null when none." }),
  co_driver_id: recordId().nullable().meta({ description: "A team truck's second driver; null when solo." }),
  registration_expires_at: registration,
  dot_annual_inspection_expires_at: annual,
  created_at: v1InstantSchema,
  updated_at: v1InstantSchema,
});

export const v1TruckSchema = v1TruckFields.meta({ description: "A truck (power unit) in the carrier's fleet." });
export type V1Truck = z.infer<typeof v1TruckSchema>;
const truckTied: TiedTo<typeof v1TruckFields, Vehicle> = true;

const v1TrailerFields = z.object({
  id: recordId(),
  unit_number: z.string(),
  make: z.string().nullable(),
  model: z.string().nullable(),
  year: z.number().int().nullable(),
  plate: z.string().nullable(),
  vin: z.string().nullable(),
  status: z.string().meta({ description: "As the fleet records it, usually `active`, `maintenance` or `retired`." }),
  trailer_type: z.enum(TRAILER_TYPES).nullable(),
  is_reefer: z.boolean(),
  cargo_capacity_gal: z.number().nullable().meta({ description: "A tank trailer's cargo capacity, US gallons; null when unknown or not a tank." }),
  ownership_type: ownership,
  assigned_vehicle_id: recordId().nullable().meta({ description: "The truck pulling it (`/v1/trucks` id); null when unhooked or unknown." }),
  registration_expires_at: registration,
  dot_annual_inspection_expires_at: annual,
  created_at: v1InstantSchema,
  updated_at: v1InstantSchema,
});

export const v1TrailerSchema = v1TrailerFields.meta({ description: "A trailer in the carrier's fleet." });
export type V1Trailer = z.infer<typeof v1TrailerSchema>;
/**
 * `status` is tied to nothing, on purpose: `Trailer.status` says `VehicleStatus`, the column says any text
 * (no CHECK, 0030), and the published contract follows the database. Every other field is tied.
 */
const trailerTied: TiedTo<typeof v1TrailerFields, Omit<Trailer, "status"> & { status: string }> = true;

/** Referenced so the compile-time ties are not "unused"; they hold at type level only. */
export const V1_EQUIPMENT_TIED = truckTied && trailerTied;

/** The columns each read selects: exactly the schema's keys. */
export const V1_TRUCK_COLUMNS = Object.keys(v1TruckFields.shape).join(", ");
export const V1_TRAILER_COLUMNS = Object.keys(v1TrailerFields.shape).join(", ");
