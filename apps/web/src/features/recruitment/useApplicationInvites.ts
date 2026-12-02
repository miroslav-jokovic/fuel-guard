import { computed, type Ref } from "vue";
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { applicationProgress, type ApplicationInviteTextOutcome, type FirstSendPart } from "@silvicom/shared";
import { apiFetch } from "@/lib/api";

/** `/api/recruitment/application-invites` — the link that carries an applicant to the form (H5). */

export interface ApplicationInvitation {
  id: string;
  driver_id: string;
  email: string | null;
  expires_at: string;
  /** The three dated phases 0225 replaced the single-use fuse with (D-APP1). */
  consented_at: string | null;
  releases_completed_at: string | null;
  /** §7 (0376): when Part 1 was finished. Optional: absent from an older API. */
  intake_completed_at?: string | null;
  /**
   * Does this link have a Part 1 row — is it a v2 link (§7)? The row's existence only, like `has_draft`.
   * Optional: absent from an older API, which reads as a legacy link.
   */
  has_intake?: boolean;
  /**
   * Has the applicant BEGUN Part 1 — answered its first question? Since C3a every new link is minted
   * its Part 1 row, so `has_intake` alone says "v2" and no longer "started". Optional: absent from an
   * older API, which reads as the old meaning (a row = started).
   */
  intake_begun?: boolean;
  /** AF4 (0365): when the office sent the application form. Optional: absent from an older API. */
  application_sent_at?: string | null;
  /** The two the OFFICE owns (0336) — the application is with us, or back with the driver to sign. */
  review_requested_at: string | null;
  approved_at: string | null;
  /** AF5 (0369): when the office opened packet signing, in person. Optional: absent from an older API. */
  signing_opened_at?: string | null;
  submitted_at: string | null;
  /**
   * D-AW14 (C3s3a): the sent sign link's end, and the wrong dates of birth presented on it — five stop
   * it. Optional: absent from an API older than C3s3a.
   */
  sign_link_expires_at?: string | null;
  unlock_failures?: number;
  /** The handbook's filing — a link's last use (D-AW1, C2e). Optional: absent from an older API. */
  handbook_filed_at?: string | null;
  revoked_at: string | null;
  created_at: string;
  /** AS-6 (0679): when the link was first SENT — later than `created_at` for an applicant added at the desk. */
  parts_sent_at?: string | null;
  /** AS-4 (0671): what the link was sent for. NULL/absent = the full application; `[]` = added, nothing sent. */
  requested_parts?: string[] | null;
  /** AS-5 (0671, D-AS6): when the office recorded the signed paper application. Absent from an older API. */
  paper_application_recorded_at?: string | null;
  /**
   * Has the applicant typed anything (F5)?
   *
   * ⚠ The row's existence, never its contents. One boolean is the whole of what this screen needs,
   * and a list endpoint carrying everybody's §391.21 answers would put dates of birth and licence
   * numbers into a response nobody asked for.
   */
  has_draft: boolean;
}

/**
 * The LIVE invitation: the newest one that has not been revoked (B6).
 *
 * ⚠ **This rule already exists on the server and the two MUST agree.** `applicantChecklist.ts`
 * expresses it as a PostgREST query — `.is("revoked_at", null).order("created_at", desc).limit(1)`
 * — because a filter is how you say "newest unrevoked" without fetching the lot. That is why this
 * is a second expression of one rule rather than a shared function: a fold cannot be handed to
 * PostgREST, and making the server read every invitation so both could call one function would be a
 * worse trade than a named pair.
 *
 * ⚠ The failure it guards is measured, not hypothetical. `revoked_at` was missing from the server's
 * rule until B4, and the same driver could be described by two different invitations on two adjacent
 * surfaces — D-HM2's failure named exactly. A `.find()` written inline in a `.vue` file is how that
 * comes back, so it lives here beside `inviteState`, with a test.
 */
export function liveApplicationInvitation(
  rows: readonly ApplicationInvitation[],
): ApplicationInvitation | null {
  return (
    rows
      .filter((r) => r.revoked_at === null)
      .reduce<ApplicationInvitation | null>(
        (newest, r) => (newest === null || r.created_at > newest.created_at ? r : newest),
        null,
      )
  );
}

export const inviteKey = (driverId: string) => ["recruitment", "application-invites", driverId] as const;

export function useApplicationInvitesQuery(driverId: Ref<string>) {
  return useQuery({
    queryKey: computed(() => inviteKey(driverId.value)),
    enabled: computed(() => Boolean(driverId.value)),
    queryFn: async (): Promise<ApplicationInvitation[]> => {
      const res = await apiFetch<{ invitations: ApplicationInvitation[] }>(
        `/api/recruitment/drivers/${driverId.value}/application-invites`,
      );
      if (!res.ok || !res.data) throw new Error(res.error?.message ?? "Could not load the invitations.");
      return res.data.invitations;
    },
  });
}

