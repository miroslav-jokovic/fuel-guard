import type { SupabaseClient } from "@supabase/supabase-js";
import { hiringChecklist, withHow, type AuthorizationRow, type HiringChecklistWithHow, type HiringStepHowMap } from "@silvicom/shared";
import { labelOf, memberLabels } from "../../lib/memberLabels.js";
import { checklistInputs, type ChecklistInvitation } from "./applicantChecklistInputs.js";
import { carrierToday } from "./carrierClock.js";

/**
 * Gather the evidence one applicant's checklist folds over (B3, `HIRING-MODULE-PLAN.md` §9).
 *
 * ── THIS MODULE DECIDES NOTHING ────────────────────────────────────────────────────────────────
 * Every rule about what a step means, what blocks it and who owes the next move lives in
 * `hiringChecklist.ts` in `packages/shared`, because the office board, the applicant's own screen
 * and the tests must all fold the same evidence the same way (D-HM2). What happens here is reading
 * rows and naming which column is which. ⚠ If a question about hiring can be answered in this file,
 * it is in the wrong file — that is how the applicant comes to be told they are waiting on us while
 * the office is told it is waiting on them, which is what §1's board defects were, twice.
 *
 * ── THE SERVICE ROLE BYPASSES RLS ──────────────────────────────────────────────────────────────
 * ⚠ So every read below org-filters itself, without exception, and `applicantChecklist.test.ts`
 * asserts it through `supabaseRecorder`'s `expectOrgScoped` rather than trusting the review that
 * noticed.
 *
 * ── THE BOARD WITH ONE ROW (G-7, 2026-09-26) ──────────────────────────────────────────────────
 * ⚠ This read its evidence itself until G-7, in nine queries of its own, while the board read the
 * same tables in its own six — and the two had drifted (`applicantChecklistInputs.ts` has the
 * measurement). Now it reads the three things only it chooses — the driver, the live invitation,
 * the authorizations — and hands them to the builder the board uses.
 */

/** The driver is not this org's, or is not there at all. Told apart from an empty checklist. */
export interface ChecklistError {
  code: "not_found";
  message: string;
}

export const isChecklistError = (v: unknown): v is ChecklistError =>
  typeof v === "object" && v !== null && (v as ChecklistError).code === "not_found";

/** Just enough of the invitation to answer phases — the token hash is never selected. */
const INVITE_COLS =
  // ⚠ One literal: supabase-js types a select by parsing it, and a `+` makes it a plain string.
  "id, created_at, requested_parts, parts_sent_at, releases_completed_at, intake_completed_at, application_sent_at, review_requested_at, approved_at, signing_opened_at, submitted_at, paper_application_recorded_at, paper_application_recorded_by, revoked_at";

export async function applicantChecklist(
  admin: SupabaseClient,
  orgId: string,
  driverId: string,
  // ⚠ A parameter rather than a `new Date()` inside, for `boardChecklists`' stated reason: the
  // §391.23(a)(2) three-year window is measured from the hire date or, for an applicant, from today
  // — so a function that read the clock itself could only be tested at a particular hour. Omitted,
  // it is the CARRIER's today (`carrierClock.ts`), never the UTC day.
  today?: string,
): Promise<HiringChecklistWithHow | ChecklistError> {
  // ⚠ First, and it is a membership check rather than a lookup: the service role would happily read
  // another org's rows for this id, so the 404 below is what makes every read after it safe to
  // believe. `hire_date` comes back in the same round trip because step 14 is the only thing that
  // reads it.
  const { data: driver } = await admin
    .from("drivers")
    .select("id, hire_date")
    .eq("id", driverId)
    .eq("org_id", orgId)
    .maybeSingle();
  if (!driver) {
    return { code: "not_found", message: "That applicant is not in this organization." };
  }

  // After the membership check, so a 404 costs the one read that decided it.
  const asOf = today ?? (await carrierToday(admin, orgId));
  const invitation = await readLiveInvitation(admin, orgId, driverId);

  const authorizations = await readAuthorizations(admin, orgId, driverId);
  const evidence = await checklistInputs(
    admin,
    orgId,
    [{ driverId, hiredAt: (driver as { hire_date: string | null }).hire_date, invitation, authorizations }],
    asOf,
  );
  // AS-6 (§4.5): plus how each finished step was done, read from the same inputs.
  const inputs = evidence.get(driverId)!.inputs;
  return nameTheOffice(admin, orgId, withHow(hiringChecklist(inputs), inputs));
}

