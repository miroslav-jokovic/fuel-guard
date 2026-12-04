/**
 * Who may see and work which follow-ups (WARNING-DESK-PLAN D-WD1, D-WD13; OPERATIONS-ORCHESTRATOR-PLAN D-ORC41).
 *
 * One desk per section that owns a category (`FOLLOW_UP_CATEGORY_SECTION`, followUpDesks.ts), each its own
 * screen: `maintenance.follow-ups` (maintenance), `safety.follow-ups` (safety and compliance) and
 * `dispatch.route-follow-ups` (route and, since D-ORC92, idling). Before ORC-C4 the maintenance screen listed every category, and a safety
 * manager — `maintenance: none` — could never open a safety case (orchestrator-log 2026-12-03-ORC-C3.md,
 * finding 1). The rules themselves are the pure `deskView` / `caseAccess`; this file only asks the request.
 *
 * Seeing needs the screen; ACTING also needs `manage` on the section that owns the case's category, so the
 * auditor and the accountant (view) read a desk and change nothing. Both answers come from the screen
 * catalogue and the section matrix — `surfaceAllowed` checks the section gate first (D-SURF2), with the
 * caller's own Permissions-page claim, as `holdsSurface` does — never a role list written here. The on-call
 * roles of Q-ORC12 also see the urgent cases of every category on their desk.
 */
import type { Request } from "express";
import {
  callerCanManage,
  caseAccess,
  deskView,
  FOLLOW_UP_DESK_SURFACES,
  SURFACES,
  surfaceAllowed,
  type CaseAccess,
  type DeskCaller,
  type DeskView,
  type FollowUpDeskSection,
  type UserRole,
} from "@silvicom/shared";
import { getAppLocals } from "../../lib/appLocals.js";
import { getSupabaseAdmin } from "../../lib/supabaseAdmin.js";
import { surfaceClaimFor } from "../org/index.js";

export const RULES_SURFACE = "maintenance.follow-ups.rules";

const DESK_SCREENS = Object.fromEntries(
  Object.entries(FOLLOW_UP_DESK_SURFACES).map(([desk, key]) => {
    const s = SURFACES.find((x) => x.key === key);
    if (!s) throw new Error(`followups: desk screen "${key}" is not in the surface catalogue`);
    return [desk, s];
  }),
) as Record<FollowUpDeskSection, (typeof SURFACES)[number]>;

/** The request as a `DeskCaller`. The caller's screen claim is read once, then each desk is asked of it. */
async function callerOf(req: Request): Promise<DeskCaller> {
  const role = (req.auth?.role ?? null) as UserRole | null;
  const sections = req.auth?.sections ?? null;
  const orgId = req.auth?.orgId;
  // The caller's own id, so their PERSONAL screen answers apply, as `holdsSurface` reads them (D-SURF6).
  const claim = orgId ? await surfaceClaimFor(getSupabaseAdmin(getAppLocals(req).env), orgId, role, req.auth?.userId ?? null) : null;
  return {
    role,
    holdsDesk: (d) => !!orgId && surfaceAllowed(DESK_SCREENS[d], role, sections, claim),
    manages: (s) => callerCanManage(role, s, sections),
  };
}

/**
 * The caller, asked once per request: `desk(d)` is one desk as they see it (the list), `all` every desk at once
 * — what one case (its drawer, an act, the bulk bar, the assignee list) is asked against.
 */
export async function followUpAccess(req: Request): Promise<{ desk: (d: FollowUpDeskSection) => DeskView; all: CaseAccess }> {
  const who = await callerOf(req);
  return { desk: (d) => deskView(d, who), all: caseAccess(who) };
}
