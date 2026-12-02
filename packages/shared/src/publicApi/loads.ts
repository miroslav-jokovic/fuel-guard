import { z } from "zod";
import { loadSchema, loadStopSchema } from "../loadsContract.js";
import { recordId } from "../recordId.js";
import { v1InstantSchema } from "./envelope.js";

/**
 * `GET /v1/loads` and `GET /v1/load-stops` (INTEGRATION-API-PLAN API-4b).
 *
 * ── DERIVED FROM THE DRIVER APP'S LOAD CONTRACT ──────────────────────────────────────────────────
 * `loadSchema` / `loadStopSchema` in `loadsContract.ts` are the product's Zod contract for a load and
 * a stop (the dispatch board's row is typed only in the web, `DispatchLoad`). Every field they share
 * is `.pick`ed, so a rename there reaches here through the compiler; the dispatch columns the driver
 * app never needed (`driver_id`, the units, `customer_name`, `loaded`, `updated_at`) are added beside.
 *
 * ── WHY STOPS ARE THEIR OWN RESOURCE ─────────────────────────────────────────────────────────────
 * A stop has its own `updated_at` (`trg_load_stops_updated`) and changing it does NOT move the load's.
 * Nested inside a load, an arrival or a delivery would change nothing a partner syncing by
 * `updated_since` can see: the load's change time would stand still while its stops moved. As a
 * resource of their own, stops page and sync by their own change time, under the one rule every
 * `/v1` list follows, and a partner joins them to loads by `load_id`.
 *
 * ── NOT PUBLISHED ────────────────────────────────────────────────────────────────────────────────
 * Rates and charges (withheld even from office members without `dispatch.load_rates`, D-RATE7), the
 * office's free-text notes, McLeod's internal ids and movement codes, photos, and the approval and
 * offer workflow's actor ids. Each can be added later; none can be withdrawn quickly.
 */

const v1LoadFields = loadSchema
  .pick({ id: true, ref: true, status: true, equipment: true, commodity: true, hazmat: true })
  .extend({
    total_miles: z.number().nullable().meta({ description: "Planned miles; null when not known." }),
    customer_name: z.string().nullable().meta({ description: "The customer, by name, as the TMS records it; null on a load entered by hand." }),
    loaded: z.boolean().nullable().meta({ description: "false for an empty move; null when not reported." }),
    driver_id: recordId().nullable().meta({ description: "`/v1/drivers` id; null until assigned." }),
    co_driver_id: recordId().nullable().meta({ description: "A team load's second driver; null when solo." }),
    vehicle_id: recordId().nullable().meta({ description: "`/v1/trucks` id; null until assigned." }),
    trailer_id: recordId().nullable().meta({ description: "`/v1/trailers` id; null until assigned." }),
    accepted_at: v1InstantSchema.nullable(),
    completed_at: v1InstantSchema.nullable(),
    created_at: v1InstantSchema,
    updated_at: v1InstantSchema,
  });

export const v1LoadSchema = v1LoadFields.meta({ description: "A load. Its stops are `/v1/load-stops`, joined by `load_id`." });
export type V1Load = z.infer<typeof v1LoadSchema>;

const v1LoadStopFields = loadStopSchema
  .pick({ id: true, seq: true, kind: true, name: true, address_line: true, city: true, state: true, postal_code: true, status: true })
  .extend({
    load_id: recordId().meta({ description: "The `/v1/loads` id this stop belongs to." }),
    lat: z.number().nullable(),
    lon: z.number().nullable(),
    appointment_start: v1InstantSchema.nullable(),
    appointment_end: v1InstantSchema.nullable(),
    arrived_at: v1InstantSchema.nullable().meta({ description: "When the driver marked arrival in the driver app." }),
    completed_at: v1InstantSchema.nullable().meta({ description: "When the driver finished the stop in the driver app." }),
    actual_arrival_at: v1InstantSchema.nullable().meta({ description: "Arrival as the TMS recorded it; kept beside the driver's, never merged." }),
    actual_departure_at: v1InstantSchema.nullable().meta({ description: "Departure as the TMS recorded it." }),
    mcleod_removed_at: v1InstantSchema.nullable().meta({
      description: "When the TMS stopped listing this stop; null while it is part of the load. Removed stops stay listed so a sync sees them go.",
    }),
    created_at: v1InstantSchema,
    updated_at: v1InstantSchema,
  });

export const v1LoadStopSchema = v1LoadStopFields.meta({ description: "One pickup or drop-off of a load." });
export type V1LoadStop = z.infer<typeof v1LoadStopSchema>;

export const V1_LOAD_COLUMNS = Object.keys(v1LoadFields.shape).join(", ");
export const V1_LOAD_STOP_COLUMNS = Object.keys(v1LoadStopFields.shape).join(", ");
