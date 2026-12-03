import {
  CASE_COLOUR_LABELS,
  categorySection,
  followUpDeskPath,
  type CaseColour,
  type FollowUpCategory,
  type OperationsPlaybook,
  type OpsMode,
  type SamsaraFeedState,
} from "@silvicom/shared";
import type { BadgeTone } from "@/lib/badges";

/**
 * The Operations page's words (OPERATIONS-ORCHESTRATOR-PLAN D-ORC28, ORC-R2). Presentation only: every fact is the
 * API's, and each map is typed against its source in `@silvicom/shared`, so a new mode, colour or feed state is a
 * compile error here rather than a raw key on screen.
 */

/** How far a mode lets a check go, as a tone: nothing is sent below Confirm. */
export const MODE_TONE: Record<OpsMode, BadgeTone> = { off: "neutral", watch: "info", confirm: "caution", act: "success" };

export const FEED_STATE_WORDS: Record<SamsaraFeedState, { label: string; tone: BadgeTone }> = {
  fresh: { label: "On time", tone: "success" },
  late: { label: "Late", tone: "caution" },
  failing: { label: "Failing", tone: "danger" },
  never: { label: "Never arrived", tone: "danger" },
  disabled: { label: "Switched off", tone: "neutral" },
};

/** The colours in the order a manager reads them: what needs a person first, then what is moving, then the rest. */
export const COLOUR_ORDER = ["red", "yellow", "gray", "green"] as const satisfies readonly CaseColour[];
export const colourLabel = (c: CaseColour): string => CASE_COLOUR_LABELS[c];

/** Which trucks it may act on: the pilot, the holdout it is compared with, or the owner's fleet-wide act (D-ORC34). */
export function listsWords(p: Pick<OperationsPlaybook, "pilot" | "holdout">): string {
  const trucks = (n: number) => `${n} ${n === 1 ? "truck" : "trucks"}`;
  if (p.pilot.all) return "Pilot: the whole fleet";
  if (p.pilot.vehicles === 0) return "No pilot trucks yet";
  return `Pilot: ${trucks(p.pilot.vehicles)}, holdout: ${trucks(p.holdout.vehicles)}`;
}

/** The desk that works a category's cases, opened on that category (D-ORC28: every tile links to the desk). */
export const deskLink = (category: FollowUpCategory) => ({ path: followUpDeskPath(categorySection(category)), query: { category } });
