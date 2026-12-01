import { z } from "zod";

/**
 * The parts of an application the office can send on their own (ADD-AND-SEND-PLAN.md D-AS9, owner
 * 2026-11-30: *"we need option to select each step separately and to send it to applicant"*).
 *
 * ── WHAT A PART IS ────────────────────────────────────────────────────────────────────────────
 * A slice of the applicant's link that opens on its own — Part 1, the permissions, the document photos,
 * the form, packet signing, the handbook, the orientation videos. A link records which parts it was sent
 * for in `application_invitations.requested_parts` (0671): NULL is the full application (every link before
 * 0671, and the default send, D-AS8), `[]` is "added, nothing sent" (D-AS1).
 *
 * ── WHAT A PART IS NOT ────────────────────────────────────────────────────────────────────────
 * It is not a hiring step. The steps (`hiringSteps.ts`) are the owner's ordered process and what the
 * checklist measures; a part is what one link opens. Whether a part is DONE is read from the step evidence
 * that already proves it, never stored beside it — so a step finished at the desk drops off the link live
 * (D-AS7) without anybody re-sending.
 *
 * ⚠ 0671's CHECK restates this list because SQL cannot import it. The two are pinned by
 * "lists exactly the parts the database accepts" in `applicationPartsSchemaParity.test.ts` (apps/api, because
 * this package cannot read a file).
 */
export const APPLICATION_PARTS = [
  "part1",
  "permissions",
  "documents",
  "application",
  "packet",
  "handbook",
  "videos",
] as const;
export type ApplicationPart = (typeof APPLICATION_PARTS)[number];

const PART_SET: ReadonlySet<string> = new Set(APPLICATION_PARTS);
export const isApplicationPart = (v: string): v is ApplicationPart => PART_SET.has(v);

/**
 * The parts only the MAIN link's first send can open (D-AS12). The later ones each already have their own
 * office act with its own legal checks — the form (`sendApplication`, 0365's questions stamp), packet
 * signing (`sendForSigning`, its own 72-hour sign token and the office-completes refusal), the videos
 * (`sendOrientationVideos`) — and the handbook is signed on the packet's link (D-AW16). Re-implementing
 * those inside one combined send would be a second copy of each rule; the Send panel calls them instead.
 */
export const FIRST_SEND_PARTS = ["part1", "permissions", "documents"] as const satisfies readonly ApplicationPart[];
export type FirstSendPart = (typeof FIRST_SEND_PARTS)[number];

/** Does this link open `part`? NULL — the full application — opens every part. Absent (a row read without the column) is NULL. */
export const linkOpensPart = (requested: readonly string[] | null | undefined, part: ApplicationPart): boolean =>
  requested == null || requested.includes(part);

/**
 * May an application-only photograph (SSN card, TWIC, passport…) be taken before the form is sent (AS-3)?
 *
 * AF4 holds those slots until the office sends the application, because on a FULL link they belong to the
 * form's visit. A link the office sent FOR the document photos (D-AS9) is that visit: the office chose to
 * ask for the papers now, so refusing them until a form nobody sent would make the part it sent unusable.
 * Only an explicit choice opens them — a full link (NULL) keeps AF4's rule exactly.
 */
export const documentsSentOnTheirOwn = (requested: readonly string[] | null | undefined): boolean =>
  requested != null && requested.includes("documents");

/** Has anything been sent on this link? `[]` is an applicant added at the desk with nothing sent yet. */
export const linkWasSent = (requested: readonly string[] | null | undefined): boolean =>
  requested == null || requested.length > 0;

/**
 * The office adds first-send parts to an applicant's live link (D-AS1's "Send" after "Add", or more parts
 * later). At least one; the link is rotated and the new one sent, so the earlier link stops working.
 */
/**
 * What the office's Send panel offers: the first-send parts, and the application form (owner 2026-12-01,
 * "we are missing in selection part an Application to select and send"). The form is not a first-send part
 * — it is sent by its OWN act (`applicationSend.ts`, D-AS12), which the parts send calls when it is picked,
 * so the panel offers it without copying that act's rules.
 */
export const OFFICE_SEND_PARTS = [...FIRST_SEND_PARTS, "application"] as const satisfies readonly ApplicationPart[];
export type OfficeSendPart = (typeof OFFICE_SEND_PARTS)[number];

export const applicationPartsSendSchema = z.object({
  parts: z.array(z.enum(OFFICE_SEND_PARTS)).min(1).max(OFFICE_SEND_PARTS.length),
});
export type ApplicationPartsSend = z.infer<typeof applicationPartsSendSchema>;

/**
 * Would this send open a part the applicant cannot get through (AS-2)?
 *
 * The permissions are signed against the identity Part 1 records, and the server refuses a permission
 * before Part 1 is finished (`recordRelease` → `intake_incomplete`, D-AW2). So a link sent for the
 * permissions alone, to somebody whose Part 1 is not finished — on the link or at the desk — would open a
 * ceremony that refuses every signature. Refused before anything is written or sent.
 */
export function permissionsNeedPartOne(
  parts: readonly string[],
  state: { partOneFinished: boolean; alreadyRequested?: readonly string[] | null },
): boolean {
  if (!parts.includes("permissions") || state.partOneFinished) return false;
  return !parts.includes("part1") && !linkOpensPart(state.alreadyRequested ?? [], "part1");
}
