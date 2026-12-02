import { z } from "zod";
import { EMPLOYED_DRIVER_STATUSES } from "../constants.js";
import { driverListItemSchema } from "../rosterContract.js";
import { v1DaySchema, v1InstantSchema } from "./envelope.js";

/**
 * `GET /v1/drivers` — one row of the carrier's roster (INTEGRATION-API-PLAN D-API13, API-4a).
 *
 * DERIVED from the roster page's own row (`driverListItemSchema`), never retyped: a field the roster
 * renames is renamed here by the compiler, and `lint:api-compat` then decides whether a partner may
 * see that change. What is left out, and why:
 *  - `user_id`, `app_access_enabled`, `identity_source`: how OUR app links a login and which system
 *    named the driver. Internal plumbing a partner cannot act on, and every exposed field is one we
 *    promise to keep for six months.
 * What is added: `updated_at` (paging and sync need it; the roster page sorts by name and never read
 * it), and `status` narrowed to the employed statuses the list actually returns (applicants are
 * Recruitment's, not the roster's — `EMPLOYED_DRIVER_STATUSES`).
 */
export const v1DriverSchema = driverListItemSchema
  .pick({
    id: true,
    full_name: true,
    employee_id: true,
    phone: true,
    email: true,
    driver_type: true,
    cdl_number: true,
  })
  .extend({
    status: z.enum(EMPLOYED_DRIVER_STATUSES),
    cdl_expires_at: v1DaySchema.nullable(),
    medical_card_expires_at: v1DaySchema.nullable(),
    hire_date: v1DaySchema.nullable(),
    created_at: v1InstantSchema,
    updated_at: v1InstantSchema,
    archived_at: v1InstantSchema.nullable().meta({
      description: "When the driver was archived off the roster; null while on it. Archived drivers stay listed so a sync sees them leave.",
    }),
  })
  .meta({ description: "A driver on the carrier's roster (any employed status, archived included)." });
export type V1Driver = z.infer<typeof v1DriverSchema>;

/** The columns `/v1/drivers` selects: exactly the schema's keys, so the two cannot drift. */
export const V1_DRIVER_COLUMNS = Object.keys(v1DriverSchema.shape).join(", ");