/**
 * Creating one returns the link, and this is the only moment it exists.
 *
 * The server stores a SHA-256; there is nothing to re-read and no resend that recovers it. The
 * mutation therefore hands the link straight back to the caller rather than relying on a refetch —
 * a component that re-queried for it would find a row with no token in it.
 */
/**
 * What became of the email (D, 2026-08-22). `sent: false` is an outcome the UI reports beside the
 * link, never an error: the recruiter's next action is the same either way, and only the sentence
 * above it changes.
 */
export interface ApplicationInviteDelivery {
  sent: boolean;
  email: string | null;
  /** `no_address` | `mail_disabled` | `send_failed`. null when it went. */
  reason: string | null;
}

/** What the api answers a new invitation with. `text` is absent from an api older than Q-AW55. */
export interface ApplicationInviteCreated {
  /** Null only when the applicant was ADDED and nothing was sent (AS-2, `parts: []`). */
  link: string | null;
  delivery: ApplicationInviteDelivery;
  text?: ApplicationInviteTextOutcome | null;
  /** `added` (nothing sent) | `created` (sent). Absent from an API older than AS-2. */
  mode?: "added" | "created";
}

export function useCreateApplicationInvite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      driverId: string;
      email: string | null;
      /** This one link's lifetime (Q-AW41). Absent: the carrier's own, which only the api reads. */
      expiresInDays?: number;
      /**
       * Invite by text as well (Q-AW55): the number the recruiter typed. Sending it IS the attestation —
       * the drawer offers the number only with the box ticked, and the api's schema refuses it without
       * `applicant_asked: true`, so this hook never carries a number the recruiter did not vouch for.
       */
      textPhone?: string;
      /** AS-4 (D-AS1): absent = the full application; `[]` = add only, send nothing; else these first parts. */
      parts?: readonly FirstSendPart[];
    }): Promise<ApplicationInviteCreated> => {
      const res = await apiFetch<ApplicationInviteCreated>("/api/recruitment/application-invites", {
        method: "POST",
        body: {
          driver_id: input.driverId,
          email: input.email,
          ...(input.expiresInDays === undefined ? {} : { expires_in_days: input.expiresInDays }),
          ...(input.textPhone === undefined ? {} : { text_invite: { phone: input.textPhone, applicant_asked: true } }),
          ...(input.parts === undefined ? {} : { parts: [...input.parts] }),
        },
      });
      if (!res.ok || !res.data) throw new Error(res.error?.message ?? "Could not create the invitation.");
      return res.data;
    },
    onSuccess: (_r, input) => void qc.invalidateQueries({ queryKey: inviteKey(input.driverId) }),
  });
}

/**
 * "Send the link again" on an applicant's record (C2e: Q-AX5, Q-AX6). The server decides: the current
 * invitation's link replaced (`resent` — everything the applicant did is kept, the old link dies), or a
 * new, empty application when the current one is revoked or finished (`created`).
 */
export function useSendApplicationLinkAgain() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { driverId: string }): Promise<{
      link: string;
      delivery: ApplicationInviteDelivery;
      mode: "resent" | "created";
    }> => {
      const res = await apiFetch<{ link: string; delivery: ApplicationInviteDelivery; mode: "resent" | "created" }>(
        `/api/recruitment/drivers/${encodeURIComponent(input.driverId)}/application-invites/again`,
        { method: "POST" },
      );
      if (!res.ok || !res.data) throw new Error(res.error?.message ?? "Could not send the link again.");
      return res.data;
    },
    onSuccess: (_r, input) => void qc.invalidateQueries({ queryKey: inviteKey(input.driverId) }),
  });
}

/** An applicant already on the board who may be the person the office is adding (Q-AX6). */
export interface ApplicantMatch {
  id: string;
  full_name: string;
  email: string | null;
  archived: boolean;
}

/** Asked once, when the board's drawer is pressed — a read, not a query to keep warm. */
export async function findApplicantMatches(fullName: string, email: string | null): Promise<ApplicantMatch[]> {
  const params = new URLSearchParams({ full_name: fullName });
  if (email) params.set("email", email);
  const res = await apiFetch<{ matches: ApplicantMatch[] }>(`/api/recruitment/applicant-matches?${params.toString()}`);
  if (!res.ok || !res.data) throw new Error(res.error?.message ?? "Could not check the applicant board.");
  return res.data.matches;
}

export function useRevokeApplicationInvite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { id: string; driverId: string }): Promise<void> => {
      const res = await apiFetch(`/api/recruitment/application-invites/${input.id}/revoke`, { method: "POST" });
      if (!res.ok) throw new Error(res.error?.message ?? "Could not revoke the invitation.");
    },
    onSuccess: (_r, input) => void qc.invalidateQueries({ queryKey: inviteKey(input.driverId) }),
  });
}

