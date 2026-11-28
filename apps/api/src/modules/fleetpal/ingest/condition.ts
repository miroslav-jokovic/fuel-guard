import {
  fleetpalDefectSchema,
  fleetpalExpirationSchema,
  fleetpalIssueSchema,
  type FleetpalDefect,
  type FleetpalExpiration,
  type FleetpalIssue,
} from "@silvicom/shared";
import { FleetpalError } from "../errors.js";
import { advance, getSyncState, recordFailure } from "../syncState.js";
import type { IngestContext, IngestResult, ResourceIngest } from "./types.js";

/**
 * What is wrong with a unit: defects, issues and expirations (FLEETPAL-INTEGRATION-PLAN.md F7).
 *
 * ── ⚠ THESE THREE SIBLINGS SYNC THREE DIFFERENT WAYS, AND THE VENDOR IS WHY ───────────────────
 * `Issue` carries `updated` and watermarks like everything in F6. `Defect` and `Expiration` carry
 * **no `updated` field at all** — the vendor's own document, re-verified against the live account
 * on 2026-09-21 — and their endpoints offer `detected_after` and `expires_before` instead, which
 * are about when a thing came into existence or falls due and NOT about when it last changed.
 *
 * So there is no high-water mark to store for two of the three, and §2.7's bounded re-read applies.
 * This paragraph exists because three siblings syncing differently is precisely the shape a later
 * maintainer tidies into one — and the tidy version silently stops noticing that a defect was
 * repaired.
 */

/** An issue is ordinary: `updated` exists, so `runIngest` handles it unchanged. */
export const issuesIngest: ResourceIngest<FleetpalIssue> = {
  resource: "issues",
  path: "/v1/issues/",
  rpc: "stage_fleetpal_issues",
  schema: fleetpalIssueSchema,
  updatedOf: (row) => row.updated,
  map: (row) => ({
    fleetpal_id: row.id,
    unit_fleetpal_id: row.unit,
    name: row.name,
    description: row.description,
    priority: row.priority,
    status: row.status,
    component: row.component,
    complaint: row.complaint,
    reason_for_repair: row.reason_for_repair,
    reason_closed: row.reason_closed,
    reported: row.reported,
    vendor_created_at: row.created,
    vendor_updated_at: row.updated,
  }),
};

const mapDefect = (row: FleetpalDefect) => ({
  fleetpal_id: row.id,
  unit_fleetpal_id: row.unit,
  name: row.name,
  description: row.description,
  severity: row.severity,
  component: row.component,
  complaint: row.complaint,
  detected_on: row.detected_on,
  is_resolved: row.is_resolved,
  resolved_on: row.resolved_on,
  driver_comment: row.driver_comment,
  repair_note: row.repair_note,
  // Opaque ids no endpoint resolves (§2.10.1). Kept as evidence of how long a defect went
  // unrepaired — a defect carried across several inspections lists several of them.
  dvir_fleetpal_ids: row.dvirs,
});

/**
 * Defects: the open list in full, PLUS everything detected since the last run.
 *
 * ⚠ **Both halves are needed and neither is enough.** `is_resolved=false` alone never returns a
 * defect that was repaired between two sweeps, so our copy would show it open for ever. And
 * `detected_after` alone misses a defect detected before the window and resolved inside it — the
 * filter is about DETECTION, not about change. Together they cover: anything currently open, and
 * anything that appeared recently whatever state it is in now.
 *
 * The gap the two halves leave: a defect detected LONG before the last run and resolved since is
 * caught by neither, because it is no longer open and was not detected recently. That gap was real,
 * not theoretical — measured 2026-11-28, production held **92 defects open against FleetPal's 69**;
 * every one of the 23 extra came back from `GET /v1/defects/{id}/` as resolved (most on 2026-10-24,
 * detected as far back as 2022), and the Shop page's Defects tab listed them as still broken. So
 * there is a THIRD half: every defect we still hold open that the open walk did not return is
 * re-read by its own id (`rereadHeldOpen`). Only those — a handful per run once the backlog clears —
 * so the cost is proportional to how many defects were closed, never to the fleet.
 *
 * The position written is still a **window**, not a watermark, and the window deliberately starts a
 * little before the last run — `OVERLAP_MS` below.
 */
