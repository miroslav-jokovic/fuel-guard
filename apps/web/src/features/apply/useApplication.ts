import { computed, type Ref } from "vue";
import { takeServedForm } from "./servedForm";
import { useMutation, useQuery } from "@tanstack/vue-query";
import type {
  AskAgainView,
  ApplicantOwedKind,
  CarrierQuestionStamp,
} from "@silvicom/shared";
import type {
  ApplicationCaptureContentType,
  ApplicationCaptureSlot,
  ApplicationCaptureView,
  AuthorizationPurpose,
  DriverApplication,
  FcraSummary,
  LinkHandbookStatus,
  PacketPlacement,
  PartOneFactsView,
  PartOneStatus,
  SignatureAdoptionsView,
} from "@silvicom/shared";

/**
 * The applicant's own API calls (H5b) — the only place in this app that talks to the server without
 * a session.
 *
 * `apiFetch` is deliberately NOT used: it attaches the Supabase bearer token and the step-up header,
 * and an applicant has neither. Worse, a recruiter signed in on the same browser would have their
 * Authorization header ride along, making the applicant's submission look like a staff action.
 */

export interface ApplyRelease {
  purpose: AuthorizationPurpose;
  version: string;
  title: string;
  citation: string;
  body: string;
  intent: string;
  /** True while the wording is still `v0-draft` — the server refuses to record a signature (Q-H3). */
  draft: boolean;
}

/**
 * Where the driver stopped last time (D-APP1, migration 0225).
 *
 * The link is a session, not a fuse: it survives a submission so the signing ceremony the page
 * promises stays reachable through it. These three dates are what let the page open on the step the
 * driver had reached rather than on a form they have already filled in once. `consentedAt` and
 * `releasesCompletedAt` are stamped by A4 and A5 and are null until then — the page reads them
 * defensively rather than pretending the field will not exist.
 */
export interface ApplyPhases {
  consentedAt: string | null;
  releasesCompletedAt: string | null;
  /**
   * The two the OFFICE owns (F4, 0336).
   *
   * ⚠ Without them this page cannot tell apart three states that look identical to it: still filling
   * it in, waiting for the carrier to read it, and asked to sign the corrected document. A driver who
   * had finished used to see the same screen as one who had never started.
   */
  reviewRequestedAt: string | null;
  approvedAt: string | null;
  submittedAt: string | null;
  /**
   * When the office sent the application form (AF4, 0365). Null while the link carries only the
   * permissions. ⚠ Optional: an API from before AF4 does not send it, and ONLY an explicit null means
   * "not sent" — reading `undefined` as unsent would put every applicant on the waiting screen.
   */
  applicationSentAt?: string | null;
  /**
   * When the office opened packet signing, in person (AF5, D-AF3, 0369). ⚠ Optional, and read the
   * way `applicationSentAt` is: only an explicit null means "not opened". An API from before AF5
   * does not send it, and under that API approval DID open signing.
   */
  signingOpenedAt?: string | null;
  intakeCompletedAt?: string | null;
  /** AS-3 (0671, D-AS9): what the office sent this link for; NULL/absent = the full application. */
  requestedParts?: string[] | null; /** AS-5 (D-AS6): the office recorded the application signed in ink. */ paperApplicationAt?: string | null;
}

/**
 * One answer the office corrected while it had the application (D-AX12).
 *
 * ⚠ There is no `editedBy` here and there must not be. The driver is owed what changed about their
 * own statement before they swear to it; which member of staff typed it is the carrier's internal
 * record, and the server does not send it.
 */
export interface ApplyEdit {
  path: (string | number)[];
  before: unknown;
  after: unknown;
  /** F3 (0586): the office's reason for changing the driver's own statement. Optional: an API before F3 sends none. */
  note?: string | null;
  /** F3 (0586): a replace-only answer — the driver is told it was replaced, not shown it. */
  withheld?: boolean;
  editedAt: string;
}

/**
 * What the driver typed last time (A2).
 *
 * `payload` is null while `locked` is true: once a draft contains a date of birth, the bare link no
 * longer reads it back (D-APP16 — an email is forwarded and a phone is shared). The body arrives
 * from `unlockApplicationDraft` instead. Before a date of birth is typed there is nothing sensitive
 * to protect and no gate is shown.
 */
