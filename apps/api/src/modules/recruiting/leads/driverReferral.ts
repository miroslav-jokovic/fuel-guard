import type { SupabaseClient } from "@supabase/supabase-js";
import { leadFromDriverReferral, type DriverReferralRequest } from "@silvicom/shared";
import { acceptLeadProjection } from "./leadSink.js";
import type { ConfiguredRecipients } from "./leadNotify.js";
import type { PhoneLookupDeps } from "./phoneLookup.js";

/**
 * A driver's referral from the app (DRIVER-APP-ENTERPRISE-PLAN DF-19, S8h), through the sink's one road
 * (`acceptLeadProjection`): stored once per outbox record (`external_ref`), matched as a person, given an owner, and
 * rung like any new lead — nobody in the office has heard of this person yet, so the bell is the point. A referral of
 * somebody who already drives here rings nobody, by the sink's own rule. Throws when the store fails, so the phone's
 * outbox retries rather than losing the name.
 */
export async function acceptDriverReferral(
  admin: SupabaseClient,
  configured: ConfiguredRecipients,
  lookup: PhoneLookupDeps | null,
  orgId: string,
  referredByDriverId: string,
  input: DriverReferralRequest,
  now: Date,
): Promise<{ stored: "new" | "duplicate"; leadId: string }> {
  const r = await acceptLeadProjection(admin, configured, () => now, lookup, orgId, leadFromDriverReferral(input, referredByDriverId));
  return { stored: r.stored, leadId: r.ref };
}
