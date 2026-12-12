import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Where each FleetPal collection got to (FLEETPAL-INTEGRATION-PLAN.md F2, §2.7).
 *
 * ── TWO POSITIONS, NOT ONE, AND CONFLATING THEM IS THE BUG THIS FILE EXISTS TO PREVENT ─────────
 * Most FleetPal resources carry an `updated` field and accept an **exclusive** `updated_after`
 * filter, so storing the highest `updated` seen resumes exactly where the last sweep stopped
 * without re-delivering its own row. That is `watermark`.
 *
 * But `defects`, `expirations`, `shops` and the purchase-order receipts have **no `updated` column
 * at all** — the vendor's documentation says so, and their endpoints expose `detected_after` /
 * `created_after` instead, which are about when a thing came into existence and NOT about when it
 * last changed. That is `windowEnd`.
 *
 * ⚠ Writing a window position into `watermark` would make a later reader treat it as one and skip
 * everything that CHANGED without being re-created — a defect that was resolved after the last
 * sweep would never be seen to have resolved. Two columns is the schema refusing to let that
 * happen; `advance` below takes one or the other and never both.
 */

export type SyncPosition =
  | { kind: "watermark"; at: string }
  | { kind: "window"; to: string };

export interface FleetpalSyncState {
  resource: string;
  watermark: string | null;
  windowEnd: string | null;
  lastRunAt: string | null;
  lastError: string | null;
  rowsSeen: number;
}

interface StateRow {
  resource: string;
  watermark: string | null;
  window_end: string | null;
  last_run_at: string | null;
  last_error: string | null;
  rows_seen: number;
}

const toState = (row: StateRow): FleetpalSyncState => ({
  resource: row.resource,
  watermark: row.watermark,
  windowEnd: row.window_end,
  lastRunAt: row.last_run_at,
  lastError: row.last_error,
  rowsSeen: row.rows_seen,
});

/** Every resource's position, for the collector's own status read. */
export async function listSyncState(
  admin: SupabaseClient,
  orgId: string,
): Promise<FleetpalSyncState[]> {
  const { data, error } = await admin
    .from("fleetpal_sync_state")
    .select("resource, watermark, window_end, last_run_at, last_error, rows_seen")
    .eq("org_id", orgId)
    .order("resource");
  if (error || !data) return [];
  return (data as StateRow[]).map(toState);
}

/**
 * One resource's position. A missing row is not an error — it means "never run", which is what
 * makes the first sweep a full walk. Returning null and letting the caller read that as "no
 * filter" is the whole first-run design.
 */
export async function getSyncState(
  admin: SupabaseClient,
  orgId: string,
  resource: string,
): Promise<FleetpalSyncState | null> {
  const { data, error } = await admin
    .from("fleetpal_sync_state")
    .select("resource, watermark, window_end, last_run_at, last_error, rows_seen")
    .eq("org_id", orgId)
    .eq("resource", resource)
    .maybeSingle();
  if (error || !data) return null;
  return toState(data as StateRow);
}

/**
 * Move a resource forward after a successful sweep.
 *
 * ⚠ **Only on success.** A failed sweep records the error and leaves the position where it was, so
 * the next run re-reads the same window. Advancing past a window we failed to process is how a
 * collector loses data while reporting itself healthy — and it is silent, because the next sweep
 * looks perfectly normal.
 *
 * UPDATE-then-INSERT rather than `.upsert()` (`lint:upserts`): `resource` is part of the primary
 * key and `rows_seen` is NOT NULL, and Postgres checks NOT NULL before it arbitrates the conflict.
 */
export async function advance(
  admin: SupabaseClient,
  orgId: string,
  resource: string,
  position: SyncPosition,
  rowsSeen: number,
): Promise<{ ok: true } | { error: string }> {
  const moved =
    position.kind === "watermark"
      ? { watermark: position.at }
      : { window_end: position.to };
  const patch = { ...moved, rows_seen: rowsSeen, last_run_at: new Date().toISOString(), last_error: null };

  const { data, error } = await admin
    .from("fleetpal_sync_state")
    .update(patch)
    .eq("org_id", orgId)
    .eq("resource", resource)
    .select("resource");
  if (error) return { error: error.message };
  if (data && data.length > 0) return { ok: true };

  const { error: insertError } = await admin
    .from("fleetpal_sync_state")
    .insert({ org_id: orgId, resource, ...patch });
  if (insertError) return { error: insertError.message };
  return { ok: true };
}

