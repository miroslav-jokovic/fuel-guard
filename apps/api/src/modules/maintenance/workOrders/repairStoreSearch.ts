import type { SupabaseClient } from "@supabase/supabase-js";
import { REPAIR_STORE_SEARCH_LIMIT, type RepairVendorPlaceDto } from "@silvicom/shared";
import { readRepairVendorLocations, type RepairVendorLocation } from "../../fleetpal/index.js";

/**
 * The store picker of a draft's "Where" on Open work orders (audit W#7; MAIN's answer Q6 of 2026-12-10: "build the
 * store picker over `readRepairVendorLocations` now"). fleetpal's reader is the one door to its stores (D-ARC3), and it
 * is the same list `checkRepairStore` checks a chosen store against, so the picker can offer nothing the save refuses.
 *
 * Searched here, not in the browser: the account holds ~2,740 repair stores (2026-11-30), too many to send a picker
 * whole. Every word typed must appear in the store's name, its vendor's ("Love's"), its city or its state, so
 * "loves joliet" finds Love's #412 in Joliet. Archived stores are left out — `checkRepairStore` refuses one — and the
 * answer is the first `REPAIR_STORE_SEARCH_LIMIT` by name, enough to pick from while typing narrows it.
 *
 * The whole list is read per search. That is fleetpal's paged reader, two queries, on a screen an approver opens a
 * few times a day; a stored search index would be a second copy of fleetpal's table for no measured need.
 */
export async function searchRepairStores(
  admin: SupabaseClient,
  orgId: string,
  q: string,
  read: (admin: SupabaseClient, orgId: string) => Promise<RepairVendorLocation[]> = readRepairVendorLocations,
): Promise<RepairVendorPlaceDto[]> {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const haystack = (s: RepairVendorLocation) => [s.name, s.vendorName, s.city, s.state].filter(Boolean).join(" ").toLowerCase();
  return (await read(admin, orgId))
    .filter((s) => !s.archivedAt && words.every((w) => haystack(s).includes(w)))
    .sort((a, b) => (a.name ?? a.vendorName ?? "").localeCompare(b.name ?? b.vendorName ?? ""))
    .slice(0, REPAIR_STORE_SEARCH_LIMIT)
    .map((s) => ({ fleetpalId: s.fleetpalId, name: s.name, vendorName: s.vendorName, city: s.city, state: s.state }));
}
