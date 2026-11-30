import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllPaged } from "@silvicom/shared";

/**
 * The FleetPal stores that do repairs, with the name of the vendor each belongs to (REPAIR-SEARCH-PLAN
 * RS2b). The breakdown search's shop list is built from these; `fleetpal_vendor_locations` is this
 * module's raw table, so this is the one door to it (D-ARC3, `lint:table-access`).
 *
 * Only `REPAIR_SERVICES` stores: a parts-only store holds no phone or street (0672, D-IRS1) and is not a
 * place a truck can be sent. Archived stores ARE returned — an archived store is still where old repairs
 * were done, and the builder marks them rather than dropping them.
 *
 * The vendor's name comes from `fleetpal_vendors`, joined here rather than in the caller: which chain a
 * store belongs to is decided by its vendor ("Love's"), not by its own name.
 */
export interface RepairVendorLocation {
  fleetpalId: string;
  vendorName: string | null;
  name: string | null;
  phone: string | null;
  street: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  archivedAt: string | null;
}

interface LocationRow {
  fleetpal_id: string;
  vendor_fleetpal_id: string | null;
  name: string | null;
  phone: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  zip_code: string | null;
  archived_at: string | null;
}

export async function readRepairVendorLocations(admin: SupabaseClient, orgId: string): Promise<RepairVendorLocation[]> {
  // 2,740 repair stores on the live account (2026-11-30) — past PostgREST's 1,000-row page, so paged.
  const locations = await fetchAllPaged<LocationRow>((from, to) =>
    admin
      .from("fleetpal_vendor_locations")
      .select("fleetpal_id, vendor_fleetpal_id, name, phone, address, city, state, zip_code, archived_at")
      .eq("org_id", orgId)
      .contains("kinds", ["REPAIR_SERVICES"])
      .order("fleetpal_id")
      .range(from, to),
  );
  const vendors = await fetchAllPaged<{ fleetpal_id: string; name: string | null }>((from, to) =>
    admin.from("fleetpal_vendors").select("fleetpal_id, name").eq("org_id", orgId).order("fleetpal_id").range(from, to),
  );
  const vendorName = new Map(vendors.map((v) => [v.fleetpal_id, v.name]));
  return locations.map((l) => ({
    fleetpalId: l.fleetpal_id,
    vendorName: l.vendor_fleetpal_id ? (vendorName.get(l.vendor_fleetpal_id) ?? null) : null,
    name: l.name,
    phone: l.phone,
    street: l.address,
    city: l.city,
    state: l.state,
    zip: l.zip_code,
    archivedAt: l.archived_at,
  }));
}
