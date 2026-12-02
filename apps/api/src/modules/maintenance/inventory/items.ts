import type { SupabaseClient } from "@supabase/supabase-js";
import type { EquipmentItemDto, EquipmentItemInput, EquipmentItemPatch } from "@silvicom/shared";
import { traced } from "../inspections/serviceError.js";
import { isServiceError, type ServiceError } from "./types.js";

/**
 * Equipment items — the saved "what we buy" (EQUIPMENT-ITEMS-PLAN.md EI2, migration 0688).
 *
 * ── ONE ORG, EVERY QUERY ──────────────────────────────────────────────────────────────────────
 * `equipment_items` has no client policy; the service role reads it, which bypasses RLS, so every
 * statement here filters `org_id` itself. The type an item names is held to the same org by 0688's
 * composite key, so a forged `assetTypeId` from another org is refused by the database (23503).
 *
 * ── THE PIECE COUNT ───────────────────────────────────────────────────────────────────────────
 * Read as a second query over `inventory_assets.item_id` and counted here, not embedded: a fleet's
 * pieces number in the hundreds (44 on production 2026-12-01), the column is indexed (0688), and an
 * embedded aggregate would lean on PostgREST resolving a three-column foreign key we have no other
 * reader of. Paged past PostgREST's 1,000-row cap so the count is never silently short.
 *
 * ── NO SILENT DELETE ──────────────────────────────────────────────────────────────────────────
 * Delete is offered only for an item nothing points at; 0688's `on delete restrict` refuses the rest
 * (23001) and the person is told to archive instead (D-EI7). Archiving hides an item from the picker
 * and keeps its name.
 */

const COLUMNS =
  "id, asset_type_id, name, manufacturer, model, default_cost, warranty_months, vendor, tac, notes, archived_at, asset_types(name)";

interface ItemRow {
  id: string;
  asset_type_id: string;
  name: string;
  manufacturer: string | null;
  model: string | null;
  default_cost: number | string | null;
  warranty_months: number | null;
  vendor: string | null;
  tac: string | null;
  notes: string | null;
  archived_at: string | null;
  asset_types: { name: string } | null;
}

const PAGE = 1000;

export const toItemDto = (r: ItemRow, pieces = 0): EquipmentItemDto => ({
  id: r.id,
  assetTypeId: r.asset_type_id,
  assetTypeName: r.asset_types?.name ?? "",
  name: r.name,
  manufacturer: r.manufacturer,
  model: r.model,
  defaultCost: r.default_cost === null ? null : Number(r.default_cost),
  warrantyMonths: r.warranty_months,
  vendor: r.vendor,
  tac: r.tac,
  notes: r.notes,
  archived: r.archived_at !== null,
  pieces,
});

/** How many pieces point at each item, for this org. */
async function pieceCounts(admin: SupabaseClient, orgId: string): Promise<Map<string, number> | ServiceError> {
  const counts = new Map<string, number>();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await admin
      .from("inventory_assets")
      .select("item_id")
      .eq("org_id", orgId)
      .not("item_id", "is", null)
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) return traced("pieceCounts", "db_error", "Could not count the pieces of each item", error);
    const rows = (data ?? []) as { item_id: string }[];
    for (const r of rows) counts.set(r.item_id, (counts.get(r.item_id) ?? 0) + 1);
    if (rows.length < PAGE) return counts;
  }
}

export async function listItems(
  admin: SupabaseClient,
  orgId: string,
  opts: { includeArchived?: boolean } = {},
): Promise<{ items: EquipmentItemDto[] } | ServiceError> {
  let q = admin.from("equipment_items").select(COLUMNS).eq("org_id", orgId);
  if (!opts.includeArchived) q = q.is("archived_at", null);
  // An org's items are tens (D-EI1: one per product bought), well inside one page; the cap is a guard.
  const { data, error } = await q.order("name", { ascending: true }).range(0, PAGE - 1);
  if (error) return traced("listItems", "db_error", "Could not load the items", error);
  const counts = await pieceCounts(admin, orgId);
  if (isServiceError(counts)) return counts;
  return { items: ((data ?? []) as unknown as ItemRow[]).map((r) => toItemDto(r, counts.get(r.id) ?? 0)) };
}

