import { z } from "zod";
import { recordId } from "./recordId.js";

/**
 * Equipment ITEMS — the saved "what we buy" between a type and a piece (EQUIPMENT-ITEMS-PLAN.md EI2;
 * migration 0688; owner 2026-12-01: "the same model should be in a list we can select").
 *
 * ── THREE LEVELS (D-EI1) ──────────────────────────────────────────────────────────────────────
 * Type ("Tablet": how a thing is tracked, who holds it) → Item ("TCL 8189R Tablet (AT&T)": maker,
 * model, default cost, warranty months, vendor, IMEI model code) → piece (A-0412). Snipe-IT's Asset
 * Model, ServiceNow's Hardware Model and Odoo's Product Template are the same level.
 *
 * ── WHAT AN ITEM DOES NOT CARRY (D-EI2) ───────────────────────────────────────────────────────
 * `serialized` and `held_by`: those are the TYPE's, and an item names its type. The DTO carries the
 * type's id and name for display only; anything that decides tracking reads the type.
 *
 * ── THE PIECE KEEPS ITS OWN COPY (D-EI5) ──────────────────────────────────────────────────────
 * `pieceDefaultsFromItem` is the ONE function that turns an item and a purchase date into a new
 * piece's fields — the Add equipment form fills from it; nothing else restates the rule. After that
 * the piece's maker, model, cost and warranty are its own, so editing the item next year does not
 * rewrite what last year's pieces cost.
 */

const trimmedText = (max: number) => z.string().trim().max(max);
const optionalText = (max: number) => trimmedText(max).nullable();

/** An IMEI's first eight digits — the Type Allocation Code, i.e. the device model (3GPP TS 23.003). */
export const TAC_LENGTH = 8;
export const tacSchema = z.string().regex(/^[0-9]{8}$/, "The model code is the first 8 digits of an IMEI.");
export const tacOf = (imei: string): string | null => (/^[0-9]{15}$/.test(imei) ? imei.slice(0, TAC_LENGTH) : null);

export const equipmentItemDtoSchema = z.object({
  id: recordId(),
  assetTypeId: recordId(),
  /** Display only — tracking and holder are read from the type itself (D-EI2). */
  assetTypeName: z.string(),
  name: trimmedText(120),
  manufacturer: optionalText(120),
  model: optionalText(64),
  defaultCost: z.number().nonnegative().nullable(),
  warrantyMonths: z.number().int().min(0).max(120).nullable(),
  vendor: optionalText(120),
  tac: z.string().nullable(),
  notes: optionalText(2000),
  /** Hidden from the picker; still named by the pieces that point at it (D-EI7). */
  archived: z.boolean(),
  /** How many pieces point at it. An item with pieces cannot be deleted, only archived. */
  pieces: z.number().int().nonnegative(),
});
export type EquipmentItemDto = z.infer<typeof equipmentItemDtoSchema>;

export const equipmentItemInputSchema = z.object({
  assetTypeId: recordId(),
  name: trimmedText(120).min(1, "Name the item."),
  manufacturer: optionalText(120).optional(),
  model: optionalText(64).optional(),
  defaultCost: z.number().nonnegative().nullable().optional(),
  warrantyMonths: z.number().int().min(0, "Months can't be negative.").max(120, "Ten years at most.").nullable().optional(),
  vendor: optionalText(120).optional(),
  tac: tacSchema.nullable().optional(),
  notes: optionalText(2000).optional(),
});
export type EquipmentItemInput = z.infer<typeof equipmentItemInputSchema>;

/** An edit: any field, plus archiving. `archived: false` brings an item back to the picker. */
export const equipmentItemPatchSchema = equipmentItemInputSchema.partial().extend({ archived: z.boolean().optional() });
export type EquipmentItemPatch = z.infer<typeof equipmentItemPatchSchema>;

/**
 * A warranty's end: the purchase date plus N months, clamped to the target month's last day —
 * Postgres's own `date + interval 'N months'` rule (Jan 31 + 1 month = Feb 28), which 0688's backfill
 * used, so a piece added here and a piece backfilled there agree to the day. Null when either is
 * missing, or the date is not a YYYY-MM-DD calendar date.
 */
export function warrantyEndFrom(purchasedAt: string | null | undefined, months: number | null | undefined): string | null {
  if (!purchasedAt || months == null) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(purchasedAt);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const total = y * 12 + (mo - 1) + months;
  const ty = Math.floor(total / 12);
  const tm = total % 12; // 0-based
  const lastDay = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  const day = Math.min(d, lastDay);
  return `${String(ty).padStart(4, "0")}-${String(tm + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** What a new piece takes from its item (D-EI5) — the one statement of the rule. */
export interface PieceDefaults {
  assetTypeId: string;
  manufacturer: string | null;
  model: string | null;
  purchaseCost: number | null;
  warrantyExpiresAt: string | null;
}

export function pieceDefaultsFromItem(
  item: Pick<EquipmentItemDto, "assetTypeId" | "manufacturer" | "model" | "defaultCost" | "warrantyMonths">,
  purchasedAt: string | null | undefined,
): PieceDefaults {
  return {
    assetTypeId: item.assetTypeId,
    manufacturer: item.manufacturer,
    model: item.model,
    purchaseCost: item.defaultCost,
    warrantyExpiresAt: warrantyEndFrom(purchasedAt, item.warrantyMonths),
  };
}

/** The live item whose model code a scanned IMEI carries (D-EI6), or null. One per TAC per org, by 0688's index. */
export function itemForImei<T extends Pick<EquipmentItemDto, "tac" | "archived">>(items: readonly T[], imei: string): T | null {
  const tac = tacOf(imei);
  if (!tac) return null;
  return items.find((i) => !i.archived && i.tac === tac) ?? null;
}
