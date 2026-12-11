import { z } from "zod";
import { recordId } from "../recordId.js";
import { DETECTOR_BREAKDOWN_ORIGINS } from "../ops/playbooks/repairsSignals.js";

/**
 * The breakdown case's API contract (REPAIR-SEARCH-PLAN RS5b, D-IRS2). The lists are 0681's CHECKs and the cases of
 * `act_on_breakdown`; `supabase/tests/breakdowns.test.mjs` holds each equal to its SQL, so a list that drifts from
 * the database fails there, not in production.
 */
export const BREAKDOWN_STATUSES = ["open", "shop_chosen", "driver_sent", "in_repair", "closed"] as const;
export type BreakdownStatus = (typeof BREAKDOWN_STATUSES)[number];

/** Every act `act_on_breakdown` takes. `opened` is an event kind, never an act: opening is `open_breakdown`. */
export const BREAKDOWN_ACTIONS = [
  "located", "described", "searched", "called", "chosen", "sent_to_driver", "linked_work_order", "note", "closed",
] as const;
export type BreakdownAction = (typeof BREAKDOWN_ACTIONS)[number];

export const BREAKDOWN_CLOSE_REASONS = ["repaired_on_road", "repaired_in_shop", "towed_in", "not_needed", "duplicate"] as const;
export type BreakdownCloseReason = (typeof BREAKDOWN_CLOSE_REASONS)[number];

/**
 * Where an office person opens a case from. `driver_app` is 0681's fourth value, and it is not here on purpose: the
 * driver's own route (S8a, DRIVER-APP-ENTERPRISE-PLAN Q-DA3) stamps it, so no office caller can claim a driver opened it.
 */
export const OFFICE_BREAKDOWN_ORIGINS = ["follow_up", "unit_page", "list"] as const;

/**
 * Every value `breakdowns.opened_from` can hold: the office's, the driver's, and 0740's five detector origins, read
 * from `DETECTOR_BREAKDOWN_ORIGINS` (repairsSignals.ts) rather than restated — that list is held equal to 0740's
 * CHECK by `breakdown-signal-sources.test.mjs` (RW-R1d, D-RW39). A detector's origin is never a request's: the open
 * request above still takes only the office's three.
 */
export type BreakdownOrigin = (typeof OFFICE_BREAKDOWN_ORIGINS)[number] | "driver_app" | (typeof DETECTOR_BREAKDOWN_ORIGINS)[number];

export const breakdownOpenRequestSchema = z
  .discriminatedUnion("unit_kind", [
    z.object({ unit_kind: z.literal("truck"), vehicle_id: recordId() }).strict(),
    z.object({ unit_kind: z.literal("trailer"), trailer_id: recordId() }).strict(),
  ])
  .and(
    z.object({
      opened_from: z.enum(OFFICE_BREAKDOWN_ORIGINS),
      follow_up_id: recordId().optional(),
    }),
  )
  .refine((v) => (v.opened_from === "follow_up") === (v.follow_up_id !== undefined), {
    message: "A case opened from a follow-up names that follow-up, and only then",
    path: ["follow_up_id"],
  });
export type BreakdownOpenRequest = z.infer<typeof breakdownOpenRequestSchema>;

/**
 * One act. The payload's shape belongs to the act and is checked by `act_on_breakdown` itself (BD004): the database
 * is the one place every caller passes, so a second copy of each act's rules here would be a second answer. The 4 KB
 * cap is 0681's own on `breakdown_events.payload`.
 */
/** UTF-8 length without TextEncoder: this package carries no DOM or Node lib, and Postgres counts bytes, not chars. */
const utf8Bytes = (s: string): number => encodeURIComponent(s).replace(/%[0-9A-F]{2}/g, "x").length;

export const breakdownActRequestSchema = z.object({
  version: z.number().int().min(1),
  action: z.enum(BREAKDOWN_ACTIONS),
  payload: z
    .record(z.string(), z.unknown())
    .default({})
    .refine((p) => utf8Bytes(JSON.stringify(p)) <= 4096, "An act's details are at most 4 KB"),
});
export type BreakdownActRequest = z.infer<typeof breakdownActRequestSchema>;

export const breakdownListQuerySchema = z.object({ state: z.enum(["open", "closed", "all"]).default("open") });
export type BreakdownListQuery = z.infer<typeof breakdownListQuerySchema>;

export interface BreakdownSummary {
  id: string;
  unitKind: "truck" | "trailer";
  vehicleId: string | null;
  trailerId: string | null;
  status: BreakdownStatus;
  openedFrom: BreakdownOrigin;
  /** 0740: `policy:<playbook>` when a detector opened the case; null when a person did. */
  openedByPolicy: string | null;
  problemChips: string[];
  problemNote: string | null;
  canMove: boolean | null;
  loaded: boolean | null;
  hazmat: boolean | null;
  reeferRunning: boolean | null;
  origin: { lat: number; lng: number; source: "samsara_stored" | "samsara_live" | "manual"; at: string } | null;
  chosenShopId: string | null;
  fleetpalWorkOrderId: string | null;
  closeReason: BreakdownCloseReason | null;
  closedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface BreakdownEvent {
  id: string;
  /**
   * `signal` (0740) is a detector's event — never a person's act, so it is not in `BREAKDOWN_ACTIONS`. The three
   * `issue_*` kinds are 0753's FleetPal issue on a `can_wait` case: proposed (a policy), approved (a person),
   * recorded (a policy, once FleetPal answers) — written only by 0753's doors, never by `act_on_breakdown`.
   * `linked_repair_work_order` (0772) is written only by its own door when a person approves a 360 order for the case.
   */
  kind: "opened" | "signal" | "issue_proposed" | "issue_approved" | "issue_recorded" | "linked_repair_work_order" | BreakdownAction;
  fromStatus: BreakdownStatus | null;
  toStatus: BreakdownStatus;
  payload: Record<string, unknown>;
  actorId: string | null;
  /** 0740: `policy:<playbook>` when a detector recorded the event; null when a person did. Never both. */
  policy: string | null;
  at: string;
}

export interface BreakdownDetail extends BreakdownSummary {
  events: BreakdownEvent[];
}

/**
 * 0681's SQLSTATEs → the API's answer, and 0753's BD006. BD005 (append-only) is never reached through the RPCs and
 * stays a 500.
 */
export const BREAKDOWN_ERRORS: Record<string, { status: number; code: string; message: string }> = {
  BD001: { status: 404, code: "not_found", message: "That breakdown, unit, follow-up or shop is not in this organization" },
  BD002: { status: 409, code: "conflict", message: "Somebody else changed this breakdown — reload it and try again" },
  BD003: { status: 409, code: "invalid_action", message: "That step is not possible for a breakdown in this state" },
  BD004: { status: 422, code: "missing_value", message: "That step is missing a value it needs" },
  // 0753 `record_breakdown_issue`: the case already records a DIFFERENT FleetPal issue (two FleetPal records for one
  // case). Before R#6 this code was missing here, so `refusal()` threw it as a fault instead of answering it.
  BD006: { status: 409, code: "fleetpal_conflict", message: "This breakdown already records a different FleetPal issue" },
};