const row = (input: Partial<EquipmentItemInput>) => {
  const out: Record<string, unknown> = {};
  if (input.assetTypeId !== undefined) out.asset_type_id = input.assetTypeId;
  if (input.name !== undefined) out.name = input.name;
  if (input.manufacturer !== undefined) out.manufacturer = input.manufacturer || null;
  if (input.model !== undefined) out.model = input.model || null;
  if (input.defaultCost !== undefined) out.default_cost = input.defaultCost;
  if (input.warrantyMonths !== undefined) out.warranty_months = input.warrantyMonths;
  if (input.vendor !== undefined) out.vendor = input.vendor || null;
  if (input.tac !== undefined) out.tac = input.tac || null;
  if (input.notes !== undefined) out.notes = input.notes || null;
  return out;
};

/** 0688's refusals, in the person's words. Indexes told apart by NAME, as `assetsWrite.ts` does. */
const failure = (error: { code?: string; message?: string }, input: Partial<EquipmentItemInput>): ServiceError | null => {
  if (error.code === "23505" && /idx_equipment_items_name/.test(error.message ?? "")) {
    return { error: `There is already an item called ${input.name ?? "that"}.`, code: "duplicate_item" };
  }
  if (error.code === "23505" && /idx_equipment_items_tac/.test(error.message ?? "")) {
    return { error: "Another item already has that IMEI model code.", code: "duplicate_item_tac" };
  }
  if (error.code === "23503" && /inventory_assets_item_fk/.test(error.message ?? "")) {
    return {
      error: "Pieces of this item are filed under its current type, so its type cannot change. Make a new item instead.",
      code: "item_type_in_use",
    };
  }
  if (error.code === "23503") return { error: "That type is not available.", code: "unknown_asset_type" };
  return null;
};

/** `insert`, never `upsert` (`lint:upserts`); a repeated name is reported, not merged. */
export async function createItem(
  admin: SupabaseClient,
  orgId: string,
  input: EquipmentItemInput,
  actorId: string | null,
): Promise<EquipmentItemDto | ServiceError> {
  const { data, error } = await admin
    .from("equipment_items")
    .insert({ org_id: orgId, ...row(input), created_by: actorId })
    .select(COLUMNS)
    .single();
  if (error) return failure(error, input) ?? traced("createItem", "db_error", "Could not save the item", error);
  return toItemDto(data as unknown as ItemRow, 0);
}

export async function updateItem(
  admin: SupabaseClient,
  orgId: string,
  itemId: string,
  patch: EquipmentItemPatch,
): Promise<EquipmentItemDto | null | ServiceError> {
  const { archived, ...fields } = patch;
  const out = row(fields);
  if (archived !== undefined) out.archived_at = archived ? new Date().toISOString() : null;
  if (Object.keys(out).length === 0) return { error: "Nothing to change.", code: "empty_patch" };

  const { data, error } = await admin
    .from("equipment_items")
    .update({ ...out, updated_at: new Date().toISOString() })
    .eq("org_id", orgId)
    .eq("id", itemId)
    .select(COLUMNS)
    .maybeSingle();
  if (error) return failure(error, fields) ?? traced("updateItem", "db_error", "Could not update the item", error);
  if (!data) return null;
  const counts = await pieceCounts(admin, orgId);
  if (isServiceError(counts)) return counts;
  return toItemDto(data as unknown as ItemRow, counts.get(itemId) ?? 0);
}

/** Only an item nothing points at; the rest are archived (D-EI7). */
export async function deleteItem(
  admin: SupabaseClient,
  orgId: string,
  itemId: string,
): Promise<boolean | ServiceError> {
  const { data, error } = await admin
    .from("equipment_items")
    .delete()
    .eq("org_id", orgId)
    .eq("id", itemId)
    .select("id")
    .maybeSingle();
  if (error) {
    // `on delete restrict` raises 23001; 23503 is the same refusal from a deferred check.
    if (error.code === "23001" || error.code === "23503") {
      return { error: "Equipment on file is this item, so it can't be deleted. Archive it to hide it from the list.", code: "item_in_use" };
    }
    return traced("deleteItem", "db_error", "Could not delete the item", error);
  }
  return Boolean(data);
}
