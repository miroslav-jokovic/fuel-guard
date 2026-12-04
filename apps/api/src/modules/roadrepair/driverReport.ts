import type { SupabaseClient } from "@supabase/supabase-js";
import type { DriverBreakdownOutcome, DriverBreakdownRequest } from "@silvicom/shared";
import { actOnBreakdown, isBreakdownFailure, openBreakdown, readBreakdown, type BreakdownFailure } from "./breakdowns.js";

/**
 * A driver's breakdown report (S8a, Q-DA3 (a)) through the case's own doors: `open_breakdown` stamped `driver_app`, then
 * ONE event with the driver's words — `described` on a case this report opened, a `note` on the unit's case the office
 * already has (a description there would overwrite what the office has written; 0681's `described` replaces the whole
 * picture). The outbox id is in that event's payload, so a resend finds it and writes nothing.
 *
 * The unit is the caller's to prove (`driver-app`'s route resolves it from the roster); this trusts the id it is given.
 */
export async function reportBreakdownFromDriver(
  admin: SupabaseClient,
  orgId: string,
  actorId: string,
  unit: { kind: "truck" | "trailer"; id: string },
  report: DriverBreakdownRequest,
): Promise<{ id: string; outcome: DriverBreakdownOutcome } | BreakdownFailure> {
  const opened = await openBreakdown(admin, orgId, actorId, {
    unit_kind: unit.kind,
    ...(unit.kind === "truck" ? { vehicle_id: unit.id } : { trailer_id: unit.id }),
    opened_from: "driver_app",
  });
  if (isBreakdownFailure(opened)) return opened;
  const words = report.note?.trim() || null;
  if (opened.created) {
    const r = await actOnBreakdown(admin, orgId, actorId, opened.id, {
      version: 1,
      action: "described",
      payload: { action_id: report.action_id, note: words, can_move: report.can_move },
    });
    return isBreakdownFailure(r) ? r : { id: opened.id, outcome: "opened" };
  }
  const existing = await readBreakdown(admin, orgId, opened.id);
  if (!existing) return { status: 404, code: "not_found", message: "Breakdown not found" };
  if (existing.events.some((e) => e.payload.action_id === report.action_id)) return { id: opened.id, outcome: "replayed" };
  const movable = report.can_move === null ? "" : report.can_move ? " It can still move." : " It cannot move.";
  const r = await actOnBreakdown(admin, orgId, actorId, opened.id, {
    version: existing.version,
    action: "note",
    payload: { action_id: report.action_id, note: `Driver reported it from the app.${movable}${words ? ` "${words}"` : ""}`, can_move: report.can_move },
  });
  return isBreakdownFailure(r) ? r : { id: opened.id, outcome: "added_to_open_case" };
}