/**
 * A sweep walked the resource WHOLE and had nothing to move the position past — the vendor changed nothing since
 * the last one. The position is deliberately untouched (moving it to "now" would skip whatever the vendor stamped
 * between our last page and this read); only `last_run_at` says the sweep ran, and `last_error` is cleared,
 * because the walk that just succeeded answers whatever failed before it.
 *
 * ⚠ Until 2026-12-12 a sweep that found nothing wrote NOTHING, so `last_run_at` meant "when the vendor last
 * changed something", not "when we last looked". `readFleetpalPaperworkSyncedAt` reads it as the second: an evening
 * with no new purchase orders aged FleetPal's paperwork past its 3-hour bound while every two-hourly sweep came back
 * `ok`, and the D-ORC36 breaker held `repair_bills` `connector_stale` all night (production alarm
 * `silvicom-production-ops-breaker-open`, 2026-12-11 → 12-12: 331, then 700+ minutes open on a healthy feed).
 */
export async function recordCaughtUp(
  admin: SupabaseClient,
  orgId: string,
  resource: string,
): Promise<{ ok: true } | { error: string }> {
  const patch = { last_run_at: new Date().toISOString(), last_error: null };
  const { data, error } = await admin
    .from("fleetpal_sync_state")
    .update(patch)
    .eq("org_id", orgId)
    .eq("resource", resource)
    .select("resource");
  if (error) return { error: error.message };
  if (data && data.length > 0) return { ok: true };
  // Never run, and the vendor has nothing: a row with no position, so the next sweep is still a full walk.
  const { error: insertError } = await admin
    .from("fleetpal_sync_state")
    .insert({ org_id: orgId, resource, ...patch, rows_seen: 0 });
  if (insertError) return { error: insertError.message };
  return { ok: true };
}

/**
 * A sweep failed. The position is deliberately untouched — see `advance`. This exists so a failure
 * is visible on the collector's status read rather than only in a log nobody greps.
 */
export async function recordFailure(
  admin: SupabaseClient,
  orgId: string,
  resource: string,
  message: string,
): Promise<void> {
  const patch = { last_run_at: new Date().toISOString(), last_error: message };
  const { data } = await admin
    .from("fleetpal_sync_state")
    .update(patch)
    .eq("org_id", orgId)
    .eq("resource", resource)
    .select("resource");
  if (data && data.length > 0) return;
  await admin.from("fleetpal_sync_state").insert({ org_id: orgId, resource, ...patch });
}

/**
 * The sweeps the bills matcher reads (`matchSources.ts`): units, work orders, purchase orders and their invoices —
 * each swept hourly (measured on production 2026-12-09). Stores and vendors are swept daily and are not here; see
 * `FLEETPAL_PAPERWORK_FRESH_MS` (packages/shared, repairBills.ts) for why.
 */
export const FLEETPAL_PAPERWORK_RESOURCES = ["units", "work-orders", "purchase-orders", "purchase-order-invoices"] as const;

/**
 * When FleetPal's paperwork was last swept WHOLE for this org (lane B audit B#9): the oldest of those sweeps, so one
 * stalled resource makes the whole answer old. "Swept" means walked, changes or not: `advance` stamps a sweep that
 * moved the position and `recordCaughtUp` one that found nothing new. Null when any of them never ran or its last run failed —
 * `recordFailure` stamps `last_run_at` on a failure too, so a failing row says nothing about when data last arrived,
 * and "unknown" must read as stale, never as fresh. A failed read throws.
 */
export async function readFleetpalPaperworkSyncedAt(admin: SupabaseClient, orgId: string): Promise<string | null> {
  const { data, error } = await admin
    .from("fleetpal_sync_state")
    .select("resource, last_run_at, last_error")
    .eq("org_id", orgId)
    .in("resource", [...FLEETPAL_PAPERWORK_RESOURCES]);
  if (error) throw new Error(`fleetpal_sync_state: ${error.message}`);
  const rows = (data ?? []) as Array<{ resource: string; last_run_at: string | null; last_error: string | null }>;
  let oldest: string | null = null;
  for (const resource of FLEETPAL_PAPERWORK_RESOURCES) {
    const r = rows.find((x) => x.resource === resource);
    if (!r?.last_run_at || r.last_error) return null;
    if (oldest === null || Date.parse(r.last_run_at) < Date.parse(oldest)) oldest = r.last_run_at;
  }
  return oldest;
}
