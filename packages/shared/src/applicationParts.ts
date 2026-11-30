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

/** Does this link open `part`? NULL — the full application — opens every part. */
export const linkOpensPart = (requested: readonly string[] | null, part: ApplicationPart): boolean =>
  requested === null || requested.includes(part);

/** Has anything been sent on this link? `[]` is an applicant added at the desk with nothing sent yet. */
export const linkWasSent = (requested: readonly string[] | null): boolean =>
  requested === null || requested.length > 0;