const OVERLAP_MS = 24 * 60 * 60 * 1000;

/**
 * ⚠ **FleetPal answers a lowercase boolean filter with an HTML 500.** Measured 2026-10-04 against
 * the live account: `is_resolved=false` and `=true` on `/v1/defects/`, and `is_completed=false` and
 * `=true` on `/v1/expirations/`, all 500, while `False`/`True` and `0`/`1` answer 200, and
 * `False` (46) + `True` (578) = the unfiltered 624. The spec types both as arrays of boolean and
 * says nothing about spelling, so the lowercase form a JSON reader would pick is exactly the one
 * that fails. The first production sweep failed both resources on it (FLEETPAL §8, 2026-10-04).
 * The capitalised form is used because it is the value the vendor's own server parses.
 */
const FLEETPAL_FALSE = "False";

/**
 * The most defects one run re-reads by id. The first run after this shipped had 23 to clear; a normal
 * day closes a few. The bound exists so a vendor outage that empties the open list (FleetPal
 * answering `[]` instead of failing) cannot turn one sweep into hundreds of single-object requests
 * holding a scheduler tick — the remainder is simply re-read on the next run.
 */
const REREAD_LIMIT = 100;

/**
 * Every defect this org still holds OPEN that the vendor's open walk did not return, read again by
 * its own id — the third half described above `ingestDefects`.
 *
 * ⚠ **A 404 leaves the row exactly as it is.** "FleetPal no longer serves this defect" is not
 * "it was repaired"; writing `is_resolved = true` for it would invent a repair nobody recorded (the
 * same refusal as D-FP16's byte-exact invoice numbers). None of the 23 measured on 2026-11-28 was a
 * 404; if one ever is, it stays listed, which is visible, rather than silently disappearing.
 * Any other failure throws, so the run records it on the sync state like every other read.
 */
async function rereadHeldOpen(ctx: IngestContext, openIds: Set<string>): Promise<FleetpalDefect[]> {
  const { admin, client, orgId } = ctx;
  const { data, error } = await admin
    .from("fleetpal_defects")
    .select("fleetpal_id")
    .eq("org_id", orgId)
    .eq("is_resolved", false)
    .order("detected_on", { ascending: true })
    .limit(1000);
  if (error) throw new Error(`reading held-open defects: ${error.message}`);
  const missing = ((data ?? []) as { fleetpal_id: string }[])
    .map((r) => r.fleetpal_id)
    .filter((id) => !openIds.has(id))
    .slice(0, REREAD_LIMIT);

  const rows: FleetpalDefect[] = [];
  for (const id of missing) {
    try {
      rows.push(await client.get(`/v1/defects/${encodeURIComponent(id)}/`, fleetpalDefectSchema));
    } catch (e) {
      if (e instanceof FleetpalError && e.kind === "not_found") continue;
      throw e;
    }
  }
  return rows;
}

