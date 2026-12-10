import { z } from "zod";
import { recordId } from "../recordId.js";

/**
 * Adopting an Overture place into the org's repair shops (REPAIR-SEARCH-PLAN §7.4–§7.5; MAIN's audit ruling Q3,
 * 2026-12-09: the claim writer's next step is a door and a route, no screen yet).
 *
 * The search ranks open-map places that belong to no org (0739). Everything the org RECORDS about a shop names a
 * `repair_shops` id — a call's claims (0673), the shop a breakdown was sent to (`breakdowns.chosen_shop_id`, 0681) —
 * so a place found only on the open map has to be adopted first. 0763's `adopt_overture_place` does it once per
 * (org, place), from the SERVING release only, and answers the same row on a second adoption.
 *
 * The request carries only the place's id: what is copied (name, phone, address, point) is read from the serving
 * release by the database, never taken from the caller, so a person cannot put a name on the org's list that the
 * open map does not say. The length is 0739's `overture_id` CHECK.
 */
export const OVERTURE_ID_MAX = 64;

export const shopAdoptRequestSchema = z
  .object({ overtureId: z.string().trim().min(1).max(OVERTURE_ID_MAX) })
  .strict();
export type ShopAdoptRequest = z.infer<typeof shopAdoptRequestSchema>;

/** The org's shop row for the place, and whether this call made it (false: it was already adopted). */
export const shopAdoptResponseSchema = z.object({ id: recordId(), created: z.boolean() }).strict();
export type ShopAdoptResponse = z.infer<typeof shopAdoptResponseSchema>;
