import { z } from "zod";
import { recordId } from "../recordId.js";

/**
 * The breakdown case's wire contract (REPAIR-SEARCH-PLAN.md RS5b, D-IRS2). The vocabularies are 0675's
 * CHECK lists — `breakdownContract.test.ts` reads the migration and holds them equal, so the API, the
 * web and the database cannot drift.
 */

export const BREAKDOWN_STATUSES = ["open", "shop_chosen", "driver_sent", "in_repair", "closed"] as const;
export type BreakdownStatus = (typeof BREAKDOWN_STATUSES)[number];

export const BREAKDOWN_OPENED_FROM = ["follow_up", "unit_page", "list", "driver_app"] as const;
export type BreakdownOpenedFrom = (typeof BREAKDOWN_OPENED_FROM)[number];

export const BREAKDOWN_CLOSE_REASONS = ["repaired_on_road", "repaired_in_shop", "towed_in", "not_needed", "duplicate"] as const;
export type BreakdownCloseReason = (typeof BREAKDOWN_CLOSE_REASONS)[number];

export const BREAKDOWN_ORIGIN_SOURCES = ["samsara_stored", "samsara_live", "manual"] as const;
export type BreakdownOriginSource = (typeof BREAKDOWN_ORIGIN_SOURCES)[number];

export const BREAKDOWN_EVENT_KINDS = [
  "opened", "located", "described", "searched", "called", "chosen", "sent_to_driver", "linked_work_order", "note", "closed",
] as const;
export type BreakdownEventKind = (typeof BREAKDOWN_EVENT_KINDS)[number];

/** What a dispatcher heard on the phone (plan §7.4). */
export const BREAKDOWN_CALL_RESULTS = ["can_do", "cannot_do", "no_answer", "wrong_number"] as const;
export type BreakdownCallResult = (typeof BREAKDOWN_CALL_RESULTS)[number];

/** How the shop reached the driver. `copied` is the interim until Q-IRS11 (plan §7.6). */
export const BREAKDOWN_SEND_CHANNELS = ["samsara", "copied"] as const;

/**
 * A position older than this is shown with its age and a "Change location" prompt (plan §6.4). Samsara's
 * own offline bound (`livemap.ts` OFFLINE_BOUND_SECONDS) — one number for "this truck is not reporting".
 */
export const BREAKDOWN_POSITION_STALE_SECONDS = 15 * 60;

const note = z.string().trim().max(500);

export const openBreakdownSchema = z
  .object({
    unitKind: z.enum(["truck", "trailer"]),
    vehicleId: recordId().optional(),
    trailerId: recordId().optional(),
    openedFrom: z.enum(BREAKDOWN_OPENED_FROM).default("list"),
    followUpId: recordId().optional(),
  })
  .refine((v) => (v.unitKind === "truck" ? !!v.vehicleId && !v.trailerId : !!v.trailerId && !v.vehicleId), {
    message: "Choose the truck or the trailer that broke down.",
  })
  .refine((v) => (v.openedFrom === "follow_up") === !!v.followUpId, { message: "A breakdown opened from a follow-up names it." });
export type OpenBreakdownInput = z.infer<typeof openBreakdownSchema>;

/** One act on a case. `version` is the case's version the screen saw (optimistic, like follow-ups). */
export const breakdownActionSchema = z.discriminatedUnion("action", [
  // Samsara-sourced locations are set by the server when the case opens; a person sets only a manual one.
  z.object({ action: z.literal("located"), version: z.number().int(), lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }),
  z.object({
    action: z.literal("described"),
    version: z.number().int(),
    chips: z.array(z.string().min(1).max(40)).max(8),
    note: note.optional(),
    canMove: z.boolean().nullable().optional(),
    loaded: z.boolean().nullable().optional(),
    hazmat: z.boolean().nullable().optional(),
    reeferRunning: z.boolean().nullable().optional(),
  }),
  z.object({ action: z.literal("called"), version: z.number().int(), shopId: recordId(), result: z.enum(BREAKDOWN_CALL_RESULTS) }),
  z.object({ action: z.literal("chosen"), version: z.number().int(), shopId: recordId() }),
  z.object({ action: z.literal("sent_to_driver"), version: z.number().int(), channel: z.enum(BREAKDOWN_SEND_CHANNELS) }),
  z.object({ action: z.literal("linked_work_order"), version: z.number().int(), workOrderId: z.string().trim().min(1).max(64) }),
  z.object({ action: z.literal("note"), version: z.number().int(), note: note.min(1) }),
  z.object({ action: z.literal("closed"), version: z.number().int(), reason: z.enum(BREAKDOWN_CLOSE_REASONS) }),
]);
export type BreakdownAction = z.infer<typeof breakdownActionSchema>;

export interface BreakdownOrigin {
  lat: number;
  lng: number;
  source: BreakdownOriginSource;
  /** When the position was true (Samsara's sample time), not when it was read. */
  at: string;
  /** Older than BREAKDOWN_POSITION_STALE_SECONDS when the case was located. */
  stale: boolean;
}

export interface BreakdownSummary {
  id: string;
  unitKind: "truck" | "trailer";
  unitId: string;
  /** "1234", or null when the roster no longer has the unit. */
  unitNumber: string | null;
  status: BreakdownStatus;
  problemChips: string[];
  openedAt: string;
  updatedAt: string;
  version: number;
}

export interface BreakdownEvent {
  kind: BreakdownEventKind;
  fromStatus: BreakdownStatus | null;
  toStatus: BreakdownStatus;
  payload: Record<string, unknown>;
  actorId: string | null;
  at: string;
}

export interface BreakdownDetail extends BreakdownSummary {
  openedFrom: BreakdownOpenedFrom;
  followUpId: string | null;
  problemNote: string | null;
  canMove: boolean | null;
  loaded: boolean | null;
  hazmat: boolean | null;
  reeferRunning: boolean | null;
  origin: BreakdownOrigin | null;
  chosenShopId: string | null;
  fleetpalWorkOrderId: string | null;
  closeReason: BreakdownCloseReason | null;
  closedAt: string | null;
  events: BreakdownEvent[];
}

/** Staff corrections to a shop (plan §5.2 rung 6, §6.4): a pin, preferred, blocked. */
export const shopEditSchema = z.discriminatedUnion("edit", [
  z.object({ edit: z.literal("pin"), lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }),
  z.object({ edit: z.literal("preferred"), preferred: z.boolean() }),
  z.object({ edit: z.literal("block"), reason: z.string().trim().min(3).max(300) }),
  z.object({ edit: z.literal("unblock") }),
]);
export type ShopEdit = z.infer<typeof shopEditSchema>;