export async function ingestDefects(ctx: IngestContext): Promise<IngestResult> {
  const { admin, client, orgId } = ctx;
  const resource = "defects";
  const state = await getSyncState(admin, orgId, resource);
  const lastWindowEnd = state?.windowEnd ?? null;

  try {
    const open = await client.walk("/v1/defects/", fleetpalDefectSchema, { is_resolved: FLEETPAL_FALSE });
    // A day of overlap, because the two clocks are not the same clock and a defect detected in the
    // seconds around a sweep boundary must not fall between two windows. Re-reading a day of
    // defects costs one page on a fleet this size and the stage call is idempotent.
    const since = lastWindowEnd
      ? new Date(new Date(lastWindowEnd).getTime() - OVERLAP_MS).toISOString()
      : null;
    const recent = since
      ? await client.walk("/v1/defects/", fleetpalDefectSchema, { detected_after: since })
      : [];

    // The two halves overlap by construction — an open defect detected yesterday is in both — so
    // they are merged by id before staging. Staging twice would be harmless (the function is
    // idempotent) and would report a row count nobody could reconcile with the vendor's list.
    const byId = new Map<string, FleetpalDefect>();
    for (const row of [...open, ...recent]) byId.set(row.id, row);
    for (const row of await rereadHeldOpen(ctx, new Set(open.map((d) => d.id)))) byId.set(row.id, row);
    const rows = [...byId.values()];

    if (rows.length > 0) {
      const { error } = await admin.rpc("stage_fleetpal_defects", {
        p_org: orgId,
        p_rows: rows.map(mapDefect),
      });
      if (error) {
        await recordFailure(admin, orgId, resource, error.message);
        return { resource, fetched: rows.length, staged: 0, advancedTo: null, error: error.message };
      }
    }

    const now = new Date().toISOString();
    const moved = await advance(admin, orgId, resource, { kind: "window", to: now }, rows.length);
    if ("error" in moved) {
      return { resource, fetched: rows.length, staged: rows.length, advancedTo: null, error: moved.error };
    }
    return { resource, fetched: rows.length, staged: rows.length, advancedTo: now, error: null };
  } catch (e) {
    const message = e instanceof FleetpalError ? `${e.kind}: ${e.message}` : String(e);
    await recordFailure(admin, orgId, resource, message);
    return { resource, fetched: 0, staged: 0, advancedTo: null, error: message };
  }
}

/**
 * Expirations: the outstanding ones, in full, every time.
 *
 * ⚠ **Zero rows on the live account** (F4, 2026-09-21) — this carrier tracks no registration,
 * permit or insurance date in FleetPal. So this path is proved against the vendor's documented
 * shape and against nothing real, and F11 must not present an empty list as "nothing expires".
 * There is no `updated` field and no watermark; `is_completed=false` in full is the whole strategy
 * and it is cheap precisely because the collection is small.
 */
export async function ingestExpirations(ctx: IngestContext): Promise<IngestResult> {
  const { admin, client, orgId } = ctx;
  const resource = "expirations";

  try {
    const rows = await client.walk("/v1/expirations/", fleetpalExpirationSchema, {
      is_completed: FLEETPAL_FALSE,
    });
    if (rows.length > 0) {
      const payload = rows.map((row: FleetpalExpiration) => ({
        fleetpal_id: row.id,
        unit_fleetpal_id: row.unit,
        name: row.name,
        description: row.description,
        expiration_date: row.expiration_date,
        threshold_value: row.threshold_value,
        threshold_type: row.threshold_type,
        alters_unit_status: row.alters_unit_status,
        // ⚠ A unit-status id nothing exposes (§2.10.5). Stored opaque; no surface may label it.
        target_status: row.target_status,
        is_completed: row.is_completed,
        status: row.status,
      }));
      const { error } = await admin.rpc("stage_fleetpal_expirations", { p_org: orgId, p_rows: payload });
      if (error) {
        await recordFailure(admin, orgId, resource, error.message);
        return { resource, fetched: rows.length, staged: 0, advancedTo: null, error: error.message };
      }
    }

    const now = new Date().toISOString();
    const moved = await advance(admin, orgId, resource, { kind: "window", to: now }, rows.length);
    if ("error" in moved) {
      return { resource, fetched: rows.length, staged: rows.length, advancedTo: null, error: moved.error };
    }
    return { resource, fetched: rows.length, staged: rows.length, advancedTo: now, error: null };
  } catch (e) {
    const message = e instanceof FleetpalError ? `${e.kind}: ${e.message}` : String(e);
    await recordFailure(admin, orgId, resource, message);
    return { resource, fetched: 0, staged: 0, advancedTo: null, error: message };
  }
}

export { OVERLAP_MS, REREAD_LIMIT };