/**
 * The LIVE invitation: the newest one that has not been REVOKED.
 *
 * ⚠ A driver can have several — a link that expired and was re-sent, or a rehire, which 0337 is
 * explicit must not merge with the first application. Reading the newest is the only answer that
 * stays right through both: an older row's stamps describe a hire that already happened or a link
 * that was replaced, and folding those would report last spring's progress as this week's.
 *
 * ⚠ **`revoked_at` was missing from this rule until B4 and that was a real divergence, not a
 * nicety.** `applicationIntake`'s `resolveInvitation` treats a revoked row as dead, and the
 * pipeline that draws the board beside this one has always skipped them. So the same driver could
 * be described by two different invitations on two adjacent surfaces — which is D-HM2's failure
 * named exactly: *the applicant can never be told they are waiting on us while the office is told
 * the opposite*. One rule, in the one place each caller reads it.
 *
 * A `.limit(1)` cannot express "newest unrevoked" in PostgREST without a filter, so the filter is
 * the `.is("revoked_at", null)` below rather than a slice taken afterwards.
 *
 * ⚠ Exported since C2b2 (2026-09-26): the travel writer (`applicantTravel.ts`) books against the
 * invitation this checklist folds, and a second copy of this rule is how the two would come apart.
 */
export async function readLiveInvitation(
  admin: SupabaseClient,
  orgId: string,
  driverId: string,
): Promise<ChecklistInvitation | null> {
  const { data: invites } = await admin
    .from("application_invitations")
    .select(INVITE_COLS)
    .eq("org_id", orgId)
    .eq("driver_id", driverId)
    .is("revoked_at", null)
    .order("created_at", { ascending: false })
    .limit(1);
  return ((invites ?? []) as ChecklistInvitation[])[0] ?? null;
}

/**
 * The signed instruments, whole rows.
 *
 * ⚠ `hasLiveAuthorization` needs `revokes` and `accepted_at` to work out which grant survives — 0215
 * revokes by writing a NEW row rather than by mutating one, so "what did we hold at the moment we
 * asked" stays answerable. A query that selected only `purpose` would report a revoked release as
 * live.
 */
async function readAuthorizations(
  admin: SupabaseClient,
  orgId: string,
  driverId: string,
): Promise<AuthorizationRow[]> {
  const { data } = await admin
    .from("driver_authorizations")
    .select("id, purpose, accepted_at, revokes, method, recorded_by")
    .eq("org_id", orgId)
    .eq("driver_id", driverId);
  return (data ?? []) as AuthorizationRow[];
}


/**
 * AS-6 (§4.5): "In the office · <date> · <name>". The fold says WHICH office user (an id off the evidence row);
 * the name is I/O, so it is looked up here, once for the whole checklist, and the id is not sent on. An unknown
 * or departed user reads "An office user" — the step stays done whatever the directory answers (`memberLabels`
 * is fail-open per person).
 */
async function nameTheOffice(admin: SupabaseClient, orgId: string, checklist: HiringChecklistWithHow): Promise<HiringChecklistWithHow> {
  const ids = Object.values(checklist.how).map((h) => h?.byUserId).filter((id): id is string => Boolean(id));
  const people = await memberLabels(admin, orgId, ids);
  const how: HiringStepHowMap = {};
  for (const [key, h] of Object.entries(checklist.how) as Array<[keyof HiringStepHowMap, NonNullable<HiringStepHowMap[keyof HiringStepHowMap]>]>) {
    const { byUserId, ...rest } = h;
    how[key] = byUserId ? { ...rest, by: labelOf(people.get(byUserId)) ?? "An office user" } : rest;
  }
  return { ...checklist, how };
}
