import type { HiringChecklist } from "./hiringChecklist.js";
import type { HiringChecklistInputs } from "./hiringChecklistInputs.js";
import type { HiringStepKey } from "./hiringStepGraph.js";
import { APPLICATION_RELEASE_ORDER } from "./applicationIntake.js";
import { liveAuthorization } from "./authorizationContract.js";

/**
 * How a finished step was done — on the applicant's link, or in the office (ADD-AND-SEND-PLAN.md §4.5, AS-6).
 *
 * Since AS-5 nearly every step the applicant does on the link can also be done in the office: the signed
 * paper application (D-AS14), permissions on paper, the paper handbook, the videos watched at the desk. The
 * checklist turned "Done" for both, which is right — the evidence is equally good — but a recruiter reading
 * the row cannot tell whether the applicant ever touched the step, which is the first question when the
 * office hand-off goes wrong ("did they sign it, or did we?").
 *
 * ── DERIVED, NEVER STORED ─────────────────────────────────────────────────────────────────────
 * Every answer here is read from the same rows the fold reads for "done" — a permission's `method`, the
 * handbook record's `detail.source`, the video attestation's `recorded_by`, the invitation's paper-application
 * stamp. A "how" column would be a second copy that could disagree with the evidence beside it.
 *
 * ── WHICH STEPS ───────────────────────────────────────────────────────────────────────────────
 * Only the steps that CAN be done either way. The office's own acts (approval, the MVR, the drug test…) are
 * office acts by definition, and "In the office" on every one of them would be noise. Part 1 is always the
 * link since D-AS15 (owner, 2026-12-01): an applicant at the desk fills their own link on the office's device.
 *
 * ⚠ `both` is a real answer for permissions: an applicant can e-sign four and the office record the fifth on
 * paper (A-4's paper door). Calling that either one would misdescribe half the evidence.
 */
export type HiringStepVia = "link" | "office" | "both";

export interface HiringStepHow {
  via: HiringStepVia;
  /** When it was done — the last act that finished it. Null when the evidence carries no time. */
  at: string | null;
  /**
   * The office user who did the office half (§4.5's "Uploaded by <name>"), as a user id — read from the same
   * row's `recorded_by` / `created_by`. The API turns it into `by` (a name) and never sends the id on.
   */
  byUserId?: string | null;
  /** The office user's name, filled by the API from `byUserId`. Absent for the link. */
  by?: string | null;
}

export type HiringStepHowMap = Partial<Record<HiringStepKey, HiringStepHow>>;

/** The checklist as the applicant's page reads it: the fold, plus how each finished step was done. */
export interface HiringChecklistWithHow extends HiringChecklist {
  how: HiringStepHowMap;
}

const latest = (dates: readonly (string | null | undefined)[]): string | null =>
  dates.filter((d): d is string => Boolean(d)).sort().at(-1) ?? null;

/** How one step was done, or null for a step that is not done or is never anything but one way. */
export function hiringStepHow(key: HiringStepKey, input: HiringChecklistInputs): HiringStepHow | null {
  const how = howOf(key, input);
  // `byUserId` only when there is somebody to name, so a link answer carries no empty key.
  if (how && !how.byUserId) delete how.byUserId;
  return how;
}

function howOf(key: HiringStepKey, input: HiringChecklistInputs): HiringStepHow | null {
  const paper = input.paperApplicationAt ?? null;
  switch (key) {
    case "intake_completed":
      return input.intake?.completedAt ? { via: "link", at: input.intake.completedAt } : null;
    case "permissions_signed": {
      const rows = input.authorizations ?? [];
      const live = APPLICATION_RELEASE_ORDER.map((p) => liveAuthorization(rows, p));
      if (live.some((r) => r === null)) return null;
      // A row read without `method` (an older select) is the applicant's e-signature — the only method the
      // link writes — never guessed as paper.
      const onPaper = live.map((r) => (r!.method ?? "esign") !== "esign");
      const via: HiringStepVia = onPaper.every(Boolean) ? "office" : onPaper.some(Boolean) ? "both" : "link";
      // The office half's latest recorder — one name, the person who closed the step on paper.
      const office = live.filter((_, i) => onPaper[i]).sort((a, b) => a!.accepted_at.localeCompare(b!.accepted_at)).at(-1);
      return { via, at: latest(live.map((r) => r!.accepted_at)), byUserId: office?.recorded_by ?? null };
    }
    case "application_filled":
      if (paper) return { via: "office", at: paper, byUserId: input.paperApplicationBy ?? null };
      return input.phases?.reviewRequestedAt ? { via: "link", at: input.phases.reviewRequestedAt } : null;
    case "application_signed":
      if (paper) return { via: "office", at: paper, byUserId: input.paperApplicationBy ?? null };
      return input.phases?.submittedAt ? { via: "link", at: input.phases.submittedAt } : null;
    case "handbook":
      return input.handbookRecord
        ? input.handbookRecord.onPaper
          ? { via: "office", at: input.handbookRecord.at, byUserId: input.handbookRecord.by ?? null }
          : { via: "link", at: input.handbookRecord.at }
        : null;
    case "orientation_videos": {
      const last = input.orientationVideos?.lastAttestation;
      if (!last) return null;
      return last.inOffice ? { via: "office", at: last.at, byUserId: last.by ?? null } : { via: "link", at: last.at };
    }
    default:
      return null;
  }
}

/**
 * The checklist with its "how" — for DONE steps only, so a row never says "On the link" beside "Waiting on
 * them". A step the fold left out (hidden, unbuilt) has nothing to say either.
 */
export function withHow(checklist: HiringChecklist, input: HiringChecklistInputs): HiringChecklistWithHow {
  const how: HiringStepHowMap = {};
  for (const step of checklist.steps) {
    if (step.state !== "done") continue;
    const h = hiringStepHow(step.key, input);
    if (h) how[step.key] = h;
  }
  return { ...checklist, how };
}

/** The row's words: "On the link", "In the office", "Link and office". The date is the caller's to format. */
export const HIRING_STEP_VIA_LABELS: Record<HiringStepVia, string> = {
  link: "On the link",
  office: "In the office",
  both: "Link and office",
};
