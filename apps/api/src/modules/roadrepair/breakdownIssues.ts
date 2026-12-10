import type { SupabaseClient } from "@supabase/supabase-js";
import { BREAKDOWN_ERRORS, type BreakdownSummary } from "@silvicom/shared";
import type { BreakdownFailure } from "./breakdowns.js";

/**
 * RW-R3b's read half (REPAIR-WORKER-PLAN D-RW55, D-RW60; MAIN's board orders-v 5, 2026-12-10): the FleetPal issues
 * the road worker PROPOSED on a `can_wait` case and nobody has approved yet, and a person's approval of one — both
 * over 0753's door. Lane W's screen lists these and calls the approval; lane F's executor writes the approved issue
 * to FleetPal and records it (`record_breakdown_issue`). Here, beside `breakdowns.ts`, because `breakdowns` and
 * `breakdown_events` are this module's tables (docs/ARCHITECTURE.md); lane R re-exports both from
 * `orchestration/playbooks/repairs/index.ts`.
 *
 * What "waiting for approval" means is 0753's own rule, read back, never restated as a second rule: an `issue_proposed`
 * event on an OPEN case with no `issue_approved` after it. 0753's approve refuses anything else (BD003), so a row this
 * reader shows and the door then refuses means the case moved between the read and the click — the caller shows
 * the door's answer. The person approves at the version they saw (BD002 otherwise, D-ORC8).
 *
 * Every read is org-filtered: the API reads with the service role, which bypasses RLS.
 */

/** One proposed issue, as the person approves it: the words FleetPal will get, exactly (R#5), and the case's version. */
export interface ProposedBreakdownIssue {
  breakdownId: string;
  /** The version the approval must name (0753 locks the case at it). */
  version: number;
  unitKind: BreakdownSummary["unitKind"];
  vehicleId: string | null;
  trailerId: string | null;
  name: string;
  description: string;
  priority: string;
  /** FleetPal's VMRS component id. */
  component: string;
  /** The road worker's run that proposed it. */
  runId: string | null;
  proposedAt: string;
}

/**
 * The read starts from the OPEN cases — at most one per unit (0681's partial unique indexes), so a fleet's worth —
 * and only then reads their issue events. Starting from the event log instead would need a limit on a log that only
 * grows (approved proposals stay), and a limit there hides the newest proposal. Ids go to `.in()` in chunks: an
 * unchunked id list once made a 16 KB URL and every read 500'd (follow-ups desk, 2026-12-03).
 */
const OPEN_CASES_CAP = 1000;
const IN_CHUNK = 100;

type EventRow = { breakdown_id: string; kind: string; payload: Record<string, unknown> | null; created_at: string };
type CaseRow = { id: string; unit_kind: string; vehicle_id: string | null; trailer_id: string | null; status: string; version: number };

export async function readProposedBreakdownIssues(admin: SupabaseClient, orgId: string): Promise<ProposedBreakdownIssue[]> {
  const { data: cases, error } = await admin
    .from("breakdowns")
    .select("id, unit_kind, vehicle_id, trailer_id, status, version")
    .eq("org_id", orgId)
    .eq("status", "open")
    .limit(OPEN_CASES_CAP);
  if (error) throw new Error(`breakdown issues read failed: ${error.message}`);
  const open = ((cases ?? []) as CaseRow[]).filter((c) => c.status === "open");
  if (open.length >= OPEN_CASES_CAP) throw new Error(`breakdown issues read: ${open.length} open cases reached the cap ${OPEN_CASES_CAP}`);
  if (open.length === 0) return [];

  const events: EventRow[] = [];
  for (let i = 0; i < open.length; i += IN_CHUNK) {
    const { data, error: eventError } = await admin
      .from("breakdown_events")
      .select("breakdown_id, kind, payload, created_at")
      .eq("org_id", orgId)
      .in("breakdown_id", open.slice(i, i + IN_CHUNK).map((c) => c.id))
      .in("kind", ["issue_proposed", "issue_approved"]);
    if (eventError) throw new Error(`breakdown issues read failed: ${eventError.message}`);
    events.push(...((data ?? []) as EventRow[]));
  }
  const approved = new Set(events.filter((e) => e.kind === "issue_approved").map((e) => e.breakdown_id));
  const proposed = new Map(events.filter((e) => e.kind === "issue_proposed" && !approved.has(e.breakdown_id)).map((e) => [e.breakdown_id, e]));

  const out: ProposedBreakdownIssue[] = [];
  for (const c of open) {
    const e = proposed.get(c.id);
    if (!e) continue;
    const p = e.payload ?? {};
    out.push({
      breakdownId: c.id,
      version: Number(c.version),
      unitKind: c.unit_kind as BreakdownSummary["unitKind"],
      vehicleId: c.vehicle_id,
      trailerId: c.trailer_id,
      name: String(p.name ?? ""),
      description: String(p.description ?? ""),
      priority: String(p.priority ?? ""),
      component: String(p.component ?? ""),
      runId: typeof p.run_id === "string" ? p.run_id : null,
      proposedAt: new Date(Date.parse(e.created_at)).toISOString(),
    });
  }
  return out.sort((a, b) => a.proposedAt.localeCompare(b.proposedAt));
}

/**
 * A person approves the proposed issue at the version they saw (0753 `approve_breakdown_issue`): membership, the
 * version, an open case with a proposal and no approval yet are all the door's checks. The route that calls this
 * checks the permission first (D-RW60). A refusal comes back as its answer; anything else is a fault and throws.
 */
export async function approveBreakdownIssue(
  admin: SupabaseClient,
  orgId: string,
  actorId: string,
  breakdownId: string,
  version: number,
): Promise<{ id: string; status: BreakdownSummary["status"]; version: number } | BreakdownFailure> {
  const { data, error } = await admin.rpc("approve_breakdown_issue", { p_org: orgId, p_actor: actorId, p_id: breakdownId, p_version: version });
  if (error) {
    const known = error.code ? BREAKDOWN_ERRORS[error.code] : undefined;
    if (known) return known;
    throw new Error(`approve_breakdown_issue failed: ${error.message ?? "no answer"}`);
  }
  return data as { id: string; status: BreakdownSummary["status"]; version: number };
}

/**
 * RW-R3b: the road worker proposes the FleetPal issue on a `can_wait` case (0753 `propose_breakdown_issue`), as
 * `policy` for run `runId`, at the version the run decided on. 0753 checks the run is this org's, the case is open at
 * that version with no proposal yet, and the values (name 1–150, description ≤ 1000, priority, component). Refusals
 * are answers; anything else is a fault and throws.
 */
export async function proposeBreakdownIssue(
  admin: SupabaseClient,
  orgId: string,
  policy: string,
  runId: string,
  breakdownId: string,
  version: number,
  issue: { name: string; description: string; priority: string; component: string },
): Promise<{ id: string; status: BreakdownSummary["status"]; version: number } | BreakdownFailure> {
  const { data, error } = await admin.rpc("propose_breakdown_issue", { p_org: orgId, p_policy: policy, p_run: runId, p_id: breakdownId, p_version: version, p_issue: issue });
  if (error) {
    const known = error.code ? BREAKDOWN_ERRORS[error.code] : undefined;
    if (known) return known;
    throw new Error(`propose_breakdown_issue failed: ${error.message ?? "no answer"}`);
  }
  return data as { id: string; status: BreakdownSummary["status"]; version: number };
}
