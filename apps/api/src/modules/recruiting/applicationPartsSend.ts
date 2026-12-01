import type { SupabaseClient } from "@supabase/supabase-js";
import {
  FIRST_SEND_PARTS,
  canResendApplicationLink,
  permissionsNeedPartOne,
  renderApplicantEmail,
  type FirstSendPart,
  type HiringStepKey,
  type OfficeSendPart,
} from "@silvicom/shared";
import type { Env } from "../../env.js";
import { intakeState } from "./applicantIntake.js";
import { type ApplicationLinkError, type ApplicationLinkResult, resendOnInvitation, sendApplicationLinkAgain, stampFirstSend } from "./applicationLink.js";
import { isApplicationSendError, sendApplication } from "./applicationSend.js";
import { messageInputs } from "./messageWording.js";

/**
 * The office sends parts of the application on an applicant's live link (ADD-AND-SEND-PLAN.md AS-2,
 * D-AS1, D-AS9, D-AS12).
 *
 * ── WHAT IT DOES, IN ORDER ────────────────────────────────────────────────────────────────────
 *   1. Reads the live invitation, org-scoped, and refuses what cannot be sent on: revoked, finished
 *      (`canResendApplicationLink`), or a legacy link with no Part 1 row (its link opens nothing, 1b-5).
 *   2. Unions the parts into `requested_parts` through `add_invitation_parts` (0671) — a set-based write
 *      under the row's lock, never a client-composed array. A full link (NULL) already opens everything.
 *   3. Rotates the link and sends it (`resendOnInvitation`): the earlier link dies, the end date is moved
 *      out by the carrier's lifetime and never shortened, and the email is the carrier's INVITATION wording
 *      the first time anything is sent (an applicant added at the desk has never had a link) and the
 *      "new link" wording after that.
 *
 * ⚠ The form is sent by ITS OWN act (`sendApplication`, D-AS12), never re-implemented here. When the office
 * picks it (owner 2026-12-01), step 3 is that act instead of `resendOnInvitation`: it rotates the main token
 * too, and two rotations in one press would kill the first email's link (D-AS12's ⚠). One press, one link,
 * one email. A link the form has been sent on opens every part still to do (`partsLinkScreens`: not
 * partial once `applicationSentAt` is set), so every first-send part is recorded with it — `requested_parts`
 * then says what the link really opens. Packet signing and the videos keep their own panels.
 *
 * ⚠ The parts are written BEFORE the link is rotated. If the rotation then fails (`link_changed`), the
 * link the applicant already holds opens the new parts too, which is the office's intent; the reverse
 * order could mail a link that opens nothing new.
 */
const NOT_FOUND: ApplicationLinkError = { status: 404, code: "application_not_found", message: "That application is not in this organization." };
const REVOKED: ApplicationLinkError = { status: 409, code: "invitation_revoked", message: "This application was ended, so nothing can be sent on it." };
const FINISHED: ApplicationLinkError = { status: 409, code: "application_finished", message: "This application is finished. Send them a new one from their page." };
export const PART_ONE_FIRST: ApplicationLinkError = { status: 422, code: "part_one_first", message: "The permissions are signed after Part 1. Send Part 1 with them, or finish Part 1 in the office first." };
const LEGACY: ApplicationLinkError = { status: 409, code: "legacy_link", message: "This is an older link that opens nothing now. Send them the link again to open a new application." };

export interface ApplicationPartsSent extends ApplicationLinkResult {
  /** Only when the form was sent: the screening steps still open, which the form's act warns on (D-AF5). */
  warnings?: HiringStepKey[];
  /** What the link opens now — NULL for the full application. */
  requestedParts: string[] | null;
}

interface LiveInvitation {
  id: string;
  driver_id: string;
  email: string | null;
  expires_at: string;
  revoked_at: string | null;
  handbook_filed_at: string | null;
  requested_parts: string[] | null;
  intake_completed_at: string | null;
  parts_sent_at: string | null;
}

