import type { SupabaseClient } from "@supabase/supabase-js";
import { BREAKDOWN_ERRORS } from "@silvicom/shared";
import type { BreakdownFailure } from "./breakdowns.js";

/**
 * R#6 reader (b) (audit 2026-12-09, D-RW55): what lane F's `fleetpal.create_issue` reads and writes on a breakdown
 * case, over 0753. Lane F's `BreakdownIssuePort` (`modules/fleetpal/write/ports.ts`) is typed against these three;
 * MAIN's adapter maps them across (this module imports no other module, docs/ARCHITECTURE.md D-ARC3), so the shapes
 * here are roadrepair's own words and the port's names are the adapter's job.
 *
 * Everything is read back from 0753's events, never restated:
 *   • the words, priority and VMRS component are the `issue_proposed` payload — exactly what the person approved
 *     (R#5: never cut, never rebuilt);
 *   • the approver is the `issue_approved` event's `actor_id` (0753 requires a person there, never a policy);
 *   • a run's own acts are the `issue_recorded` events whose payload names that run.
 * Every read is org-filtered: the API reads with the service role, which bypasses RLS.
 */

export interface BreakdownIssueForWrite {
  id: string;
  /** The approved name (1–150) and description (≤ 1000, may be empty), as proposed — exactly. */
  name: string;
  description: string;
  /** FleetPal's VMRS component id from the proposal; null if the proposal carried none (0753 refuses that, so never). */
  component: string | null;
  /** CRITICAL | HIGH | MEDIUM | LOW from the proposal. */
  priority: string | null;
  /** The person who approved, or null while it waits for approval. */
  approvedBy: string | null;
  unitKind: "truck" | "trailer";
  vehicleId: string | null;
  trailerId: string | null;
  version: number;
}

type EventRow = { kind: string; actor_id: string | null; payload: Record<string, unknown> | null; created_at: string };

async function issueEvents(admin: SupabaseClient, orgId: string, breakdownId: string): Promise<EventRow[]> {
  const { data, error } = await admin
    .from("breakdown_events")
    .select("kind, actor_id, payload, created_at")
    .eq("org_id", orgId)
    .eq("breakdown_id", breakdownId)
    .in("kind", ["issue_proposed", "issue_approved", "issue_recorded"])
    .order("created_at", { ascending: true });
  if (error) throw new Error(`breakdown issue events read failed: ${error.message}`);
  return (data ?? []) as EventRow[];
}

/** The case's proposed issue as a FleetPal write reads it, or null: no such case in this org, or nothing proposed. */
export async function readBreakdownIssueForWrite(admin: SupabaseClient, orgId: string, breakdownId: string): Promise<BreakdownIssueForWrite | null> {
  const { data, error } = await admin
    .from("breakdowns")
    .select("id, unit_kind, vehicle_id, trailer_id, version")
    .eq("org_id", orgId)
    .eq("id", breakdownId)
    .maybeSingle();
  if (error) throw new Error(`breakdown read failed: ${error.message}`);
  if (!data) return null;
  const c = data as { id: string; unit_kind: "truck" | "trailer"; vehicle_id: string | null; trailer_id: string | null; version: number };
  const events = await issueEvents(admin, orgId, breakdownId);
  const proposed = events.find((e) => e.kind === "issue_proposed");
  if (!proposed) return null;
  const p = proposed.payload ?? {};
  const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
  return {
    id: c.id,
    name: String(p.name ?? ""),
    description: String(p.description ?? ""),
    component: str(p.component),
    priority: str(p.priority),
    approvedBy: events.find((e) => e.kind === "issue_approved")?.actor_id ?? null,
    unitKind: c.unit_kind,
    vehicleId: c.vehicle_id,
    trailerId: c.trailer_id,
    version: Number(c.version),
  };
}

/** How many `issue_recorded` acts run `runId` itself wrote on the case — the port's `recordedByRun`. Null: no such case. */
export async function readBreakdownIssueActsByRun(admin: SupabaseClient, orgId: string, breakdownId: string, runId: string): Promise<{ recordedByRun: number } | null> {
  const { data, error } = await admin.from("breakdowns").select("id").eq("org_id", orgId).eq("id", breakdownId).maybeSingle();
  if (error) throw new Error(`breakdown read failed: ${error.message}`);
  if (!data) return null;
  const events = await issueEvents(admin, orgId, breakdownId);
  return { recordedByRun: events.filter((e) => e.kind === "issue_recorded" && e.payload?.run_id === runId).length };
}

/**
 * Records the FleetPal issue id on the case for worker run `runId` (0753 `record_breakdown_issue`): the same id again
 * is a no-op (`recorded: false`); a different one is BD006 → `fleetpal_conflict` (shared `BREAKDOWN_ERRORS`). Refusals are answers; a fault throws.
 */
export async function recordBreakdownIssue(
  admin: SupabaseClient,
  orgId: string,
  policy: string,
  runId: string,
  breakdownId: string,
  fleetpalIssueId: string,
): Promise<{ id: string; version: number; recorded: boolean } | BreakdownFailure> {
  const { data, error } = await admin.rpc("record_breakdown_issue", { p_org: orgId, p_policy: policy, p_run: runId, p_id: breakdownId, p_fleetpal_issue: fleetpalIssueId });
  if (error) {
    const known = error.code ? BREAKDOWN_ERRORS[error.code] : undefined;
    if (known) return known;
    throw new Error(`record_breakdown_issue failed: ${error.message ?? "no answer"}`);
  }
  return data as { id: string; version: number; recorded: boolean };
}
