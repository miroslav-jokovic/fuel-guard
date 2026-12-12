// RW-R5 slice 2 (MAIN ruling D-RW85; migration 0774): the reads and the door behind the driver's repair check-back.
//
// - `listRepairClosesForCheckback`: the org's TRUCK cases closed `repaired_in_shop` in a window — what the check-back's
//   run starter asks about (a day after the close, within seven days of it). Its own read, not `listBreakdowns`: that
//   list is the newest 200 by `updated_at`, and a window on `closed_at` must not depend on how busy the board was.
// - `reopenBreakdownAsPolicy`: 0774's `reopen_breakdown_as_policy`, on the driver's NO. 0774 checks the run, the
//   version, that the case is closed AS REPAIRED and that the unit has no other open case. Refusals are answers;
//   anything else is a fault and throws.
//
// Service-role reads bypass RLS: every query names its org.
import type { SupabaseClient } from "@supabase/supabase-js";
import { BREAKDOWN_ERRORS, type BreakdownSummary } from "@silvicom/shared";
import { BREAKDOWN_SUMMARY_COLUMNS, toSummary, type BreakdownFailure } from "./breakdowns.js";

export async function listRepairClosesForCheckback(admin: SupabaseClient, orgId: string, fromIso: string, toIso: string): Promise<BreakdownSummary[]> {
  const { data, error } = await admin
    .from("breakdowns")
    .select(BREAKDOWN_SUMMARY_COLUMNS)
    .eq("org_id", orgId)
    .eq("status", "closed")
    .eq("close_reason", "repaired_in_shop")
    .eq("unit_kind", "truck")
    .gte("closed_at", fromIso)
    .lte("closed_at", toIso)
    .order("closed_at", { ascending: true });
  if (error) throw new Error(`breakdowns (check-back closes) could not be read: ${error.message}`);
  return ((data ?? []) as unknown as Parameters<typeof toSummary>[0][]).map(toSummary);
}

export async function reopenBreakdownAsPolicy(
  admin: SupabaseClient,
  orgId: string,
  policy: string,
  runId: string,
  breakdownId: string,
  version: number,
  why: string,
): Promise<{ id: string; status: BreakdownSummary["status"]; version: number } | BreakdownFailure> {
  const { data, error } = await admin.rpc("reopen_breakdown_as_policy", { p_org: orgId, p_policy: policy, p_run: runId, p_id: breakdownId, p_version: version, p_why: why });
  if (error) {
    const known = error.code ? BREAKDOWN_ERRORS[error.code] : undefined;
    if (known) return known;
    throw new Error(`reopen_breakdown_as_policy failed: ${error.message ?? "no answer"}`);
  }
  return data as { id: string; status: BreakdownSummary["status"]; version: number };
}
