import { z } from "zod";
import { IDLE_TEXT_HOLDS, type IdleTextHold } from "./idleTexts.js";

/**
 * Follow-ups › Idling — the wire shape of the idle-text episodes (docs/plans/maintenance/IDLE-TEXTS-PLAN.md
 * IT4, D-IT11): every stop at which a parked truck idled 15+ minutes, the gate's latest decision and its
 * reason, and the texts decided for it. One contract for the API that serves it and the tab that reads it.
 */

/** The days the tab can show. Today is the carrier's calendar day; the week is the last seven. */
export const IDLE_EPISODE_RANGES = ["today", "week"] as const;
export type IdleEpisodeRange = (typeof IDLE_EPISODE_RANGES)[number];

export const IDLE_EPISODE_DECISIONS = ["watching", "would_text", "texted", "held"] as const;
export type IdleEpisodeDecisionValue = (typeof IDLE_EPISODE_DECISIONS)[number];

/** The tab's words for a decision — the filter and the badge read the same ones. */
export const IDLE_EPISODE_DECISION_LABELS: Record<IdleEpisodeDecisionValue, string> = {
  watching: "Idling",
  would_text: "Would text",
  texted: "Texted",
  held: "Held",
};

/** How a stop ended, in the tab's words. */
export const IDLE_EPISODE_END_LABELS = {
  engine_off: "Engine off",
  engine_on: "Engine back on",
  moved: "Drove off",
  stale: "No data",
} as const;

const iso = z.string();

export const idleEpisodeTextSchema = z.object({
  kind: z.enum(["first", "second", "evening"]),
  mode: z.enum(["watch", "sent", "failed"]),
  at: iso,
  body: z.string(),
});

export const idleEpisodeLineSchema = z.object({
  id: z.string(),
  unit: z.string().nullable(),
  driverName: z.string().nullable(),
  driverPhone: z.string().nullable(),
  state: z.string().nullable(),
  lat: z.number(),
  lng: z.number(),
  idleSince: iso,
  endedAt: iso.nullable(),
  endReason: z.enum(["engine_off", "engine_on", "moved", "stale"]).nullable(),
  idleMinutes: z.number(),
  decision: z.enum(IDLE_EPISODE_DECISIONS),
  holdReason: z.string().nullable(),
  samsaraIncidentUrl: z.string().nullable(),
  texts: z.array(idleEpisodeTextSchema),
});
export type IdleEpisodeLine = z.infer<typeof idleEpisodeLineSchema>;

export const idleEpisodeListSchema = z.object({
  episodes: z.array(idleEpisodeLineSchema),
  /** off | watch | on — the tab says plainly that Watch sends nothing. */
  mode: z.enum(["off", "watch", "on"]),
  /** True when the read hit its cap, so the tab says the list is not complete rather than looking short. */
  truncated: z.boolean(),
});
export type IdleEpisodeList = z.infer<typeof idleEpisodeListSchema>;

export const idleEpisodeQuerySchema = z.object({
  range: z.enum(IDLE_EPISODE_RANGES).default("today"),
});

/** A hold reason in the tab's words; an unknown key (a newer server) is shown as itself rather than hidden. */
export function idleHoldLabel(reason: string | null): string | null {
  if (!reason) return null;
  return (IDLE_TEXT_HOLDS as Record<string, string>)[reason] ?? reason;
}

/** Re-exported so the tab names a reason by the gate's own key type. */
export type { IdleTextHold };
