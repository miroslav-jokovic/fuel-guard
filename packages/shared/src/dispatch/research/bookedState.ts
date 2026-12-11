/**
 * RES-7 `booked_state` — the truck's next commitment after the load it carries now (DISPATCH-WORKERS-PLAN
 * §5.2, D-DSW38, D-DSW68). The answer half: pure, over the board row's `next` (the McLeod mirror's next load
 * on the truck, `readTruckLoadPlans`) and the mirror's newest posting, with `now` passed in (D-DSW16).
 *
 * ── "NOTHING NEXT" IS AN ANSWER ──────────────────────────────────────────────────────────────────
 * SIG-1 fires only when this says nothing is next, and LOG-3/CHK-4 refuse a truck that holds another load
 * (D-DSW38). So the value distinguishes "read, and nothing" from "not read", and names what was read in
 * `read`. Today that is the mirror alone. A draft or proposal a person confirmed (D-DSW29) is RES-7's draft
 * half, which waits for DSW-B2; a hold a person placed (D-DSW68) has no table yet. How often the mirror
 * alone says "nothing" wrongly is M4/M5's measurement, not this unit's to correct.
 *
 * ── UNKNOWN ONLY WHEN THE MIRROR CANNOT BE SEEN TO BE CURRENT (U46, D-DSW100) ────────────────────
 * A quiet McLeod and a stopped connector look the same from 360 (E47): the connector posts only what
 * changed. The mirror counts as current only on a positive sign — it posted within `quietWindowMs` — and
 * that window is measured in Shadow (U46), never chosen. Until it is measured the caller passes null and
 * the answer is unknown: a "nothing next" read off a mirror nobody can vouch for is the guess D-DSW18
 * forbids.
 */
import type { DispatchBoardRow } from "../../dispatchBoardContract.js";
import { unitMeta, unknownAnswer, type UnitAnswer } from "../unit.js";

export const BOOKED_STATE_UNIT = unitMeta("booked_state", 1);

/** Where a commitment can come from (D-DSW68). Only `mcleod` is read in Build 1's first half. */
export const BOOKED_SOURCES = ["mcleod", "confirmed_draft", "hold"] as const;
export type BookedSource = (typeof BOOKED_SOURCES)[number];

export interface BookedStateInput {
  row: Pick<DispatchBoardRow, "unitNumber" | "next">;
  /** The mirror's newest posting (`org_integrations.last_synced_at` for McLeod); null when it never posted. */
  mirrorPostedAt: string | null;
  /** How long the mirror may be quiet and still count as current — U46's measured figure, or null until it is. */
  quietWindowMs: number | null;
}

export interface BookedState {
  /** The next commitment, or null: nothing next in every source that was read. */
  next: { source: BookedSource; loadId: string; ref: string | null; firstStopAt: string | null } | null;
  /** The sources this answer was read from — the ones not listed were not read, and "nothing" says nothing of them. */
  read: BookedSource[];
}

export function bookedState(input: BookedStateInput, now: Date): UnitAnswer<BookedState> {
  const { row, mirrorPostedAt, quietWindowMs } = input;
  if (quietWindowMs == null) return unknownAnswer("the McLeod mirror's quiet window is not measured yet (U46), so its being current cannot be seen");
  if (mirrorPostedAt == null) return unknownAnswer("the McLeod mirror has never posted");
  if (now.getTime() - Date.parse(mirrorPostedAt) > quietWindowMs) {
    return unknownAnswer(`truck ${row.unitNumber}: the McLeod mirror has posted nothing for longer than its quiet window`);
  }
  const n = row.next;
  return {
    next: n
      ? { source: "mcleod", loadId: n.loadId, ref: n.ref, firstStopAt: n.nextStop?.appointmentStart ?? n.nextStop?.appointmentEnd ?? null }
      : null,
    read: ["mcleod"],
  };
}
