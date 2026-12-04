import { z } from "zod";
import { recordId } from "./recordId.js";

/**
 * "Running late" (DRIVER-APP-ENTERPRISE-PLAN DF-10, S8d; D-DA10): the driver's own statement of a new arrival time at
 * the next stop and why, picked from a list — never an ETA the app computes (D-DV13). Saved as a `running_late` load
 * event (0711) the dispatch board shows; it reaches McLeod as a call-in at MK6 (S9), not before.
 *
 * The reasons are the ones a driver can name from the cab. A breakdown is NOT one of them: it is "Report a problem"
 * (DF-11), which opens a breakdown case. 0711's function holds the same list; the PGlite matrix `driver-running-late` pins that the two
 * agree.
 */
export const RUNNING_LATE_REASONS = ["traffic", "weather", "previous_stop_delay", "hours_of_service", "road_closure", "other"] as const;
export type RunningLateReason = (typeof RUNNING_LATE_REASONS)[number];

export const RUNNING_LATE_REASON_LABELS: Record<RunningLateReason, string> = {
  traffic: "Traffic",
  weather: "Weather",
  previous_stop_delay: "Held up at the last stop",
  hours_of_service: "Hours of service break",
  road_closure: "Road closed or detour",
  other: "Something else",
};

/** How far ahead a new time may be: a week. Further is a typo, not a plan. */
export const RUNNING_LATE_MAX_HOURS = 168;

export const runningLateRequestSchema = z.object({
  /** The outbox record id (D-MK23): a replay writes nothing twice. */
  action_id: recordId(),
  stop_id: recordId(),
  eta: z.string().datetime({ offset: true }),
  reason: z.enum(RUNNING_LATE_REASONS),
  occurred_at: z.string().datetime({ offset: true }).optional(),
});
export type RunningLateRequest = z.infer<typeof runningLateRequestSchema>;
