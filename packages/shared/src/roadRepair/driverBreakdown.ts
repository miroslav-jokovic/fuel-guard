import { z } from "zod";
import { recordId } from "../recordId.js";
import type { BreakdownStatus } from "./breakdownContract.js";

/**
 * The driver's "Report a breakdown" (DRIVER-APP-ENTERPRISE-PLAN S8a, DF-11; ruled Q-DA3 (a), 2026-12-04). The driver
 * names which of THEIR units — the truck the roster assigns them, or the trailer hooked to it — and whether it can
 * still move; the server finds the unit and opens the case through the same door the office uses, stamped
 * `driver_app`. The outbox record id rides in the case's event, so a resend is one report.
 */
export const driverBreakdownRequestSchema = z.object({
  action_id: recordId(),
  unit_kind: z.enum(["truck", "trailer"]),
  /** Null = "I don't know": 0681 keeps "not yet said" apart from "no". */
  can_move: z.boolean().nullable(),
  note: z.string().trim().max(500).nullish(),
});
export type DriverBreakdownRequest = z.infer<typeof driverBreakdownRequestSchema>;

export interface DriverBreakdownUnit {
  id: string;
  unitNumber: string | null;
  /** The unit's open case, if it has one — "the office already knows" on the screen. */
  openStatus: BreakdownStatus | null;
}

export interface DriverBreakdownUnitsResponse {
  truck: DriverBreakdownUnit | null;
  trailer: DriverBreakdownUnit | null;
}

/** What the phone is told after a report: a new case, the unit's case it joined, or a resend of either. */
export type DriverBreakdownOutcome = "opened" | "added_to_open_case" | "replayed";