/**
 * What an invitation is doing right now — derived, never a stored status column.
 *
 * ⚠ Folds on `submitted_at` since A5, not `used_at`. They said the same thing while the link was a
 * one-shot fuse; since 0225 it is a session with three spendable phases, and `used_at` survived only
 * as a mirror for this fold and two API reads. All three are gone now, and the column is dropped once
 * this code is provably deployed.
 *
 * `signing` is a real state and a useful one for the office: it means the driver opened the link,
 * agreed to sign electronically and started working through the authorizations. Before A5 nobody
 * could be in it, because nothing called the signing endpoint.
 */
export type InviteState =
  | "open"
  | "part1"
  | "part1_done"
  | "signing"
  | "permissions_signed"
  | "application_sent"
  | "filling"
  | "awaiting_review"
  | "approved"
  | "signing_open"
  | "used"
  | "revoked"
  | "expired";

/**
 * ── WHY THE APPLICATION'S OWN STATE IS READ FROM SHARED (F5) ──────────────────────────────────
 * ⚠ This function used to answer `open` for four different situations, and the owner met three of
 * them in one afternoon: a link nobody had opened, a driver six screens in, an application waiting on
 * the office, and one already sent back to be signed. It read `consented_at` — a stamp that is never
 * set while the carrier's wording is draft, which is the state of every carrier today.
 *
 * The fix is not more branches here. `applicationProgress` is the same function the office's drawer
 * and the applicant board read, so all three surfaces name a state the same way; what stays local is
 * the LINK's own liveness, which is this module's subject and nobody else's.
 */
export function inviteState(invite: ApplicationInvitation, now: Date): InviteState {
  // The link first: revoked and expired are facts about the link, and they outrank anything the
  // application behind it has got to.
  if (invite.revoked_at) return "revoked";
  if (invite.submitted_at) return "used";
  if (Date.parse(invite.expires_at) <= now.getTime()) return "expired";

  const progress = applicationProgress(
    {
      applicationSentAt: invite.application_sent_at ?? null,
      reviewRequestedAt: invite.review_requested_at,
      approvedAt: invite.approved_at,
      signingOpenedAt: invite.signing_opened_at ?? null,
      submittedAt: invite.submitted_at,
    },
    invite.has_draft === true,
  );
  if (progress === "awaiting_review") return "awaiting_review";
  // AF5 (D-AF3): approved is the office's move — open signing in the office — until it is opened,
  // and the applicant's after. ⚠ A MISSING stamp (an older API) reads as opened, as it did there.
  if (progress === "approved") return invite.signing_opened_at === null ? "approved" : "signing_open";
  if (progress === "filling") return "filling";
  // §7 (D-AW1): a v2 link's first visit is Part 1, and its permissions come after it. A legacy link
  // (no Part 1 row) never enters these two, which is §7's legacy rule read from the link's side.
  if (invite.has_intake === true && !invite.releases_completed_at) {
    // C3a: an untouched v2 link has its row from the start. Neither agreed nor begun is "open", as a
    // legacy link reads; agreeing to sign electronically is Part 1's second screen, so from there on
    // it is Part 1 in progress.
    if (!invite.intake_completed_at) {
      return invite.intake_begun === false && !invite.consented_at ? "open" : "part1";
    }
    if (!invite.consented_at) return "part1_done";
  }
  // AF4: the permissions are in and the office has not sent the form — the next move is the office's
  // (screen them, then send it), and "signing" would say the applicant still owes something.
  if (invite.releases_completed_at && !invite.application_sent_at) return "permissions_signed";
  // Sent, and nothing typed into it yet: the applicant's move, on the second visit.
  if (invite.application_sent_at) return "application_sent";
  // Nothing typed. `signing` means they agreed to sign electronically and are working through the
  // authorizations — a real state, and the only thing that distinguishes it from an untouched link.
  return invite.consented_at ? "signing" : "open";
}

/**
 * The submitted application itself (A6).
 *
 * PSP's §0.2 lesson applied before it can repeat: a document filed only where somebody would have to
 * go looking is a document nobody reads. The recruiter asks about the application on the driver's
 * page, so the PDF is offered there. The server renders it on demand if the submit-time render did
 * not land, which is also what makes "logged and retried" true.
 */
export interface SubmittedApplication {
  id: string;
  certified_at: string;
  signed_name: string;
}

export function useDriverApplicationQuery(driverId: Ref<string>) {
  return useQuery({
    queryKey: computed(() => ["recruitment", "application", driverId.value] as const),
    enabled: computed(() => Boolean(driverId.value)),
    queryFn: async (): Promise<{ application: SubmittedApplication | null; documentUrl: string | null }> => {
      const res = await apiFetch<{ application: SubmittedApplication | null; documentUrl: string | null }>(
        `/api/recruitment/drivers/${driverId.value}/application`,
      );
      if (!res.ok || !res.data) throw new Error(res.error?.message ?? "Could not load the application.");
      return res.data;
    },
  });
}
