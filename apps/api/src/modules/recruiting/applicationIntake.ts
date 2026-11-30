import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { type CarrierWording, esignConsentRequired, ssnLast4 } from "@silvicom/shared";
import type { Env } from "../../env.js";
import { isSecretBoxConfigured, seal, secretAad } from "../../lib/secretBox.js";

/**
 * What every dead link is told, whatever killed it (see `resolveInvitation`): the token never existed,
 * it was revoked, its time ran out — or, since 1b-5, its invitation is a legacy one with no Part 1.
 * One sentence for all of them, because telling them apart is a probe.
 */
export const DEAD_LINK = { code: "invalid_link", message: "This application link is not valid. Ask for a new one." } as const;

/**
 * The applicant's side of hiring — an invitation, a certified application, four signed releases (H5).
 *
 * Everything here runs UNAUTHENTICATED, for somebody who is not yet anyone. The token is the entire
 * access-control story, so it is treated as a credential end to end: 256 bits of entropy, stored
 * only as a SHA-256, compared in constant time, expiring, and spent ONE PHASE AT A TIME — since 0225
 * the link is a session (D-APP1), not a fuse, because the driver who signs five releases and then
 * loses signal must find the same link still open at the next step.
 *
 * ── WHAT THIS REFUSES TO DO WITH A DRAFT DISCLOSURE ────────────────────────────────────────────
 * Every instrument in `DISCLOSURES` is `v0-draft` placeholder text pending counsel (Q-H3), and this
 * service will not put a real person's signature under it. The refusal is tied to the version string
 * rather than to a feature flag on purpose: when real wording lands the versions become `v1` and the
 * gate opens by itself. A flag would have to be remembered, and what would need remembering is "stop
 * collecting signatures on text no lawyer has read".
 *
 * ⚠ **Since 2026-08-23 that refusal covers SUBMITTING too, not only signing** — see
 * `WORDING_NOT_FINAL`, which moved to `applicationSubmit.ts` with the rest of the filing half in
 * A5b and is unchanged. Until then the ceremony was blocked and the certification was not, so the
 * one document the whole link exists to produce could be filed without the consent §390.32(d)
 * requires behind it.
 *
 * ── WHAT IS HERE, AND WHAT IS NEXT DOOR ───────────────────────────────────────────────────────
 * The SESSION: what a presented token resolves to, which phases it has spent, and what may be asked
 * of it. `applicationSubmit.ts` holds the one phase that ends the session — the certified filing and
 * everything that has to be true before it may happen. ⚠ The dependency runs ONE WAY, submission to
 * session, the same rule `applicationReleases.ts` states for the ceremony.
 */

export type IntakeError = { code: string; message: string };
export const isIntakeError = (v: object): v is IntakeError => "code" in v;

/** 256 bits. The link is the only thing guarding a form that accepts a date of birth and an SSN. */
export function mintInvitationToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashInvitationToken(token) };
}

export const hashInvitationToken = (token: string): string =>
  createHash("sha256").update(token, "utf8").digest("hex");

