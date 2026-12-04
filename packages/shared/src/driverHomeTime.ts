import { z } from "zod";
import { homeTimeState, isHomeTimeLive, type HomeTimeTimes } from "./homeTime.js";
import { HOME_TIME_STATES } from "./homeTimeContract.js";

/**
 * The driver's own home time, read side (DRIVER-APP-ENTERPRISE-PLAN DF-18, S8e): the period that is live now — scheduled,
 * home, or overdue — and the last one that ended. The state is `homeTimeState`, the one derivation every office surface
 * reads (HOME-TIME-VISIBILITY-PLAN D-HT21), never stored (D-HT4). The driver's REQUEST for home time waits on B-MK8.
 */
export const driverHomeTimeResponseSchema = z.object({
  current: z
    .object({ state: z.enum(HOME_TIME_STATES), startAt: z.string(), expectedReturnAt: z.string() })
    .nullable(),
  last: z.object({ startAt: z.string(), endAt: z.string() }).nullable(),
});
export type DriverHomeTimeResponse = z.infer<typeof driverHomeTimeResponseSchema>;

/**
 * From one driver's periods (any order): the live one (D-HT3 allows one at a time; the newest start wins if a feed ever
 * broke that) and the latest that ENDED — a canceled period never happened, so it is never "last home".
 */
export function driverHomeTime(periods: readonly HomeTimeTimes[], now: Date): DriverHomeTimeResponse {
  const live = periods.filter(isHomeTimeLive).sort((a, b) => Date.parse(b.startAt) - Date.parse(a.startAt))[0];
  const ended = periods
    .filter((p) => p.canceledAt === null && p.endAt !== null)
    .sort((a, b) => Date.parse(b.endAt!) - Date.parse(a.endAt!))[0];
  return {
    current: live ? { state: homeTimeState(live, now), startAt: live.startAt, expectedReturnAt: live.expectedReturnAt } : null,
    last: ended ? { startAt: ended.startAt, endAt: ended.endAt! } : null,
  };
}
