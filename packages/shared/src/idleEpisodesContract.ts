import { z } from "zod";
import { IDLE_TEXT_HOLDS, type IdleTextHold } from "./idleTexts.js";

/**
 * Follow-ups › Idling — the wire shape of the idle-text episodes (docs/plans/maintenance/IDLE-TEXTS-PLAN.md
 * IT4, D-IT11): every stop at which a parked truck idled 15+ minutes, the gate's latest decision and its
 * reason, and the texts decided for it. One contract for the API that serves it and the tab that reads it.
 */

/**
 * The days the tab shows: the house date filter's From/To (`DateRangeFilter`), calendar days of the
 * carrier's zone, both ends included; no days picked is today. Until 2026-12-01 it was a "Today / Last 7
 * days" choice of its own, the one list on the app that did not filter dates the way every other does.
 * A month at most: ~300 stops a day were measured (plan §1), and the read says when it hit its cap.
 */
export const IDLE_EPISODE_MAX_DAYS = 31;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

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
  mode: z.enum(["off", "watch", "on"] as const),
  /** True when the read hit its cap, so the tab says the list is not complete rather than looking short. */
  truncated: z.boolean(),
});
export type IdleEpisodeList = z.infer<typeof idleEpisodeListSchema>;

export const idleEpisodeQuerySchema = z
  .object({ from: day.optional(), to: day.optional() })
  .refine((q) => !q.from || !q.to || q.from <= q.to, { message: "from is after to" });
export type IdleEpisodeQuery = z.infer<typeof idleEpisodeQuerySchema>;

/** A hold reason in the tab's words; an unknown key (a newer server) is shown as itself rather than hidden. */
export function idleHoldLabel(reason: string | null): string | null {
  if (!reason) return null;
  return (IDLE_TEXT_HOLDS as Record<string, string>)[reason] ?? reason;
}

/** Re-exported so the tab names a reason by the gate's own key type. */
export type { IdleTextHold };

/**
 * The switch (D-IT7), on Settings › Notifications. Watch runs the detector and records what it would text;
 * On sends; Off stops detection. On is refused while the driver number is not set up on the server —
 * which it is only once the carriers approved its filing (D-IT10), so the switch cannot outrun it.
 */
export const IDLE_TEXT_MODES = ["off", "watch", "on"] as const;
export type IdleTextModeValue = (typeof IDLE_TEXT_MODES)[number];
export const IDLE_TEXT_MODE_LABELS: Record<IdleTextModeValue, string> = { off: "Off", watch: "Watch", on: "On" };

export const idleTextSettingsSchema = z.object({ mode: z.enum(IDLE_TEXT_MODES) });
export type IdleTextSettings = z.infer<typeof idleTextSettingsSchema>;

export const idleTextStatusSchema = z.object({
  mode: z.enum(IDLE_TEXT_MODES),
  updatedAt: z.string().nullable(),
  updatedByName: z.string().nullable(),
  /** The driver number is set up on this server: On can be chosen. */
  lineReady: z.boolean(),
});
export type IdleTextStatus = z.infer<typeof idleTextStatusSchema>;