/** Constant-time compare of two hex digests — never `===` on anything derived from a secret. */
function hashEquals(a: string, b: string): boolean {
  const ba = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/**
 * The invitation as the public surface sees it — a session with dated phase stamps (D-APP1, 0225).
 *
 * `used_at` is deliberately absent: 0225 made `submitted_at` the fact and left `used_at` behind as a
 * mirror for three staff-facing readers that A5 removes. A path that folded on both would have two
 * sources of truth for the same question, which is exactly what 0225's header says is tolerated only
 * on the staff side and only until A5.
 */
interface InvitationRow {
  id: string;
  org_id: string;
  driver_id: string;
  token_hash: string;
  /**
   * The SECOND hash (A5b, D-AX15, 0345). Minted at approval until AF5; since AF5 minted, and
   * re-minted on every press, by the office's Open signing (`open_packet_signing`, 0369), and handed
   * back on the office's screen rather than emailed (D-AF3). Since C3s3a (D-AW14) the press is Send for
   * signing, and the link goes to the applicant's phone by email and text instead.
   */
  sign_token_hash: string | null;
  /**
   * The THIRD hash (Q-AW29, 0378): the one a text carries, minted when a link-bearing text is sent —
   * at once, or by the outbox's drain hours later — so a queued text never rotates the email's link.
   */
  sms_token_hash?: string | null;
  expires_at: string;
  revoked_at: string | null;
  /** AS-2 (0671): what the link was sent for. NULL = the full application; otherwise only these parts. */
  requested_parts?: string[] | null;
  /** 15 U.S.C. 7001(c) consent recorded (A4 sets it; nothing sets it yet). */
  consented_at: string | null;
  /** All four APPLICATION_RELEASE_ORDER instruments signed (A5 sets it). */
  releases_completed_at: string | null;
  /**
   * The office sent the application form (AF4, D-AF5, 0365). Until it does, the link carries the
   * permissions only: the draft save, the hand-over and the two application-only photographs refuse
   * `application_not_sent`.
   */
  application_sent_at: string | null;
  /** The driver has finished and handed it to the office (F4) — `requestReview` stamps it. */
  review_requested_at: string | null;
  /** The office has read it and corrected what it corrected (F4). Signing waits for the next stamp. */
  approved_at: string | null;
  /**
   * The office opened packet signing, in person (AF5, D-AF3, 0369). `record_packet_mark` refuses
   * DR036 until it is set, and `recordPacketMark` refuses `packet_not_opened` before reaching it.
   */
  signing_opened_at: string | null;
  /**
   * Part 1 finished (D-AW1, 0376) — stamped once by `complete_applicant_intake`. ⚠ Optional for the
   * reason the handbook stamps below are: a select written before 0376 reads `undefined`.
   */
  intake_completed_at?: string | null;
  /** The certified §391.21 application filed — stamped inside `submit_driver_application`. */
  submitted_at: string | null;
  /**
   * The signed handbook was filed (0374, HANDBOOK-SIGNING-PLAN.md). ⚠ Optional: a row read by a select
   * written before 0374 reads `undefined`, never throws. Its opening is `signing_opened_at` (D-AW16).
   */
  handbook_filed_at?: string | null;
  /**
   * D-AW14 (0376, read since C3s3a): the sent sign link's own end, 72 hours from the office's Send for
   * signing, and the wrong dates of birth presented on it. Null / 0 on every invitation never sent one.
   * A sign token never exists without it (C3s3a writes the end before every mint; production had 0 sign
   * tokens without one on 2026-09-29), so M2a reads a sign token with no end as dead (§8.6 item 4).
   * ⚠ Optional for the handbook stamps' reason.
   */
  sign_link_expires_at?: string | null;
  unlock_failures?: number;
  /**
   * §11 D-RS3 (0550): the carrier questions this applicant must answer, stamped at the first Send. Null —
   * or absent, from a fixture or select written before 0550 — means the definition's own flags decide.
   */
  required_questions?: string[] | null;
  /**
   * §15.3 D-CQ2 (0567): the carrier-written questions this applicant is asked, stamped at the first Send.
   * Null — or absent — means none. Read through `carrierStampOf`, never trusted raw.
   */
  carrier_questions?: unknown;
  /**
   * WHICH hash the presented token matched — set by `resolveInvitation`, never read from the row. The
   * three doors open the same session (A5b), and until C3s3a nothing needed to tell them apart; the
   * sent link's 72 hours and its unlock counter are that link's, not the invitation's (D-AW14).
   */
  door?: InvitationDoor;
}

/** `invite` = `token_hash`, `sign` = `sign_token_hash`, `text` = `sms_token_hash` (0378). */
export type InvitationDoor = "invite" | "sign" | "text" | "documents";

/**
 * Did this token come through a door the office's Send for signing governs? (D-AW14, C3s3a)
 *
 * The sign door, and the TEXT door once signing has been sent: the signing text carries a link on the
 * text token (0378 — minted when the text goes, so a text queued overnight never rotates the emailed
 * link), and a text-door link minted earlier for the application is capped with it, which only ever
 * shortens a link whose texts `stillWanted` stopped sending at approval. The invite door keeps D-APP16's
 * rule — no counter, the invitation's own expiry — see `SIGN_LINK_UNLOCK_LIMIT`'s note for why.
 *
 * ⚠ The sign door is a sent door ALWAYS, the text door only once signing is sent (M2a, §8.6 item 4).
 * Before C3s3a a sign link opened on the office's screen had no end of its own and kept the invitation's
 * expiry; none is left, so a sign token with no end now answers as a lapsed one rather than as a link
 * with no 72 hours. The text door still lives on the invitation's expiry before signing: it is the link
 * the application's own texts carry.
 */
export const isSentSignDoor = (row: Pick<InvitationRow, "door" | "sign_link_expires_at">): boolean =>
  row.door === "sign" || (row.door === "text" && Boolean(row.sign_link_expires_at));

/** Has the sent link's 72 hours run out — or, on the sign door, was it never given any? */
const sentLinkLapsed = (row: Pick<InvitationRow, "sign_link_expires_at">, now: Date): boolean =>
  !row.sign_link_expires_at || Date.parse(row.sign_link_expires_at) <= now.getTime();

/** What `GET /:token` hands the page so it can open where the driver stopped. */
export interface InvitationPhases {
  consentedAt: string | null;
  /**
   * D-AW1: Part 1 is finished. The page moves from Part 1's screens to the permissions on it; null on
   * every legacy invitation, which went straight from identity to the permissions.
   */
  intakeCompletedAt: string | null;
  releasesCompletedAt: string | null;
  /**
   * The two phases the office owns (F4, 0336).
   *
   * ⚠ They are on the APPLICANT's payload because the applicant's page cannot otherwise tell the
   * three states apart that look identical to it: still filling it in, waiting for the carrier, and
   * asked to sign. Before these were served, a driver who had finished saw the same screen as one who
   * had never started, and the only thing that changed between them was a stamp they could not see.
   */
  reviewRequestedAt: string | null;
  approvedAt: string | null;
  submittedAt: string | null;
  /** AF4: the office sent the form. The page shows "we have your permissions" until it has. */
  applicationSentAt: string | null;
  /** AF5: the office opened signing. The page shows "you sign in our office" until it has. */
  signingOpenedAt: string | null;
  /**
   * AS-2 (0671, D-AS9): what the office sent this link for. NULL = the full application. The page (AS-3)
   * opens only these parts, and skips any whose step is already done in the office (D-AS7).
   */
  requestedParts: string[] | null;
  /**
   * AS-5 (D-AS6, D-AS7): when the office recorded the applicant's application signed in ink. The page ends
   * the link after Part 1 and the permissions instead of waiting for a form nobody will send.
   */
  paperApplicationAt: string | null;
}

export const phasesOf = (row: {
  requested_parts?: string[] | null;
  consented_at: string | null;
  intake_completed_at?: string | null;
  releases_completed_at: string | null;
  application_sent_at?: string | null;
  review_requested_at?: string | null;
  approved_at?: string | null;
  signing_opened_at?: string | null;
  submitted_at: string | null;
  paper_application_recorded_at?: string | null;
}): InvitationPhases => ({
  consentedAt: row.consented_at,
  intakeCompletedAt: row.intake_completed_at ?? null,
  releasesCompletedAt: row.releases_completed_at,
  applicationSentAt: row.application_sent_at ?? null,
  reviewRequestedAt: row.review_requested_at ?? null,
  approvedAt: row.approved_at ?? null,
  signingOpenedAt: row.signing_opened_at ?? null,
  submittedAt: row.submitted_at,
  requestedParts: row.requested_parts ?? null,
  paperApplicationAt: row.paper_application_recorded_at ?? null,
});

/**
 * Which of the invitation's hashes does the presented token match, if any? (A5b, D-AX15; the door since C3s3a)
 *
 * ⚠ `hashEquals` on both, never `===`, and the reason is the same for the second column as for the
 * first: anything derived from a secret compared byte-by-byte with early exit is a timing oracle. The
 * repository's tests cannot see that property — replacing `timingSafeEqual` with `===` here leaves
 * the whole api suite green, measured when this module was split — so it is kept by reading.
 *
 * The `||` does leak WHICH hash matched, in timing. That is not a secret: both tokens were emailed to
 * the same person, and a caller who presents one already knows which one they hold.
 */
/** A stored hash may be compared only when it is a real digest — see the note inside. */
const isHash = (v: unknown): v is string => typeof v === "string" && v.length > 0;

function presentedTokenMatches(
  row: Pick<InvitationRow, "token_hash" | "sign_token_hash" | "sms_token_hash">,
  hash: string,
): InvitationDoor | null {
  if (hashEquals(row.token_hash, hash)) return "invite";
  /**
   * ⚠ A truthiness check, and `!== null` was not enough — measured, it broke
   * `applicationCopy.test.ts`'s *"signs nothing for a token that is not this invitation's"*. Most
   * invitations have never been approved and carry no sign token, and "no sign token" arrives as
   * `null` from a query that selected the column and as `undefined` from one that did not.
   * `hashEquals` would then decode a non-string and either throw or compare nothing, so a missing
   * column could decide a token's fate. Nothing but a real hex digest may reach the compare.
   */
  if (isHash(row.sign_token_hash) && hashEquals(row.sign_token_hash, hash)) return "sign";
  // Q-AW29: the text's own link. Same rule, same reason — most invitations have never been texted one.
  return isHash(row.sms_token_hash) && hashEquals(row.sms_token_hash, hash) ? "text" : null;
}

/**
 * Resolve a presented token to a live invitation.
 *
 * Looked up BY HASH — the plaintext never touches a query — and then compared again in constant
 * time. The second compare is not redundant paranoia about the index: it keeps the code honest if
 * somebody later widens the lookup, and it costs a microsecond on a path that runs once per hire.
 *
 * ── ⚠ THREE DOORS, ONE INVITATION (A5b, D-AX15; Q-AW29) ──────────────────────────────────────
 * Somebody later did widen the lookup. `token_hash` is the link the applicant was invited with;
 * `sign_token_hash` was minted when the office approved, so the approval email could carry a link of
 * its own (0345); since AF5 it is minted when the office opens signing in person, and shown on the
 * office's screen (D-AF3, 0369). Either opens this invitation and both keep working — the amendment
 * to D-AX14 is that the sign link ADDS a door rather than moving one. Since Q-AW29 (0378) there is a
 * THIRD, `sms_token_hash`: the link a text carries, minted when the text is actually sent, so a text
 * that waited overnight for its window never rotates the link the email and the office's screen hold.
 *
 * ⚠ The `.or()` interpolates a value derived from the caller, which is normally how a filter becomes
 * an injection. It is safe by construction and only by construction: `hashInvitationToken` returns a
 * SHA-256 hex digest, so `hash` is 64 characters of `[0-9a-f]` whatever was presented. Nothing else
 * may be interpolated into this filter.
 *
 * ⚠ `.maybeSingle()` answers `dead` if two rows somehow matched — a sign token colliding with another
 * invitation's invite token. At 256 bits that will not happen, and the failure mode if it did is a
 * refusal rather than the wrong person's application.
 *
 * Every failure returns the SAME refusal. "Expired" and "no such invitation" are different facts and
 * telling them apart is a probe: an anonymous caller learning that a token EXISTED has learned
 * something about a person applying for a job.
 *
 * ── WHAT IT NO LONGER REFUSES (A1, D-APP1) ────────────────────────────────────────────────────
 * A spent phase. Until 0225 this function killed the token the moment the application was submitted,
 * and `POST /:token/release` — the endpoint that records the driver's own signature on each
 * instrument — resolves through here, so submitting closed the door on the signing `ApplyPage.vue`
 * had promised. Only `revoked_at` and `expires_at` make the whole session dead now; a phase already
 * spent is refused by the write path that owns it, with its own answer, and the other phases stay
 * reachable through the same link.
 *
 * ── ⚠ AND ONE THING IT REFUSES BY DOOR (D-AW14, C3s3a) ─────────────────────────────────────────
 * A link the office SENT for signing ends 72 hours after the press (`sign_link_expires_at`), whatever
 * the invitation's own expiry says — the same neutral refusal, since a lapsed link is still a probe.
 */
export async function resolveInvitation(
  admin: SupabaseClient,
  token: string,
  now: Date,
): Promise<InvitationRow | IntakeError> {
  const hash = hashInvitationToken(token);
  const { data } = await admin
    .from("application_invitations")
    .select(
      "id, org_id, driver_id, token_hash, sign_token_hash, sms_token_hash, expires_at, revoked_at, requested_parts, consented_at, "
      + "intake_completed_at, releases_completed_at, application_sent_at, review_requested_at, approved_at, signing_opened_at, "
      + "submitted_at, handbook_filed_at, sign_link_expires_at, unlock_failures, required_questions, carrier_questions",
    )
    .or(`token_hash.eq.${hash},sign_token_hash.eq.${hash},sms_token_hash.eq.${hash}`)
    .maybeSingle();
  const row = data as InvitationRow | null;
  const dead = DEAD_LINK;
  const door = row ? presentedTokenMatches(row, hash) : null;
  if (!row || !door) return dead;
  if (row.revoked_at) return dead;
  if (Date.parse(row.expires_at) <= now.getTime()) return dead;
  const resolved = { ...row, door };
  if (isSentSignDoor(resolved) && sentLinkLapsed(resolved, now)) return dead;
  // 1b-5 step 4 (APPLICATION-FIX-PLAN §7): an invitation with no Part 1 row is a LEGACY one, from before
  // C3a. Its form is retired and nobody is sent one, so it is a dead link on EVERY route, not only the
  // page's first read: a token that opened no page could otherwise still save a draft, sign a permission
  // and file. Read last, so a token that is dead for any other reason costs one query, as before.
  const { data: partOne } = await admin
    .from("application_intakes")
    .select("id")
    .eq("org_id", row.org_id)
    .eq("invitation_id", row.id)
    .maybeSingle();
  if (!partOne) return dead;
  return resolved;
}

/**
 * Resolve a DOCUMENTS-ONLY link's token (Q-AM19, 0608) — a resolver of its own, on purpose.
 *
 * ── WHY NOT A FOURTH BRANCH OF `resolveInvitation` ────────────────────────────────────────────
 * That function is what every route on the link calls, so a token it accepts can read a draft, answer
 * the date-of-birth question, sign a permission and mark the packet. This link must do none of those:
 * it is sent after the application's own link has lapsed, and it lives on its OWN end
 * (`docs_link_expires_at`), not the invitation's. A token that outlives the application and could do
 * everything the application's link does would undo the reason the application's link lapses. So the
 * token is known here and nowhere else, and only the photograph routes and the bundle call this.
 *
 * Same refusal as every dead link, for the same reason: expired, revoked and never-existed are one
 * answer. ⚠ The invitation's own `expires_at` is deliberately NOT read.
 */
export async function resolveDocumentsLink(
  admin: SupabaseClient,
  token: string,
  now: Date,
): Promise<(InvitationRow & { docs_link_expires_at: string }) | IntakeError> {
  const hash = hashInvitationToken(token);
  const dead = { code: "invalid_link", message: "This application link is not valid. Ask for a new one." };
  const { data } = await admin
    .from("application_invitations")
    .select(
      "id, org_id, driver_id, docs_token_hash, docs_link_expires_at, revoked_at, consented_at, intake_completed_at, "
      + "releases_completed_at, application_sent_at, review_requested_at, approved_at, signing_opened_at, submitted_at",
    )
    .eq("docs_token_hash", hash)
    .maybeSingle();
  const row = data as (InvitationRow & { docs_token_hash?: string | null; docs_link_expires_at?: string | null }) | null;
  // Compared again in constant time, and only a real digest may reach the compare (`presentedTokenMatches`).
  if (!row || !isHash(row.docs_token_hash) || !hashEquals(row.docs_token_hash, hash)) return dead;
  if (row.revoked_at) return dead;
  if (!row.docs_link_expires_at || Date.parse(row.docs_link_expires_at) <= now.getTime()) return dead;
  return { ...row, docs_link_expires_at: row.docs_link_expires_at, door: "documents" };
}

/**
 * The forensic context of whichever request is writing — who the record says did this, as far as an
 * unauthenticated caller can be said to be anyone.
 *
 * ⚠ It lives in the SESSION module rather than with the submission that named it, and that is
 * deliberate: `recordRelease`, `recordPacketMark` and `recordEsignConsent` all take one too. They
 * record acts rather than file documents, and moving this next to `submitApplication` would make
 * three modules that are not about submitting import the module that is.
 */
export interface SubmitContext {
  ip: string | null;
  userAgent: string | null;
}

/**
 * Seal the SSN, or decline to hold it (D-HIRE6).
 *
 * Returns the last four either way. The full value is stored ONLY as a secretBox envelope bound to
 * the org, and when sealing is not configured the full value is DROPPED rather than written in the
 * clear — a deployment without an encryption key must not be the deployment that keeps nine digits
 * readable in a jsonb column.
 */
export function sealSsn(env: Env, orgId: string, ssn: string | null | undefined): {
  last4: string | null;
  sealed: string | null;
} {
  if (!ssn) return { last4: null, sealed: null };
  if (!isSecretBoxConfigured(env)) return { last4: ssnLast4(ssn), sealed: null };
  return { last4: ssnLast4(ssn), sealed: seal(env, ssn, secretAad(orgId, "driver_ssn")) };
}

/**
 * The two refusals a LIVE link can give, one per spendable phase (D-APP1).
 *
 * Neither is `invalid_link`, and that is the point of A1: the neutral refusal exists so an anonymous
 * caller cannot learn that a token existed, and these two are only ever reached by a caller who
 * already holds a live one. Telling them what actually happened costs no privacy and saves them
 * asking the carrier for a replacement link that would fix nothing.
 */
export const ALREADY_SUBMITTED: IntakeError = {
  code: "already_submitted",
  message: "This application has already been sent. Reopen the link to see what the carrier received.",
};

/**
 * The form, before the office has sent it (AF4, D-AF5). Only a holder of a live link reaches this,
 * so it discloses nothing — and it says what is actually happening rather than "not valid", because
 * a driver told their link is broken asks the carrier for a new one that would change nothing.
 */
export const APPLICATION_NOT_SENT: IntakeError = {
  code: "application_not_sent",
  message: "The carrier has your permissions and will send you the application next.",
};

/**
 * §390.32(d): an electronic record satisfying a Part 300–399 document requirement must include proof
 * of consent per 15 U.S.C. 7001(c). §391.21 is such a requirement, so the consent is the first act on
 * the link and every other write path calls this before doing anything (A4, D-APP5).
 *
 * `null` means carry on. It refuses only when the consent could actually have been given — see
 * `esignConsentRequired`: an unpublished document cannot gate anything, because nobody could pass it.
 *
 * It lives HERE rather than beside the rest of A4 so the dependency runs one way: `esignConsent.ts`
 * needs `resolveInvitation`, and a service importing back from it would make a cycle out of two
 * modules that are only related by sequence.
 */
export const CONSENT_REQUIRED: IntakeError = {
  code: "esign_consent_required",
  message: "Agree to sign and receive these documents electronically before you go on.",
};

/**
 * ⚠ **No default, and the absence is load-bearing (2026-09-13).** There was one: `CODE_WORDING`,
 * the placeholders, under a comment asserting that a forgetful caller therefore failed CLOSED. That
 * is true of every other function that reads a version string — `releasesForApplicant`,
 * `recordRelease`'s own draft check, `applicationWordingIsDraft` — and it is exactly BACKWARDS here.
 * This gate refuses only while the consent CAN be given, so `v0-draft` means "do not ask", and a
 * caller that forgot the carrier's wording got no gate at all.
 *
 * It was not theoretical. `saveDraft`, `openSession` and `recordRelease` all forgot, and the tests
 * could not see it because they published by mocking `ESIGN_CONSENT.version` — a route production
 * cannot take, since 0338 publishes ROWS and leaves the constant at `v0-draft` for ever. Measured on
 * 2026-09-13 against a seeded `org_disclosures`: the draft save answered 200, and the release
 * signature answered **201** — a `driver_authorizations` row written for somebody who had never
 * agreed to sign electronically, which is the §390.32(d) hole A4 was built to close. Pinned by
 * "with the carrier's wording published as rows, and no consent given".
 *
 * So the parameter is required, and the type system is what now asks the question.
 */
export function requireEsignConsent(
  invitation: { consented_at: string | null },
  wording: CarrierWording,
): IntakeError | null {
  return esignConsentRequired(invitation.consented_at, wording.esignConsent) ? CONSENT_REQUIRED : null;
}
