import { z } from "zod";
import { BOARD_HOS_STALE_MS } from "./dispatchBoard.js";
import { dispatchBoardHosSchema, type DispatchBoardHos } from "./dispatchBoardContract.js";

/**
 * The driver's own hours-of-service clocks (DRIVER-APP-ENTERPRISE-PLAN DF-12, S8b, D-DA8): read from
 * `driver_hos_clocks` — Samsara's clocks, polled every 5 min (0450) — never computed and never edited here.
 * Samsara stays the ELD of record (49 CFR 395.8, 395.22); the app shows what it last said, with its age.
 *
 *   current     — clocks younger than the board's stale window (`BOARD_HOS_STALE_MS`, the same rule `freshHos` uses);
 *   stale       — clocks older than that: shown, greyed, as "as of" an old time, never as now;
 *   not_linked  — the driver has no Samsara driver id, so there are no clocks to read;
 *   no_clock    — linked, but Samsara has sent no clocks for them.
 */
export const DRIVER_HOS_STATES = ["current", "stale", "not_linked", "no_clock"] as const;
export type DriverHosState = (typeof DRIVER_HOS_STATES)[number];

export const driverHosResponseSchema = z.object({
  state: z.enum(DRIVER_HOS_STATES),
  hos: dispatchBoardHosSchema.nullable(),
});
export type DriverHosResponse = z.infer<typeof driverHosResponseSchema>;

export function driverHosState(linked: boolean, hos: DispatchBoardHos | null, now: Date): DriverHosState {
  if (!linked) return "not_linked";
  if (!hos) return "no_clock";
  return now.getTime() - Date.parse(hos.fetchedAt) > BOARD_HOS_STALE_MS ? "stale" : "current";
}
