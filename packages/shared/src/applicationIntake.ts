import { z } from "zod";
import { recordId } from "./recordId.js";
import { FIRST_SEND_PARTS } from "./applicationParts.js";
import { driverApplicationSchema, type ApplicationEmployer, type DriverApplication } from "./applicationContract.js";
import {
  AUTHORIZATION_PURPOSES,
  DISCLOSURES,
  ESIGN_CONSENT,
  isDraftDisclosure as isDraft,
  type AuthorizationPurpose,
} from "./authorizationContract.js";

/**
 * The applicant-facing intake — invitation, submission, and what a submission becomes (H5).
 *
 * ── THE INVITATION IS A CREDENTIAL ─────────────────────────────────────────────────────────────
 * The link is the only thing between an anonymous request and a form that accepts a date of birth
 * and a Social Security number, so it is generated with 256 bits of entropy, stored only as a
 * SHA-256, spent on first successful submission, and expires. `invites.token` (0033) is the
 * counter-example this deliberately does not follow: it is stored in plaintext and never presented,
 * which is safe only because it is inert.
 *
 * ── WHY THE TTL IS SHORT BY DEFAULT AND BOUNDED ABSOLUTELY ─────────────────────────────────────
 * A hiring conversation is days, not months. Fourteen days covers "I'll do it this weekend" twice
 * over; the 60-day ceiling exists because an invitation that outlives the vacancy is a live
 * credential nobody is thinking about any more.
 */

export const INVITE_TTL_DAYS_DEFAULT = 14;
export const INVITE_TTL_DAYS_MAX = 60;

export const applicationInviteCreateSchema = z.object({
  driver_id: recordId(),
  /** Where the link is being sent, recorded so a recruiter can see who was invited. */
  email: z.email().max(200).nullish(),
  /**
   * This one link's lifetime, overriding the carrier's (Q-AW41). No default here since S2: absent means
   * "the carrier's setting", which only the api can read — a `.default(14)` would silently override it.
   */
  expires_in_days: z.coerce.number().int().min(1).max(INVITE_TTL_DAYS_MAX).optional(),
  /**
   * Invite by text as well (Q-AW55, D-SMS11). The number the recruiter typed, and the attestation
   * that the applicant ASKED for it — `z.literal(true)`, so a number without the box is refused at the
   * door rather than texted on nothing: the attestation is what the consent row records, and a text
   * with nothing behind it is the one the toll-free verification was granted on the promise of never
   * sending. The api normalises and refuses the number itself (`normaliseUsPhone`); this only bounds it.
   */
  text_invite: z.object({
    phone: z.string().min(7).max(40),
    applicant_asked: z.literal(true),
  }).optional(),
  /**
   * What the link opens (ADD-AND-SEND-PLAN D-AS1, D-AS8, D-AS12). Absent = the full application, exactly
   * as before. `[]` = "Add" only: the invitation exists, so paper permissions recorded at the desk attach
   * to it, and nothing is sent — no email, no text, no link on screen. Otherwise exactly these first parts.
   */
  parts: z.array(z.enum(FIRST_SEND_PARTS)).max(FIRST_SEND_PARTS.length).optional(),
}).refine((b) => !(b.parts?.length === 0 && b.text_invite), {
  message: "Nothing is sent when only adding the applicant, so there is no link to text.",
  path: ["text_invite"],
});
export type ApplicationInviteCreate = z.infer<typeof applicationInviteCreateSchema>;

/**
 * May the office send this invitation's link again, on the SAME invitation (Q-AX5, C2e)?
 *
 * One invitation carries the applicant through three visits (D-AW1): Part 1, the application, and the
 * handbook after the application is filed. So a filed application is NOT a finished link — the driver
 * still needs it for the handbook — and re-sending it keeps everything they have done. Only two states
 * end a link for good: the office revoked it, or the handbook — its last use — is filed. Expired is
 * not one of them: a re-send revives it, as the handbook's "Extend the driver's link" does (A-2).
 *
 * The API refuses by this rule and the office's card offers the button by it, so the two cannot
 * disagree about which button the office sees.
 */
export const canResendApplicationLink = (invitation: {
  revoked_at: string | null;
  handbook_filed_at?: string | null;
}): boolean => invitation.revoked_at === null && !invitation.handbook_filed_at;

