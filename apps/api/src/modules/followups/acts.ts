/**
 * Acting on follow-ups (WARNING-DESK-V2-PLAN B2, D-WD22–D-WD26, D-WD30): one line or up to two hundred,
 * through 0665's one door `act_on_follow_ups` — every line saved or none.
 *
 * ── WHAT THE API ASKS BEFORE THE DATABASE IS ASKED ───────────────────────────────────────────────
 * The database validates the act itself (WD012–WD017). Two things it cannot see are asked here:
 *  · may the CALLER act on each line — the screen that shows the line's category, at `manage` (`deskAccess`);
 *  · may the ASSIGNEE hold it — they hold that screen today (`surfaceHolders`, the Permissions page's own
 *    resolver, as the bell uses). A line is never given to somebody who cannot open it.
 *
 * Every query is org-scoped: the API reads with the service role, which bypasses RLS.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { FollowUpBulkActionRequest, FollowUpCategory } from "@silvicom/shared";
import { surfaceHolders } from "../org/index.js";
import { DESK_SURFACE, ROUTE_SURFACE } from "./access.js";
import type { FollowUpRow } from "./lines.js";

export const ACT_ERRORS: Record<string, { status: number; code: string; message: string }> = {
  WD012: { status: 404, code: "not_found", message: "That follow-up does not exist." },
  WD013: { status: 409, code: "conflict", message: "Someone else changed this follow-up. It has been refreshed — check it and try again." },
  WD014: { status: 422, code: "invalid_action", message: "That action is not possible on this follow-up." },
  WD015: { status: 422, code: "note_required", message: "This needs a note." },
  WD016: { status: 422, code: "outcome_required", message: "Choose what was done." },
  WD017: { status: 422, code: "invalid_value", message: "Something this needs is missing or out of range." },
};

/** Who can be given a line of this category: holders of the screen that shows it (D-WD22, D-WD13). */
export async function assignableIds(admin: SupabaseClient, orgId: string, category: FollowUpCategory): Promise<Set<string>> {
  const desk = await surfaceHolders(admin, orgId, DESK_SURFACE);
  const route = category === "route" ? await surfaceHolders(admin, orgId, ROUTE_SURFACE) : [];
  return new Set([...desk, ...route]);
}

export type ActResult = { ok: true; data: unknown } | { ok: false; status: number; code: string; message: string };

/** One act on these lines — `rows` already checked visible and actable by the caller. */
export async function actOn(
  admin: SupabaseClient,
  orgId: string,
  actorId: string,
  rows: readonly (Pick<FollowUpRow, "id" | "category"> & { version: number })[],
  body: Omit<FollowUpBulkActionRequest, "items">,
): Promise<ActResult> {
  if (body.action === "assigned" && body.assigneeId) {
    for (const category of new Set(rows.map((r) => r.category))) {
      if (!(await assignableIds(admin, orgId, category)).has(body.assigneeId)) {
        return { ok: false, status: 422, code: "assignee_cannot_open", message: "That person cannot open these follow-ups. Give them the screen on the Permissions page first." };
      }
    }
  }
  const items = rows.map((r) => ({
    id: r.id,
    version: r.version,
    action: body.action,
    note: body.note?.trim() || null,
    assignee_id: body.assigneeId ?? null,
    due_at: body.dueAt ?? null,
    outcome_code: body.outcomeCode ?? null,
    snoozed_until: body.snoozedUntil ?? null,
    snooze_reason: body.snoozeReason ?? null,
  }));
  const { data, error } = await admin.rpc("act_on_follow_ups", { p_org_id: orgId, p_actor_id: actorId, p_items: items });
  if (error) {
    const mapped = ACT_ERRORS[(error as { code?: string }).code ?? ""];
    if (mapped) return { ok: false, ...mapped };
    throw new Error(`act_on_follow_ups: ${error.message}`);
  }
  return { ok: true, data };
}

/**
 * ⚠ A WORKAROUND, labelled (CLAUDE.md "No workarounds"): a close with no outcome code, from the page as it
 * stands before lane C's C2 asks for one (D-WD24). `act_on_follow_ups` refuses it (WD016), and inventing a
 * code would put a false fact in the record, so it goes through 0653's `transition_follow_up`, which still
 * exists for exactly one release. It comes out in C2 (the page always sends the code, and
 * `followUpActionRequestSchema` then requires it on a close) and B3 drops the old function.
 */
export async function legacyClose(
  admin: SupabaseClient,
  orgId: string,
  actorId: string,
  row: Pick<FollowUpRow, "id">,
  body: { action: "closed_fixed" | "closed_not_a_problem"; note?: string | null; version: number },
): Promise<ActResult> {
  const { data, error } = await admin.rpc("transition_follow_up", {
    p_org_id: orgId,
    p_follow_up_id: row.id,
    p_actor_id: actorId,
    p_action: body.action,
    p_note: body.note?.trim() || null,
    p_expected_version: body.version,
  });
  if (error) {
    const mapped = ACT_ERRORS[(error as { code?: string }).code ?? ""];
    if (mapped) return { ok: false, ...mapped };
    throw new Error(`transition_follow_up: ${error.message}`);
  }
  // 0653's function answers one object; the new door answers a list. The page reads neither shape.
  return { ok: true, data };
}
