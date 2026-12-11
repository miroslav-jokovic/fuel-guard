import type { SupabaseClient } from "@supabase/supabase-js";
import { BREAKDOWN_ERRORS, type BreakdownEvent } from "@silvicom/shared";
import type { BreakdownFailure } from "./breakdowns.js";

/**
 * RW-R5 slice 3 (D-RW81): the unit's newest case closed AS REPAIRED (`repaired_in_shop`, `repaired_on_road`) since
 * `sinceIso` — 0774's 30-day window — with its `opened`/`signal` events, which say what the repair was for. Null when
 * there is none. Org-scoped: the service role bypasses RLS.
 */
export async function readRecentRepairCase(
  admin: SupabaseClient,
  orgId: string,
  unit: { kind: "truck"; vehicleId: string } | { kind: "trailer"; trailerId: string },
  sinceIso: string,
): Promise<{ id: string; events: Pick<BreakdownEvent, "kind" | "payload">[] } | null> {
  const q = admin
    .from("breakdowns")
    .select("id")
    .eq("org_id", orgId)
    .eq("status", "closed")
    .in("close_reason", ["repaired_in_shop", "repaired_on_road"])
    .gte("closed_at", sinceIso);
  const { data, error } = await (unit.kind === "truck" ? q.eq("vehicle_id", unit.vehicleId) : q.eq("trailer_id", unit.trailerId))
    .order("closed_at", { ascending: false })
    .limit(1);
  if (error) throw new Error(`breakdowns read failed: ${error.message}`);
  const id = (data?.[0] as { id: string } | undefined)?.id;
  if (!id) return null;
  const ev = await admin.from("breakdown_events").select("kind, payload").eq("org_id", orgId).eq("breakdown_id", id).in("kind", ["opened", "signal"]);
  if (ev.error) throw new Error(`breakdown_events read failed: ${ev.error.message}`);
  return { id, events: (ev.data ?? []) as Pick<BreakdownEvent, "kind" | "payload">[] };
}

/**
 * RW-R5 slice 3 (D-RW81): a detector names the repair a new case repeats (0774 `link_breakdown_repeat_as_policy`):
 * same unit, the prior one a repair closed in the last 30 days, the shared VMRS system or null. Never reopens; once
 * per pair (`linked: false` on a retry). Refusals are answers; anything else is a fault and throws.
 */
export async function linkBreakdownRepeatAsPolicy(
  admin: SupabaseClient,
  orgId: string,
  policy: string,
  breakdownId: string,
  priorId: string,
  system: string | null,
): Promise<{ id: string; linked: boolean } | BreakdownFailure> {
  const { data, error } = await admin.rpc("link_breakdown_repeat_as_policy", { p_org: orgId, p_policy: policy, p_id: breakdownId, p_prior: priorId, p_system: system });
  if (error) {
    const known = error.code ? BREAKDOWN_ERRORS[error.code] : undefined;
    if (known) return known;
    throw new Error(`link_breakdown_repeat_as_policy failed: ${error.message ?? "no answer"}`);
  }
  return data as { id: string; linked: boolean };
}
