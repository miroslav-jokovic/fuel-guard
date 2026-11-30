import { linkOpensPart } from "@silvicom/shared";

/**
 * Which screens a link sent for CHOSEN parts shows (ADD-AND-SEND-PLAN.md AS-3, D-AS7, D-AS9).
 *
 * ── WHAT IT DECIDES, AND WHAT IT LEAVES ALONE ─────────────────────────────────────────────────
 * The page computes the whole-link facts as it always has (`partOneNeeded`, `ceremonyNeeded`, …) and this
 * narrows them for a link whose `requestedParts` is not NULL. A full link (NULL, every link before 0671)
 * passes through untouched — `partial` is false and every answer below is the page's own — so the long
 * chain in `ApplyPhaseRouter.vue` behaves exactly as it did.
 *
 * For a partial link:
 *   · Part 1 and the permissions show only if they were sent. Each is "needed" only while not done, and
 *     done includes done IN THE OFFICE (D-AS7): the office's Part 1 stamps `intake_completed_at` and its
 *     paper permissions close `releases_completed_at` (AS-0), so the page's own facts already skip them.
 *   · The document photos show after those, until the applicant presses "I'm done" — the list is optional
 *     and has no end of its own, so the press ends the VISIT, never an upload.
 *   · Then "That's everything for now", while the office has not sent the form. Once it has
 *     (`applicationSentAt`), the link is the application's again and the chain carries on as before.
 *   · The "what this involves" screen is skipped: it describes the whole application's time and papers,
 *     which is not what a parts link asks for. It writes nothing (B7), so skipping it changes no record.
 *
 * A link of EITHER kind whose application the office already holds on paper (AS-5, D-AS6) reads as a parts
 * link while no form is sent: it asks for what it was sent for — Part 1 and the permissions, for a full
 * link — and then says "That's everything for now" instead of waiting for a form the office will not send.
 *
 * ⚠ The e-sign consent is never narrowed: it is what makes any photo or signature on the link lawful.
 */
/** What a FULL link asks before the form — all that is left of it once the application is on paper. */
const BEFORE_THE_FORM = ["part1", "permissions"] as const;

export interface PartsLinkFacts {
  /** `phases.requestedParts`: NULL/absent = the full application. */
  requestedParts: readonly string[] | null | undefined;
  /** `phases.applicationSentAt`: only an explicit null means "not sent" (AF4's reading). */
  applicationSentAt: string | null | undefined;
  partOneNeeded: boolean;
  ceremonyNeeded: boolean;
  expectationsNeeded: boolean;
  /** The applicant pressed "I'm done" on the photos screen in this tab. */
  photosFinished: boolean;
  /** `phases.paperApplicationAt` is set: the office recorded the application signed in ink (AS-5). */
  paperApplicationOnFile?: boolean;
}

export interface PartsLinkScreens {
  partial: boolean;
  expectationsNeeded: boolean;
  partOneNeeded: boolean;
  ceremonyNeeded: boolean;
  photosNeeded: boolean;
  /** Everything this link was sent for is done, and no form has been sent. */
  partsDone: boolean;
}

export function partsLinkScreens(f: PartsLinkFacts): PartsLinkScreens {
  const requested = f.requestedParts ?? (f.paperApplicationOnFile ? BEFORE_THE_FORM : null);
  const partial = requested !== null && f.applicationSentAt === null;
  if (!partial) {
    return {
      partial: false,
      expectationsNeeded: f.expectationsNeeded,
      partOneNeeded: f.partOneNeeded,
      ceremonyNeeded: f.ceremonyNeeded,
      photosNeeded: false,
      partsDone: false,
    };
  }
  const partOneNeeded = f.partOneNeeded && linkOpensPart(requested, "part1");
  const ceremonyNeeded = f.ceremonyNeeded && linkOpensPart(requested, "permissions");
  const photosNeeded = !partOneNeeded && !ceremonyNeeded && linkOpensPart(requested, "documents") && !f.photosFinished;
  return {
    partial: true,
    expectationsNeeded: false,
    partOneNeeded,
    ceremonyNeeded,
    photosNeeded,
    partsDone: !partOneNeeded && !ceremonyNeeded && !photosNeeded,
  };
}