export interface ApplyDraft {
  locked: boolean;
  payload: Record<string, unknown> | null;
  furthestSection: string | null;
  updatedAt: string | null;
  /** The revision a save must name (C3d1b, 0376). Served on every draft view, locked or not. */
  revision: number;
  /**
   * A v2 link's Part 1 facts (C3c2c2, Q-AW34) — only ever on the UNLOCK's answer, never on the bundle's
   * draft: the bare link serves booleans (D-APP16). Absent from an API older than C3c2c2 as well.
   */
  partOne?: PartOneFactsView;
  /**
   * D-AW14 (C3s3a): wrong answers left before a link the office SENT for signing stops. Only on a wrong
   * answer on that link; absent on every other link, which keeps D-APP16's no-lockout rule.
   */
  attemptsLeft?: number;
  /** Q-AM3 (0589): the last four of the SSN on file, on the unlock's answer only. */
  ssnLast4?: string;
  /** U2 (0604): on a right answer that asked to be remembered — the token this device keeps (`deviceMemory.ts`). */
  deviceToken?: string;
}

/**
 * What an unlock released (C3c2c2): the body, and — on a v2 link — Part 1's facts, which ride only on the
 * unlock's answer. An empty body is a real answer on a v2 link whose Part 2 is still untouched.
 */
export interface Released {
  payload: Record<string, unknown>;
  partOne: PartOneFactsView | null;
  /** The revision the released body is at (C3d1b). */
  revision: number;
  /** Q-AM3 (0589): the last four of the SSN already saved, or null. */
  ssnLast4: string | null;
}

/**
 * The 15 U.S.C. 7001(c) consent, served like every other instrument (A4).
 *
 * `required` is false while the wording is draft: the page must not ask for a consent the server
 * would refuse to record. It becomes true by itself the day counsel's text is published (A0).
 */
export interface ApplyEsignConsent {
  version: string;
  title: string;
  citation: string;
  body: string;
  intent: string;
  draft: boolean;
  required: boolean;
}

