import type { SupabaseClient } from "@supabase/supabase-js";
import type { RepairCanWaitIssueDto } from "@silvicom/shared";
import { getEquipmentIdentities } from "../../roster/index.js";
import { approveBreakdownIssue, isBreakdownFailure, readProposedBreakdownIssues, type BreakdownFailure } from "../../roadrepair/index.js";

/**
 * "Can wait — FleetPal issue" on Open work orders (REPAIR-WORKER-PLAN D-RW56): approvers keep one list (D-RW24), so the
 * road worker's proposed FleetPal issues on a breakdown that can wait for the shop are approved on the same page as
 * the repair work orders. The proposals and the approval are roadrepair's (0753, RW-R3b, PR 3283) — `breakdowns` and
 * `breakdown_events` are its tables — so this file only reads them through its index and names the unit; what
 * "waiting" means is 0753's rule, read back by `readProposedBreakdownIssues`, never restated here.
 *
 * The route that calls `approveCanWaitIssue` checks `maintenance.approve_work_orders` first (D-RW60), and 0753's door
 * checks it again; a refusal (stale version BD002, nothing to approve BD003) comes back as its answer, in words.
 */
export async function listCanWaitIssues(admin: SupabaseClient, orgId: string): Promise<RepairCanWaitIssueDto[]> {
  const issues = await readProposedBreakdownIssues(admin, orgId);
  if (issues.length === 0) return [];
  const [trucks, trailers] = await Promise.all([
    getEquipmentIdentities(admin, orgId, "tractor", issues.flatMap((i) => (i.vehicleId ? [i.vehicleId] : []))),
    getEquipmentIdentities(admin, orgId, "trailer", issues.flatMap((i) => (i.trailerId ? [i.trailerId] : []))),
  ]);
  const unitNumber = (map: typeof trucks, id: string | null) => (id && map instanceof Map ? (map.get(id)?.unitNumber ?? null) : null);
  return issues.map((i) => ({
    breakdownId: i.breakdownId,
    version: i.version,
    unit:
      i.unitKind === "trailer"
        ? { kind: "trailer", id: i.trailerId ?? "", number: unitNumber(trailers, i.trailerId) }
        : { kind: "truck", id: i.vehicleId ?? "", number: unitNumber(trucks, i.vehicleId) },
    name: i.name,
    description: i.description,
    priority: i.priority,
    component: i.component,
    proposedAt: i.proposedAt,
  }));
}

export async function approveCanWaitIssue(
  admin: SupabaseClient,
  orgId: string,
  actorId: string,
  breakdownId: string,
  version: number,
): Promise<{ id: string; version: number } | BreakdownFailure> {
  const out = await approveBreakdownIssue(admin, orgId, actorId, breakdownId, version);
  if (!isBreakdownFailure(out)) return { id: out.id, version: out.version };
  // BD003's shared words are about any breakdown step; here the one thing it can mean is that the issue stopped
  // waiting between the read and the click, so the approver is told that.
  return out.code === "invalid_action" ? { ...out, message: "This issue is no longer waiting: it was approved, or the breakdown moved on." } : out;
}

export { isBreakdownFailure as isCanWaitRefusal };
