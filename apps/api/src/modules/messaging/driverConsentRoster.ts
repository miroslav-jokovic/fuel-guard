import type { SupabaseClient } from "@supabase/supabase-js";
import { driverConsentRosterRow, type DriverConsentRosterResponse } from "@silvicom/shared";
import { readDriverContactConsents } from "./driverContactConsents.js";
import { consentFormFacts } from "./driverConsentFormSend.js";

/**
 * Every driver's consent, for the Drivers list (ORC-CN4): who agreed, who said no, and how far everybody else got
 * with the form. Read from the two places it already lives — the contact grants (0713) and the newest form link with
 * the email that carried it (0718 + the ledger) — through their one reader each; nothing here is stored.
 *
 * Every driver of the carrier, archived included: the list's own toggle decides which it shows, and the API need not
 * know. Org-scoped at every read (the service role bypasses RLS); the two readers chunk their `.in()` lists.
 */
export async function driverConsentRoster(admin: SupabaseClient, orgId: string, now: Date): Promise<DriverConsentRosterResponse> {
  const { data, error } = await admin.from("drivers").select("id").eq("org_id", orgId);
  if (error) throw new Error(`drivers: ${error.message}`);
  const ids = ((data ?? []) as Array<{ id: string }>).map((d) => d.id);
  if (ids.length === 0) return { drivers: [] };
  const [grants, links] = await Promise.all([readDriverContactConsents(admin, orgId, ids), consentFormFacts(admin, orgId, ids)]);
  return {
    drivers: ids.map((id) => driverConsentRosterRow(id, grants.get(id)!, links.get(id) ?? null, now)),
  };
}