export interface ApplyInvitation {
  carrier: string;
  /**
   * §391.21(b)(1): "The name and address of the employing motor carrier" (C3c1) — the carrier's
   * `legal_address`, the one the filed PDF prints. Null where none is recorded; absent from an API
   * older than C3c1.
   */
  carrierAddress?: string | null;
  /**
   * The application's date on the CARRIER's clock (C3c1) — what filing judges the three-year windows
   * against, so the page counts the same days. Absent from an API older than C3c1.
   */
  carrierToday?: string;
  expiresAt: string;
  /**
   * The key Part 1's device copy is kept under (C3d1a, `partOne/partOneLocal.ts`): a hash of the
   * invitation, the same across every token the link is sent with, and never the token or an id.
   * ⚠ Optional: a bundle cached from before C3d1a keeps no device copy.
   */
  localKey?: string;
  releases: ApplyRelease[];
  /** Which instruments this link has already collected, so a resumed ceremony skips them (A5). */
  releasesSigned: AuthorizationPurpose[];
  phases: ApplyPhases;
  draft: ApplyDraft;
  esignConsent: ApplyEsignConsent;
  /**
   * Which slots this session has already photographed (A8).
   *
   * Slots and dates, not pictures: the driver took them and saw them at the time, and re-serving
   * them would mean a signed read URL per slot on an unauthenticated surface on every page load.
   */
  captures: ApplicationCaptureView[];
  /** What the office changed while it had the application. Empty for almost every one of them. */
  edits: ApplyEdit[];
  /** F5 (0607): questions the office sent back and the driver has not answered. Absent from an older API. */
  askAgain?: AskAgainView[];
  /**
   * The carrier's packet, stop by stop (P5, D-PKT6) — the driver's twenty-two marks in the packet's
   * own page order, each saying whether this link has collected it yet.
   *
   * ⚠ Served on every load, not only after approval. The stops are the CARRIER'S PAPER and do not
   * depend on anything the driver has done; what the approval gates is whether one may be signed.
   */
  packet: ApplyPacketStop[];
  /**
   * The marks this link has already adopted, one per kind (Q-PKT9).
   *
   * ⚠ Optional, and that is not defensiveness for its own sake: a bundle cached from before the
   * server served this field would otherwise read `undefined.signature` on a resumed walk — the one
   * screen this exists to fix.
   */
  packetAdopted?: { signature: string | null; initials: string | null } | null;
  /** Screen 13's adopted signature and initials, as typed text (D-AW15, C3s1). Optional for the same reason. */
  adoptions?: SignatureAdoptionsView;
  /**
   * Whether the date of birth and licence are on file, on the row and in the draft (AF3, D-AF1). A
   * boolean and never the values — D-APP16 keeps a date of birth off the bare link.
   *
   * ⚠ Optional: a bundle cached from before AF3 must read `undefined`, not throw.
   */
  identityComplete?: boolean;
  /**
   * The test date of the road-test certificate this link can hand over (RT4, §391.31(g)), or null.
   * The date and nothing else — the examiner's ratings stay on the carrier's form.
   *
   * ⚠ Optional, for `identityComplete`'s reason: a bundle cached from before RT4 reads `undefined`.
   */
  roadTestCertificate?: { testedOn: string } | null;
  /**
   * Where the driver handbook stands (HANDBOOK-SIGNING-PLAN.md, D-HB1): null until the application is
   * filed. Places, never names. ⚠ Optional, for `identityComplete`'s reason.
   */
  handbook?: LinkHandbookStatus | null;
  /**
   * Where Part 1 stands (C3a, §6.2): null for a legacy link, which has no Part 1. ⚠ Optional, for
   * `identityComplete`'s reason — and `undefined` reads as legacy, never as a Part 1 to walk.
   */
  partOne?: PartOneStatus | null;
  /** The FCRA summary Part 1 ends on, served while Part 1 is still to finish (AW3). */
  fcraSummary?: FcraSummary | null;
  /**
   * §11 D-RS3: the carrier questions this applicant must answer, stamped at the office's first Send;
   * null = sent before the stamp. ⚠ Optional, `identityComplete`'s reason.
   */
  requiredQuestions?: string[] | null;
  /** §15.3 D-CQ2: the carrier's own questions as stamped at the first Send. ⚠ Optional: absent reads as none. */
  carrierQuestions?: CarrierQuestionStamp;
  /** §11 D-RS6: the documents Part 2 asks for. ⚠ Optional: absent reads as every slot. */
  offeredDocumentSlots?: ApplicationCaptureSlot[];
  /** §13 D-SP2: what the applicant still owes, as kinds. ⚠ Optional: absent reads as nothing owed. */
  owes?: ApplicantOwedKind[];
}

/**
 * One place the packet asks the driver to sign or initial.
 *
 * Extends the shared inventory rather than restating it: `page`, `mark`, `anchor` and `what` are
 * `PacketPlacement`'s, measured off the carrier's own document, and the only thing this session adds
 * is whether it has been collected. A second shape here would be a second opinion about what the
 * carrier's paper says.
 */
export interface ApplyPacketStop extends PacketPlacement {
  signedAt: string | null;
}

/**
 * Has this link been used for anything at all? (B7.)
 *
 * Beside the payload it reads rather than in the page, because it is a question about the
 * invitation and not about a screen — and because every one of these fields means the same thing:
 * somebody has started. A consent, a signed permission and a saved draft are three beginnings of the
 * same act, and the expectations screen is for the person who has made none of them.
 *
 * ⚠ The four draft fields are read together because any one of them means a draft row exists. The
 * server sends nulls throughout for a link nobody has typed into, and `locked` alone means the saved
 * draft already holds a date of birth (D-APP16) — which is about as started as it gets. ⚠ And
 * `phases` is read optionally, like everywhere else on this path: a bundle cached from before 0336
 * served the link without one, and throwing here would show the applicant an error boundary instead
 * of an application.
 */
export function linkHasBeenUsed(invitation: ApplyInvitation | undefined): boolean {
  if (!invitation) return false;
  const draft = invitation.draft;
  return Boolean(
    invitation.phases?.consentedAt
      || invitation.phases?.releasesCompletedAt
      || (invitation.releasesSigned?.length ?? 0) > 0
      || draft?.payload
      || draft?.locked
      || draft?.furthestSection
      || draft?.updatedAt,
  );
}

