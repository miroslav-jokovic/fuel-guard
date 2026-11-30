import { useMutation, useQueryClient } from "@tanstack/vue-query";
import { FIRST_SEND_PARTS, linkOpensPart, permissionsNeedPartOne, type FirstSendPart } from "@silvicom/shared";
import { apiFetch } from "@/lib/api";
import { inviteKey, type ApplicationInvitation, type ApplicationInviteDelivery } from "@/features/recruitment/useApplicationInvites";

/**
 * The office's "Send to applicant" (ADD-AND-SEND-PLAN.md AS-4, D-AS1, D-AS9, D-AS12).
 *
 * `POST /api/recruitment/application-invites/:id/parts` sends Part 1, the permissions and/or the document
 * photos on the applicant's live link (`applicationPartsSend.ts`). The form, packet signing and the videos
 * keep their own panels and their own rules (D-AS12), so they are not offered here.
 */
export interface PartsSent {
  link: string;
  delivery: ApplicationInviteDelivery;
  /** What the link opens now. NULL = the full application. */
  requestedParts: string[] | null;
}

export function useSendApplicationParts() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { driverId: string; invitationId: string; parts: readonly FirstSendPart[] }): Promise<PartsSent> => {
      const res = await apiFetch<PartsSent>(
        `/api/recruitment/application-invites/${encodeURIComponent(input.invitationId)}/parts`,
        { method: "POST", body: { parts: [...input.parts] } },
      );
      if (!res.ok || !res.data) throw new Error(res.error?.message ?? "Could not send to the applicant.");
      return res.data;
    },
    onSuccess: (_r, input) => {
      void qc.invalidateQueries({ queryKey: inviteKey(input.driverId) });
      // The checklist reads "Invitation sent" from what was sent (AS-2).
      void qc.invalidateQueries({ queryKey: ["recruitment"] });
    },
  });
}

/** What one first part's checkbox shows: whether it may be ticked, and if not, why. */
export interface PartChoice {
  part: FirstSendPart;
  /** Already on the link (sent before) — ticking it again only sends a fresh link. */
  alreadySent: boolean;
  /** Done (on the link or in the office) — nothing to ask the applicant for. */
  done: boolean;
}

/**
 * The three first parts, each with what is already true of it on this invitation.
 *
 * ⚠ "Done" is read from the invitation's own stamps — the same ones the checklist reads — never kept
 * beside them: Part 1 from `intake_completed_at`, the permissions from `releases_completed_at` (which the
 * office's paper path stamps too since AS-0). The document photos have no end, so they are never done.
 */
export function partChoices(inv: Pick<ApplicationInvitation, "requested_parts" | "intake_completed_at" | "releases_completed_at">): PartChoice[] {
  const requested = inv.requested_parts ?? null;
  const sentSomething = requested === null || requested.length > 0;
  return FIRST_SEND_PARTS.map((part) => ({
    part,
    alreadySent: sentSomething && linkOpensPart(requested, part),
    done: part === "part1" ? Boolean(inv.intake_completed_at) : part === "permissions" ? Boolean(inv.releases_completed_at) : false,
  }));
}

/** Why the panel's Send is held, in the office's words — or null when it may be pressed. */
export function sendRefusal(
  picked: readonly FirstSendPart[],
  inv: Pick<ApplicationInvitation, "requested_parts" | "intake_completed_at">,
): string | null {
  if (picked.length === 0) return "Choose at least one thing to send.";
  if (permissionsNeedPartOne(picked, { partOneFinished: Boolean(inv.intake_completed_at), alreadyRequested: inv.requested_parts })) {
    return "The permissions are signed after Part 1. Send Part 1 with them, or finish Part 1 in the office first.";
  }
  return null;
}