export async function sendApplicationParts(
  admin: SupabaseClient,
  env: Env,
  input: { orgId: string; userId: string; invitationId: string; parts: readonly OfficeSendPart[] },
  now: Date,
): Promise<ApplicationPartsSent | ApplicationLinkError> {
  const withForm = input.parts.includes("application");
  const firstParts: readonly FirstSendPart[] = withForm
    ? FIRST_SEND_PARTS
    : input.parts.filter((p): p is FirstSendPart => p !== "application");
  const { data } = await admin
    .from("application_invitations")
    .select("id, driver_id, email, expires_at, revoked_at, handbook_filed_at, requested_parts, intake_completed_at, parts_sent_at")
    .eq("org_id", input.orgId)
    .eq("id", input.invitationId)
    .maybeSingle();
  const inv = data as LiveInvitation | null;
  if (!inv) return NOT_FOUND;
  if (inv.revoked_at) return REVOKED;
  if (!canResendApplicationLink(inv)) return FINISHED;
  if (!(await intakeState(admin, input.orgId, inv.id)).v2) return LEGACY;
  if (permissionsNeedPartOne(firstParts, { partOneFinished: Boolean(inv.intake_completed_at), alreadyRequested: inv.requested_parts })) {
    return PART_ONE_FIRST;
  }

  const { data: parts, error } = await admin.rpc("add_invitation_parts", {
    p_org: input.orgId,
    p_invitation: inv.id,
    p_parts: [...firstParts],
  });
  if (error) {
    if (error.code === "AS001") return NOT_FOUND;
    if (error.code === "AS005") return REVOKED;
    return { status: 500, code: "send_failed", message: "Could not record what to send." };
  }
  const requestedParts = (parts ?? null) as string[] | null;

  // The first send of a link made by "Add" is an invitation, not a replacement — the applicant never had a
  // link, and the "your earlier link no longer works" wording would be false.
  // ⚠ Read from the SEND's own stamp (0679), never from `requested_parts`: the parts are written before the
  // link goes out, so a send that failed after `add_invitation_parts` (the form's act reads the checklist,
  // the settings and the carrier's questions in between) left them non-empty with nothing sent — and every
  // retry then mailed "your earlier link no longer works" to somebody who never had one, and never dated
  // the first send. `parts_sent_at` is written only after a link really went (review, 2026-12-01).
  // A full link (`requested_parts` NULL) was sent the moment it was made, so only a chosen-parts link can
  // still be unsent.
  const firstSend = inv.parts_sent_at == null && Array.isArray(inv.requested_parts);
  if (withForm) return sendWithForm(admin, env, input, inv.id, firstSend, requestedParts, now);
  const invitationMail = firstSend
    ? await messageInputs(admin, input.orgId, inv.driver_id, "invitation", null)
    : null;
  const sent = await resendOnInvitation(admin, env, { orgId: input.orgId, userId: input.userId, invitation: inv }, now, {
    auditAction: "compliance.application_parts_sent",
    auditMeta: { parts: [...input.parts], firstSend },
    ...(invitationMail
      ? { email: (_carrier: string, link: string, days: number) =>
          renderApplicantEmail("invitation", { ...invitationMail.vars, days }, link, invitationMail.wording) }
      : {}),
  });
  if ("status" in sent) return sent;
  if (firstSend) await stampFirstSend(admin, input.orgId, inv.id, now);
  return { ...sent, requestedParts };
}

/** Step 3 when the form is picked: the form's own act sends the one link (see the header). */
async function sendWithForm(
  admin: SupabaseClient,
  env: Env,
  input: { orgId: string; userId: string },
  invitationId: string,
  firstSend: boolean,
  requestedParts: string[] | null,
  now: Date,
): Promise<ApplicationPartsSent | ApplicationLinkError> {
  const sent = await sendApplication(admin, env, input.orgId, invitationId, input.userId);
  if (isApplicationSendError(sent)) {
    if (sent.code === "application_not_found") return NOT_FOUND;
    if (sent.code === "invitation_revoked") return REVOKED;
    if (sent.code === "already_filed") return FINISHED;
    return { status: 500, code: "send_failed", message: "Could not send the application." };
  }
  if (firstSend) await stampFirstSend(admin, input.orgId, invitationId, now);
  // `text: null`: the form's act texts only an applicant who agreed to texts, in its own outbox shape
  // (`sent.text`), which this panel does not show — the email and the link on screen are what it reads.
  return { invitation: { id: invitationId }, link: sent.link, delivery: sent.delivery, text: null, mode: "resent", requestedParts, warnings: sent.warnings };
}

/**
 * "Send the link again" on an applicant's record (Q-AX5), honouring an applicant added at the desk (AS-2).
 *
 * An added-only link (`requested_parts = '{}'`) has never been sent, so re-sending it would rotate a link
 * that opens nothing and mail the "your earlier link" wording to somebody who never had one. Its "again"
 * is the default first send instead — every first-send part, as the invitation (D-AS8's default). Every
 * other case is `sendApplicationLinkAgain`, unchanged.
 */
export async function sendLinkAgainHonouringParts(
  admin: SupabaseClient,
  env: Env,
  input: { orgId: string; userId: string; driverId: string },
  now: Date = new Date(),
): Promise<ApplicationLinkResult | ApplicationLinkError> {
  const { data } = await admin
    .from("application_invitations")
    .select("id, requested_parts, parts_sent_at")
    .eq("org_id", input.orgId)
    .eq("driver_id", input.driverId)
    .is("revoked_at", null)
    .order("created_at", { ascending: false })
    .limit(1);
  const live = ((data ?? []) as Array<{ id: string; requested_parts: string[] | null; parts_sent_at: string | null }>)[0];
  // Never sent = no first-send stamp (see `sendApplicationParts`): a send that failed after its parts were
  // written is still the applicant's FIRST send, so "again" here must be the invitation, not a replacement.
  if (live && live.parts_sent_at == null && Array.isArray(live.requested_parts)) {
    return sendApplicationParts(admin, env, { ...input, invitationId: live.id, parts: FIRST_SEND_PARTS }, now);
  }
  return sendApplicationLinkAgain(admin, env, input, now);
}
