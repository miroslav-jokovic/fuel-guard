import { APPROVE_WORK_ORDERS_PERMISSION, effectivePermission, type UserRole } from "@silvicom/shared";
import { loadPermissionGrants, lookupMemberRole } from "../../org/index.js";
import type { FleetpalWriteDeps } from "./actions.js";
import { read360, ReadFailed } from "./outcome.js";

/**
 * The executor's proof that a person approved this write (REPAIR-WORKER-PLAN D-RW32, D-RW41 — ORC-K7's
 * `record_approval`). The desk never confirms `fleetpal.open_work_order`, and `ops_actions.approved_by` stays empty
 * for it: the approval is the 360 order's own, given on Shop › Open work orders. So the executor proves it here,
 * before any FleetPal call, and refuses with the reason when it cannot:
 *
 * - `order_not_approved` — the order names no approver (0737 sets `approved_by` with the `approved` act; a send-back
 *   to `awaiting_approval` is caught by the status gate before this).
 * - `stale_version` — the order moved since the run planned the action at `version` (D-RW32: "the approved version
 *   equals the order's current version"). Every 0737 act raises `version` by exactly one and writes one event
 *   (`act_on_repair_work_order`: `version = version + 1`, one `repair_work_order_events` insert), so the acts since
 *   the plan number `version_now − planned`. The ONLY acts allowed in between are this run's own
 *   `fleetpal_recorded` ones — the ids a resumed run already wrote. Anything else (a bill attached, a note, a
 *   re-approval) means a person's record changed under the plan, and the next sweep plans again on what is there.
 * - `approver_lacks_permission` — the approver no longer holds `maintenance.approve_work_orders`, asked of the same
 *   resolver the Approve button's gate asks (`effectivePermission` over `loadPermissionGrants`, read now, D-IDP3), and
 *   for the approver's role in THIS org. A failed grants read answers closed (`loadPermissionGrants`), so an
 *   unreadable switch refuses, it never passes; the admin holds the permission permanently (D-PERM7).
 *
 * The proof's two facts — who approved, and the version they approved — go on the executor's result, so the
 * acted step and its audit carry them (D-RW41 §4). A copy on the action would be a second source of the approver.
 */
export type ApprovalProof =
  | { ok: true; approvedBy: string; approvedVersion: number }
  | { ok: false; reason: string };

export async function proveApproval(
  deps: Pick<FleetpalWriteDeps, "admin" | "orders">,
  orgId: string,
  req: { repairWorkOrderId: string; runId: string; version: number },
): Promise<ApprovalProof> {
  const approval = await read360("repair work order approval", () => deps.orders.readApproval(orgId, req.repairWorkOrderId, req.runId));
  return proveRecordApproval(deps.admin, orgId, "order", approval, req.version);
}

/** What a record says about its own approval, read by the module whose record it is. */
export interface RecordApprovalFacts {
  approvedBy: string | null;
  version: number;
  recordedByRun: number;
}

/**
 * The proof itself, for any record a person approves (D-RW41): a 360 repair work order (`proveApproval`) or a
 * breakdown case's "can wait" (D-RW55, `issue.ts`). One rule, so the issue can never be held to a shorter one.
 * `subject` only names the record in the refusal (`order_not_approved`, `case_not_approved`, …).
 */
export async function proveRecordApproval(
  admin: FleetpalWriteDeps["admin"],
  orgId: string,
  subject: "order" | "case",
  approval: RecordApprovalFacts | null,
  plannedVersion: number,
): Promise<ApprovalProof> {
  if (!approval) return { ok: false, reason: `${subject}_not_found` };
  if (!approval.approvedBy) return { ok: false, reason: `${subject}_not_approved: no approver recorded` };
  const sincePlan = approval.version - plannedVersion;
  if (sincePlan < 0 || sincePlan !== approval.recordedByRun) {
    return {
      ok: false,
      reason: `stale_version: planned at version ${plannedVersion}, the ${subject} is at ${approval.version} with ${approval.recordedByRun} of this run's own acts`,
    };
  }
  const member = await lookupMemberRole(admin, orgId, approval.approvedBy);
  // A membership read that failed is an outage, not a missing permission (F#4): retried, never refused.
  if (!member.ok && member.reason !== "not_found") throw new ReadFailed("approver's membership", member.reason);
  if (!member.ok) return { ok: false, reason: "approver_lacks_permission: no longer a member of this organisation" };
  const grants = await loadPermissionGrants(admin, orgId);
  if (!effectivePermission(member.role as UserRole, APPROVE_WORK_ORDERS_PERMISSION, grants)) {
    return { ok: false, reason: `approver_lacks_permission: the ${member.role} role does not hold ${APPROVE_WORK_ORDERS_PERMISSION}` };
  }
  return { ok: true, approvedBy: approval.approvedBy, approvedVersion: plannedVersion };
}