export async function publicFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api/public/application${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
  });
  const body = (await res.json().catch(() => null)) as
    | (T & { error?: { code?: string; message?: string } })
    | null;
  if (!res.ok) {
    // Every dead link answers the same way by design, so the client repeats what it was told rather
    // than trying to be more specific than the server was willing to be.
    throw Object.assign(new Error(body?.error?.message ?? "This application link is not valid."), {
      code: body?.error?.code ?? "invalid_link",
    });
  }
  return body as T;
}

export function useApplyInvitationQuery(token: Ref<string>) {
  return useQuery({
    queryKey: computed(() => ["apply", token.value] as const),
    enabled: computed(() => Boolean(token.value)),
    // One shot. A link that failed does not become valid by being retried, and a retry storm is what
    // the endpoint's rate limit exists to stop.
    retry: false,
    queryFn: async () => {
      const bundle = await publicFetch<ApplyInvitation>(`/${token.value}`);
      // §11: what the carrier asks of this applicant, for the screens that read it (`servedForm.ts`).
      takeServedForm(bundle);
      return bundle;
    },
  });
}

/** What the carrier filed, for the person whose answers it is (X8, D-AX9). */
export interface ApplicantCopy {
  url: string;
  filename: string;
  expiresInSeconds: number;
}

/**
 * Fetch a short-lived link to the filed application.
 *
 * ⚠ Not a `useQuery`. A signed URL is good for five minutes and this is an ACT the driver takes, not
 * a fact about the page: caching it would hand somebody a dead link ten minutes later and give them
 * no way to ask for a fresh one. Asked for when the button is pressed, used once, never stored.
 */
export const fetchApplicantCopy = (token: string): Promise<ApplicantCopy> =>
  publicFetch<ApplicantCopy>(`/${token}/document`);

/**
 * Fetch a short-lived link to the driver's road-test certificate (RT4, §391.31(g)).
 *
 * The same shape and the same "an act, not a query" reasoning as `fetchApplicantCopy` above.
 */
export const fetchRoadTestCertificate = (token: string): Promise<ApplicantCopy> =>
  publicFetch<ApplicantCopy>(`/${token}/road-test-certificate`);

/**
 * Hand the finished application to the office (F4, D-AX11).
 *
 * No body: the answers are already saved — the form autosaves after every screen and the office opens
 * that draft — so what is being sent is the ACT, not a second copy of the application.
 */
export function useRequestReview(token: Ref<string>) {
  return useMutation({
    mutationFn: () =>
      publicFetch<{ reviewRequestedAt: string }>(`/${token.value}/review`, { method: "POST" }),
  });
}