/**
 * §391.21(b)(2) requires the Social Security number on the application (D-HIRE6).
 *
 * Nine digits, and nothing clever: no formatting accepted, because a value that arrives three ways
 * is a value stored three ways, and this is the one field in the product where a duplicate in the
 * wrong format is a second copy of the worst thing we hold. Optional in the schema — a carrier whose
 * MVR vendor accepts the last four should be able to collect nothing more, and that has to be the
 * easy configuration rather than a discipline somebody remembers.
 */
export const ssnSchema = z.string().regex(/^\d{9}$/, "A Social Security number is nine digits");

/** The four digits that may be stored in the clear. Everything else is sealed or discarded. */
export const ssnLast4 = (ssn: string): string => ssn.slice(-4);

/**
 * The SSN as everyone but a holder of "See the full SSN" reads it (Q-AM17/Q-AM20): the last four behind
 * the number's own shape. One definition for the office card, the stored packet and the preview.
 */
export const maskSsn = (last4: string): string => `•••-••-${last4}`;

/** All nine, as the paper writes them: `123-45-6789`. For the reader allowed them. */
export const formatSsn = (nine: string): string => `${nine.slice(0, 3)}-${nine.slice(3, 5)}-${nine.slice(5)}`;

/**
 * `POST /api/public/application/:token/ssn` — the SSN, entered in the form (Q-AM3, 0589). Typed with
 * dashes or spaces as people write it; stored as the nine digits `ssnSchema` takes. Its own request,
 * never the draft's (D-APP3).
 */
export const applicantSsnSchema = z
  .object({ ssn: z.string().transform((v) => v.replace(/[\s-]/g, "")).pipe(ssnSchema) })
  .strict();
export type ApplicantSsn = z.infer<typeof applicantSsnSchema>;

export const applicationSubmitSchema = z.object({
  application: driverApplicationSchema,
  ssn: ssnSchema.nullish(),
});
export type ApplicationSubmit = z.infer<typeof applicationSubmitSchema>;

/**
 * One release, signed by the applicant.
 *
 * A separate call per instrument, which is D-HIRE3 expressed in the transport: FCRA §604(b)(2)
 * requires the disclosure to be "in a document that consists SOLELY of the disclosure", and a
 * request body carrying five consents at once is one document carrying five consents. The applicant
 * sees one, signs one, sends one.
 */
export const applicationReleaseSchema = z.object({
  purpose: z.enum(AUTHORIZATION_PURPOSES),
  signed_name: z.string().min(1).max(200),
  /** ESIGN intent, affirmed on the instrument itself — not inherited from the application. */
  esign_consent: z.literal(true),
});
export type ApplicationRelease = z.infer<typeof applicationReleaseSchema>;

/**
 * One mark on the carrier's packet, applied at one stop (P5, D-PKT6).
 *
 * ── WHY THIS IS A SECOND SCHEMA AND NOT A PURPOSE ON THE ONE ABOVE ────────────────────────────
 * The releases are INSTRUMENTS: each carries its own disclosure text, its own version and its
 * own §604(b)(2) obligation to be the only thing in its document. A packet mark is a PLACE on paper
 * the carrier's lawyers drew — twenty-two of them, six of which sit on pages whose instrument the
 * applicant has already signed on their phone. Putting them in `AUTHORIZATION_PURPOSES` would grow
 * a legal vocabulary with twenty-two entries that are not legal bases for anything.
 *
 * ── WHAT THE REQUEST MAY SAY, AND WHAT IT MAY NOT ─────────────────────────────────────────────
 * `placement_id` names a stop and `signed_name` is the mark being applied. Everything else about
 * what was signed — the page, the line on it, the sentence the driver was shown — is composed
 * server-side from `PACKET_PLACEMENTS`, which is 0092's rule for `hazmat_reviews.attestation` and
 * 0215's for `disclosure_text`, applied again: a client-authored account of what somebody agreed to
 * is worth nothing in the audit it exists for.
 *
 * ⚠ **`signed_name` travels on every stop even though the driver adopts it once.** The adoption is
 * a screen, and a screen is not a guarantee — a second tab, a replayed request or a rebuilt client
 * could each send a different name. The server pins it instead: the first mark on a link fixes the
 * name, and `record_packet_mark` refuses any later one that disagrees. "Adopted once" is then a fact
 * about the filed document rather than a promise about the UI, which is what the owner asked for
 * when he said the driver signs once and is directed to each place.
 *
 * ⚠ **Per KIND since 0340, because there are two adopted marks and not one** (Q-PKT8, D-PKT6).
 * `p05`, `p06` and `p09` take initials, which are *"a SECOND adopted mark and not an abbreviation of
 * the first"* — so the pin reads the first row of the kind being filed. Under 0339 it read the first
 * row of any kind, and a client correctly sending initials was refused at its third stop.
 */
