import { fleetpalVendorLocationSchema, type FleetpalVendorLocation } from "@silvicom/shared";
import type { ResourceIngest } from "./types.js";

/**
 * Vendor LOCATIONS — one row per store (REPAIR-SEARCH-PLAN.md RS1, D-IRS3; migration 0672).
 *
 * A purchase order's `vendor_location` names the store that did the work, and this is the list it
 * resolves in. Measured 2026-11-30: 2,795 locations on the live account, the 797 used since March all
 * resolve, and only 34 changed in November — so after the first full walk a sweep is a few rows.
 *
 * ── WHAT IS KEPT, AND WHO DECIDES ─────────────────────────────────────────────────────────────────
 * Unlike `vendorsIngest` (reference.ts), this sends a store's phone, street and website: the owner ruled
 * on 2026-11-30 (Q-IRS3 → D-IRS1) that a REPAIR shop's business contact data is ours to hold, because
 * the breakdown search exists to call it. The ruling is narrow, and the DATABASE holds it, not this
 * file: `stage_fleetpal_vendor_locations` blanks the contact fields of a store that does not do repairs,
 * and a CHECK refuses them there. So this map passes what the vendor sent and the schema decides; a
 * second copy of the rule here could only drift from the one that is enforced.
 *
 * Email is the exception that IS decided here: it is never sent, because no column exists for it and
 * nothing in the plan emails a shop.
 *
 * `type` arrives as an array (`REPAIR_SERVICES`, `PARTS_SUPPLY`) and is staged as `kinds` — kept as
 * sent, so a member FleetPal adds later is stored rather than failing the sweep.
 */
export const vendorLocationsIngest: ResourceIngest<FleetpalVendorLocation> = {
  resource: "vendor-locations",
  path: "/v1/vendor-locations/",
  rpc: "stage_fleetpal_vendor_locations",
  schema: fleetpalVendorLocationSchema,
  updatedOf: (row) => row.updated,
  map: (row) => ({
    fleetpal_id: row.id,
    vendor_fleetpal_id: row.vendor,
    name: row.name,
    kinds: row.type,
    phone: row.phone,
    address: row.address,
    address_2: row.address_2,
    website: row.website,
    city: row.city,
    state: row.state,
    zip_code: row.zip_code,
    country: row.country,
    archived_at: row.archived,
    vendor_created_at: row.created,
    vendor_updated_at: row.updated,
  }),
};