export function useSubmitApplication(token: Ref<string>) {
  return useMutation({
    /**
     * The certified document and, if the driver gave one, the Social Security number.
     *
     * The SSN travels HERE and only here (D-APP3): it never enters a draft, so this request is the
     * first and last time it crosses the wire, and the server seals it into a secretBox envelope
     * bound to the org or keeps only the last four. §391.21(b)(2) lists it; D-HIRE6 makes it
     * optional, because PSP matches on name, licence, state and date of birth and never needs it.
     */
    mutationFn: (body: { application: DriverApplication; ssn: string | null }) =>
      publicFetch<{ applicationId: string }>(`/${token.value}`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
  });
}

/**
 * Autosave. Not a `useMutation`, deliberately: the caller is a timer, not a click, and vue-query's
 * pending/error state is the wrong vocabulary for something that runs every few seconds in the
 * background. `useApplicationDraft` owns the state the driver actually sees.
 */
export const saveApplicationDraft = (
  token: string,
  payload: Record<string, unknown>,
  section: string | null,
  /** C3d1b: the revision this tab holds; the contract requires it since M2a. */
  revision: number,
): Promise<{ updatedAt: string; revision?: number | null }> =>
  publicFetch<{ updatedAt: string; revision?: number | null }>(`/${token}/draft`, {
    method: "PUT",
    body: JSON.stringify({ payload, section, revision }),
  });


/**
 * Ask for somewhere to put one photograph (A8).
 *
 * Two calls per photograph rather than one, and the order is the point: nothing is recorded until the
 * bytes are provably in the bucket, so a failed upload leaves no slot claiming to be filled. Re-shoots
 * cost NEITHER call — the gate runs in the browser, before any of this (A7).
 */
export const startApplicationCapture = (
  token: string,
  slot: ApplicationCaptureSlot,
  contentType: ApplicationCaptureContentType,
): Promise<{ captureId: string; storagePath: string; uploadUrl: string; uploadToken: string }> =>
  publicFetch(`/${token}/capture`, {
    method: "POST",
    body: JSON.stringify({ slot, content_type: contentType }),
  });

/**
 * PUT the bytes straight to Storage.
 *
 * Hand-rolled rather than routed through `@supabase/supabase-js`: the signed URL already carries its
 * own token in the query string, and reaching for the app's Supabase client here would attach a
 * session to a page whose entire design is that it has none (see this file's header). One PUT, no
 * bearer, and the bytes never pass through our API.
 */
export async function uploadCaptureBytes(uploadUrl: string, blob: Blob): Promise<void> {
  const res = await fetch(uploadUrl, {
    method: "PUT",
    headers: { "content-type": blob.type },
    body: blob,
  });
  if (!res.ok) throw new Error("That photo did not finish uploading.");
}

/** The bytes landed — record the slot, replacing whatever it held (A8, D-APP10). */
export const confirmApplicationCapture = (
  token: string,
  captureId: string,
  body: { slot: ApplicationCaptureSlot; content_type: ApplicationCaptureContentType; sha256: string; ordinal?: number },
): Promise<{ slot: ApplicationCaptureSlot; capturedAt: string }> =>
  publicFetch(`/${token}/capture/${captureId}`, { method: "PUT", body: JSON.stringify(body) });

/**
 * The date of birth and licence, with the permissions (AF3). Fill-only on the server: what comes back
 * names any field the carrier already held, so the screen can say so — never what it holds.
 */
export const recordApplicantIdentity = (
  token: string,
  body: { date_of_birth: string; cdl_number: string; cdl_state: string },
): Promise<{ ok: true; keptExisting: string[] }> =>
  publicFetch<{ ok: true; keptExisting: string[] }>(`/${token}/identity`, {
    method: "POST",
    body: JSON.stringify(body),
  });

/** Agree to transact electronically. The body is empty: the server composes what was agreed to. */
export const giveEsignConsent = (token: string): Promise<{ ok: true }> =>
  publicFetch<{ ok: true }>(`/${token}/consent`, { method: "POST", body: "{}" });

/**
 * Sign one instrument (A5).
 *
 * The body carries who signed and how — never what they signed. The server composes the disclosure
 * text and the intent sentence from `DISCLOSURES` and stores them on the row, which is what makes the
 * signature worth anything when the file is read years later.
 */
export const signRelease = (
  token: string,
  purpose: AuthorizationPurpose,
  signedName: string,
): Promise<{ signedCount: number; completed: boolean }> =>
  publicFetch<{ signedCount: number; completed: boolean }>(`/${token}/release`, {
    method: "POST",
    body: JSON.stringify({ purpose, signed_name: signedName, esign_consent: true }),
  });

/**
 * Apply the adopted mark at one stop (P5, D-PKT6).
 *
 * The body names the STOP and carries the mark — never the page, the line or the sentence. Those the
 * server reads out of `PACKET_PLACEMENTS` and writes onto the row, so what the driver agreed to at
 * each place is a fact the server can prove rather than something their browser composed.
 *
 * ⚠ `signed_name` travels on every stop even though it is adopted once, and the server pins it: the
 * first mark on a link fixes the name and any later one that disagrees is refused. That is what makes
 * "the driver signs once and is directed to each place" a property of the filed document rather than
 * of this file.
 */
export const applyPacketMark = (
  token: string,
  placementId: string,
  signedName: string,
): Promise<{ signedCount: number; complete: boolean }> =>
  publicFetch<{ signedCount: number; complete: boolean }>(`/${token}/mark`, {
    method: "POST",
    body: JSON.stringify({ placement_id: placementId, signed_name: signedName, esign_consent: true }),
  });