export const applicationPacketMarkSchema = z.object({
  placement_id: z.string().min(1).max(20),
  signed_name: z.string().min(1).max(200),
  /** ESIGN intent, affirmed at the stop — the same rule the releases follow. */
  esign_consent: z.literal(true),
});
export type ApplicationPacketMark = z.infer<typeof applicationPacketMarkSchema>;

/**
 * ── THE SAVED DRAFT (A2, D-APP2) ──────────────────────────────────────────────────────────────
 *
 * A partial, unvalidated snapshot of the form. Deliberately NOT `driverApplicationSchema.partial()`:
 * a draft holds half-typed strings — a `date_of_birth` that is currently `"198"` — and running the
 * regulated schema over them would refuse to save exactly the states worth saving. The contract is
 * applied at submit, where the applicant certifies the answers as true and complete.
 */
export const DRAFT_PAYLOAD_MAX_BYTES = 128 * 1024;

/**
 * The one key a draft may never carry (D-APP3).
 *
 * §391.21(b)(2)'s Social Security number is collected in the final step and travels straight into
 * `sealSsn` at submit. `application_drafts.payload` is plain jsonb in a prunable table; nine digits
 * do not go in it, ever. This is a REFUSAL and not a filter: the client never places the key in the
 * draft object at all (`toDraftPayload`, pinned by a test), so a payload that carries one is a
 * client regression, and the only useful response to a client regression is a loud one.
 */
export const applicationDraftSaveSchema = z.object({
  payload: z
    .record(z.string(), z.unknown())
    .refine((p) => !("ssn" in p), { message: "A draft may not carry a Social Security number" }),
  /** The furthest section reached. A3 defines the vocabulary; until then this is free text. */
  section: z.string().min(1).max(64).nullish(),
  /**
   * The draft's revision this tab last read or saved (AW10, C3d1b; 0376's `application_drafts.revision`),
   * 0 for no draft yet. A save carrying a stale one is refused 409 `draft_revision_conflict`, so a tab or
   * a replayed device copy can never write over a newer save — another tab's, or the office's correction.
   *
   * Required since M2a (§8.6 item 3). It was optional while a page loaded before C3d1b might still be
   * open and send none; every page since reads it from the bundle, which always serves one. With no
   * caller left, 0376's 5-argument `save_application_draft` is dropped by M2b.
   */
  revision: z.number().int().min(0),
});
export type ApplicationDraftSave = z.infer<typeof applicationDraftSaveSchema>;

/**
 * Releasing a saved draft to the person who typed it (D-APP16).
 *
 * The link is a session now and A10 re-sends it in a nudge email, so a forwarded email or a shared
 * phone would otherwise read a half-typed application. One low-friction check closes it: the date of
 * birth, which is among the first things the form asks, which the driver always knows, and which is
 * precisely the field whose exposure the gate exists to prevent. A second factor would be security
 * theatre bought with abandonment.
 */
export const applicationDraftUnlockSchema = z.object({
  date_of_birth: z.string().min(1).max(32),
  /**
   * U2 (0604): "remember this phone". A right answer then also returns a device token, and the next
   * visit on that device is not asked (`applicationTrustedDeviceContract.ts`). Absent means no.
   */
  remember_device: z.boolean().optional(),
});
export type ApplicationDraftUnlock = z.infer<typeof applicationDraftUnlockSchema>;

/**
 * The date of birth a draft is currently carrying, if any — trimmed, or null.
 *
 * Reads the payload structurally rather than trusting a type: the draft is unvalidated by design, so
 * `date_of_birth` may be absent, empty, half-typed or not a string at all, and every one of those
 * means "no date of birth has been typed yet".
 */
export function draftDateOfBirth(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const value = (payload as Record<string, unknown>).date_of_birth;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/**
 * Is this draft's body gated?
 *
 * Before a date of birth is typed there is nothing sensitive to protect, so no gate is shown — the
 * driver who is one field into the form is not asked to prove who they are. The gate appears exactly
 * when the thing it protects does.
 */
export const draftIsLocked = (payload: unknown): boolean => draftDateOfBirth(payload) !== null;

/**
 * Is this disclosure wording still a draft?
 *
 * ⚠ Moved to `authorizationContract.ts` in A4 and re-exported here, so the callers that have always
 * imported it from this module keep working. There were two predicates — this one
 * (`startsWith("v0")`, the enforcement path) and `disclosuresAreDraft` (`endsWith("-draft")`, what
 * the UI reads) — agreeing on every string in use and diverging on the first careless one:
 * `"v1-draft"` would have been enforced as final and displayed as draft. The union of both now lives
 * beside the documents it judges. A0's checklist item for this is done.
 */
export { isDraftDisclosure } from "./authorizationContract.js";

/**
 * Purposes an applicant is asked to sign, in the order they are presented.
 *
 * ⚠ **Five since 2026-09-24, and the fifth reverses D-REC4 (D-AF4, `APPLICANT-FLOW-PLAN.md`).**
 * D-REC4 kept `clearinghouse` off this list while the catalogue's text behind it described the FULL
 * query, whose consent the driver gives inside FMCSA's portal. Since 2026-09-13
 * (`clearinghouseConsent.ts`, D-WORD1) that text is the LIMITED-query consent — which the carrier
 * itself must obtain in writing or electronically (§382.703(a)) and needs for every annual query
 * (§382.701(b)). It is asked for last, after the four releases the carrier's own packet carries.
 *
 * ⚠ The full query's consent is still given in FMCSA's portal and nothing here stands in for it:
 * the `clearinghouse` STEP in `hiringSteps.ts` records that query's result, not this signature.
 *
 * ⚠ **Six since 2026-09-25 (D-MVR1, `MVR-RELEASE-AND-TEMPLATES-PLAN.md`).** `mvr` is the carrier's
 * packet page 19, moved here out of the application so the MVR step can see it; page 19's two driver
 * lines are withdrawn from packet signing (`PACKET_WITHDRAWALS`) so it is never signed twice. It
 * follows `psp`, the other driving-history release. A link whose five were complete before it joined
 * is NOT reopened — `record_driver_release` refuses a closed ceremony (DR022) and later phases build
 * on that stamp — so its MVR release is recorded on paper by the office.
 */
export const APPLICATION_RELEASE_ORDER: readonly AuthorizationPurpose[] = [
  "fcra_disclosure",
  "psp",
  "mvr",
  "previous_employer",
  "drug_alcohol",
  "clearinghouse",
];

/**
 * Does a link hold every permission the application needs, by whatever method each was given? The
 * office's paper path closes the ceremony on this (AS-0, `closeReleasesIfAllOnFile`).
 */
export const allReleasesOnFile = (purposes: readonly string[]): boolean =>
  APPLICATION_RELEASE_ORDER.every((p) => purposes.includes(p));

/**
 * Is any wording the APPLICANT'S PATH depends on still unreviewed? (2026-08-23.)
 *
 * ── WHY THIS IS NOT `disclosuresAreDraft()` ───────────────────────────────────────────────────
 * Until 2026-09-24 the catalogue held one instrument no applicant was asked to sign, `clearinghouse`,
 * and gating the applicant's submission on it would have made the driver's path wait on a document
 * the driver had nothing to do with. D-AF4 put it on the path, so today the two predicates judge the
 * same five instruments. ⚠ Keep this one anyway: its scope is DEFINED as what the path touches, and
 * the next purpose added to the catalogue for an office-only workflow must not start holding
 * applicants' submissions by being added.
 *
 * So the scope is exactly the six things that path touches: the 7001(c) consent that makes the
 * electronic record a record at all, and the five releases the ceremony collects.
 *
 * ⚠ **The carrier's own published wording is passed IN** (0338). The default is the code's
 * placeholders, and that default is safe HERE — a caller that forgets gets `v0-draft` and therefore
 * a refusal, never an accidental opening.
 *
 * ⚠⚠ **Do not read that as a general rule; it was, and it cost a §390.32(d) hole.** The same
 * sentence stood over the same default in `requireEsignConsent`, where the polarity is inverted:
 * that gate refuses only while the consent CAN be given, so a placeholder version means "do not
 * ask" and a forgetful caller got no gate at all. Three write paths were in exactly that position
 * from A4 until 2026-09-13, invisible because the tests published by mocking the constant rather
 * than by inserting the `org_disclosures` row production writes. A default is safe or open
 * depending on which way the predicate points, and every one of them has to be argued on its own.
 *
 * ⚠ **It lives here rather than beside `DISCLOSURES` because of the direction of the imports.**
 * `APPLICATION_RELEASE_ORDER` is application vocabulary; `authorizationContract.ts` knows nothing
 * about applications and must keep not knowing, or the catalogue starts depending on one of its
 * consumers.
 */
export const applicationWordingIsDraft = (
  wording: { disclosures: typeof DISCLOSURES; esignConsent: typeof ESIGN_CONSENT } = {
    disclosures: DISCLOSURES,
    esignConsent: ESIGN_CONSENT,
  },
): boolean =>
  isDraft(wording.esignConsent.version)
  || APPLICATION_RELEASE_ORDER.some((p) => isDraft(wording.disclosures[p].version));

// ── what a submission becomes ─────────────────────────────────────────────────

/** The `drivers` columns the application can fill. Applied with coalesce — never overwriting. */
export interface ApplicationDriverPatch {
  first_name: string;
  last_name: string;
  date_of_birth: string;
  cdl_number: string;
  cdl_state: string;
  /**
   * §391.23(a)(2). The names a previous employer would have known this driver by — projected onto
   * `drivers` because the previous-employer inquiry is composed from there, and a maiden name that
   * stayed in the application payload would be a fact we hold and never use.
   */
  other_names: string[];
}

export interface ApplicationEmploymentRow {
  /**
   * The draft entry's stable key (AW1). Not a column: `submit_driver_application` (0376's overload)
   * matches the office's phone calls to the row it creates by it (D-AW8), and 0231's reads past it.
   */
  key: string | null;
  employer_name: string;
  usdot_number: string | null;
  /** §391.23(c)(2) requires the previous employer's name AND address in the record of the inquiry. */
  employer_address_line1: string | null;
  employer_city: string | null;
  employer_state: string | null;
  employer_phone: string | null;
  employer_email: string | null;
  position_held: string | null;
  started_on: string;
  ended_on: string | null;
  dot_regulated: boolean;
  operated_cmv: boolean;
  reason_for_leaving: string | null;
  /**
   * §40.25(j)'s two questions, carried across rather than left in the payload. They decide what a
   * previous-employer inquiry must ASK — a job that was not safety-sensitive owes no drug-and-alcohol
   * history — so they belong on the row the inquiry is chased from, not only in the document.
   */
  subject_to_fmcsr: boolean | null;
  safety_sensitive: boolean | null;
}

const employmentRow = (e: ApplicationEmployer): ApplicationEmploymentRow => ({
  key: e.key ?? null,
  employer_name: e.employer_name,
  usdot_number: e.usdot_number ?? null,
  // The contract names these for the FORM the applicant fills in; the table names them for the
  // employer they describe. Mapped once, here, rather than by a column rename that would break the
  // §391.21(b) field labels a driver reads.
  employer_address_line1: e.address_line1 ?? null,
  employer_city: e.city ?? null,
  employer_state: e.state ?? null,
  employer_phone: e.phone ?? null,
  employer_email: e.email ?? null,
  position_held: e.position_held ?? null,
  started_on: e.started_on,
  ended_on: e.ended_on ?? null,
  // Never null here: this projects a CERTIFIED document, and `driverApplicationSchema` refuses one with
  // either question unanswered (`unansweredEmployerQuestions`, F1 part 2). `=== true` only satisfies the type.
  dot_regulated: e.dot_regulated === true,
  operated_cmv: e.operated_cmv === true,
  reason_for_leaving: e.reason_for_leaving ?? null,
  subject_to_fmcsr: e.subject_to_fmcsr ?? null,
  safety_sensitive: e.safety_sensitive ?? null,
});

/**
 * Project a certified application into the rows the rest of the product reads.
 *
 * ── EVERY DECLARED EMPLOYER BECOMES A ROW, INCLUDING THE ONES OUTSIDE BOTH WINDOWS ─────────────
 * `employmentSegments` decides what the applicant was REQUIRED to list. This decides what they DID
 * list, and the two are not the same question. Dropping an employer because it fell outside
 * §391.21(b)(10)-(11) would delete part of a document somebody certified as true and complete, and
 * would also throw away the corroboration the PSP cross-match needs — an inspection under a carrier
 * the applicant mentioned voluntarily still corroborates.
 *
 * The application row keeps the document whole regardless; this is about what becomes queryable.
 */
export function planApplicationIntake(application: DriverApplication): {
  driverPatch: ApplicationDriverPatch;
  employment: ApplicationEmploymentRow[];
} {
  return {
    driverPatch: {
      first_name: application.first_name,
      last_name: application.last_name,
      date_of_birth: application.date_of_birth as string,
      cdl_number: application.cdl_number,
      cdl_state: application.cdl_state,
      other_names: application.other_names ?? [],
    },
    employment: application.employers.map(employmentRow),
  };
}
