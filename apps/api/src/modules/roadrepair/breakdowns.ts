import type { SupabaseClient } from "@supabase/supabase-js";
import {
  BREAKDOWN_POSITION_STALE_SECONDS,
  type BreakdownDetail,
  type BreakdownEvent,
  type BreakdownOrigin,
  type BreakdownStatus,
  type BreakdownSummary,
  type OpenBreakdownInput,
} from "@silvicom/shared";

/**
 * The breakdown case's reads and its two doors (REPAIR-SEARCH-PLAN.md RS5b over 0675).
 *
 * Every read carries `.eq("org_id", …)`: the API reads with the service role, which bypasses RLS, so the
 * filter is the tenant boundary (`expectOrgScoped` proves it). Every write is one of 0675's functions,
 * which take the tenant and the person as parameters — never from the body.
 *
 * Unit numbers come from the roster's exported reader (handed in as `unitNumbers`), because `vehicles` and
 * `trailers` are the roster's tables (D-ARC3).
 */

export type UnitNumbers = (kind: "truck" | "trailer", ids: string[]) => Promise<Map<string, string>>;

interface BreakdownRow {
  id: string;
  unit_kind: "truck" | "trailer";
  vehicle_id: string | null;
  trailer_id: string | null;
  opened_from: BreakdownDetail["openedFrom"];
  follow_up_id: string | null;
  problem_chips: string[] | null;
  problem_note: string | null;
  can_move: boolean | null;
  loaded: boolean | null;
  hazmat: boolean | null;
  reefer_running: boolean | null;
  origin_lat: number | null;
  origin_lng: number | null;
  origin_source: BreakdownOrigin["source"] | null;
  origin_at: string | null;
  status: BreakdownStatus;
  chosen_shop_id: string | null;
  fleetpal_work_order_id: string | null;
  close_reason: BreakdownDetail["closeReason"];
  closed_at: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

const SUMMARY_COLUMNS = "id, unit_kind, vehicle_id, trailer_id, status, problem_chips, version, created_at, updated_at";
const DETAIL_COLUMNS =
  "id, unit_kind, vehicle_id, trailer_id, opened_from, follow_up_id, problem_chips, problem_note, can_move, loaded, hazmat, " +
  "reefer_running, origin_lat, origin_lng, origin_source, origin_at, status, chosen_shop_id, fleetpal_work_order_id, " +
  "close_reason, closed_at, version, created_at, updated_at";

/** The list's page size — contract rule 9: every list is paged. */
export const BREAKDOWN_PAGE_SIZE = 25;

export type BreakdownListFilter = "open" | "closed" | "all";

const unitIdOf = (r: Pick<BreakdownRow, "vehicle_id" | "trailer_id">) => (r.vehicle_id ?? r.trailer_id)!;

async function labels(rows: Pick<BreakdownRow, "unit_kind" | "vehicle_id" | "trailer_id">[], unitNumbers: UnitNumbers) {
  const trucks = rows.filter((r) => r.unit_kind === "truck").map(unitIdOf);
  const trailers = rows.filter((r) => r.unit_kind === "trailer").map(unitIdOf);
  const [t, l] = await Promise.all([unitNumbers("truck", trucks), unitNumbers("trailer", trailers)]);
  return (r: Pick<BreakdownRow, "unit_kind" | "vehicle_id" | "trailer_id">) => (r.unit_kind === "truck" ? t : l).get(unitIdOf(r)) ?? null;
}

const toSummary = (r: BreakdownRow, unitNumber: string | null): BreakdownSummary => ({
  id: r.id,
  unitKind: r.unit_kind,
  unitId: unitIdOf(r),
  unitNumber,
  status: r.status,
  problemChips: r.problem_chips ?? [],
  openedAt: r.created_at,
  updatedAt: r.updated_at,
  version: r.version,
});

export async function listBreakdowns(
  admin: SupabaseClient,
  orgId: string,
  filter: BreakdownListFilter,
  page: number,
  unitNumbers: UnitNumbers,
): Promise<{ rows: BreakdownSummary[]; total: number }> {
  let q = admin.from("breakdowns").select(SUMMARY_COLUMNS, { count: "exact" }).eq("org_id", orgId);
  if (filter === "open") q = q.neq("status", "closed");
  if (filter === "closed") q = q.eq("status", "closed");
  const from = Math.max(0, page - 1) * BREAKDOWN_PAGE_SIZE;
  const { data, error, count } = await q.order("updated_at", { ascending: false }).range(from, from + BREAKDOWN_PAGE_SIZE - 1);
  if (error) throw new Error(`breakdowns: ${error.message}`);
  const rows = (data ?? []) as unknown as BreakdownRow[];
  const label = await labels(rows, unitNumbers);
  return { rows: rows.map((r) => toSummary(r, label(r))), total: count ?? rows.length };
}

/** A case and its events, or null when it is not this org's. */
export async function readBreakdown(admin: SupabaseClient, orgId: string, id: string, unitNumbers: UnitNumbers): Promise<BreakdownDetail | null> {
  const { data, error } = await admin.from("breakdowns").select(DETAIL_COLUMNS).eq("org_id", orgId).eq("id", id).maybeSingle();
  if (error) throw new Error(`breakdowns: ${error.message}`);
  if (!data) return null;
  const r = data as unknown as BreakdownRow;
  const { data: ev, error: evError } = await admin
    .from("breakdown_events")
    .select("kind, from_status, to_status, payload, actor_id, created_at")
    .eq("org_id", orgId)
    .eq("breakdown_id", id)
    .order("created_at", { ascending: true })
    .limit(500);
  if (evError) throw new Error(`breakdown_events: ${evError.message}`);
  const events: BreakdownEvent[] = ((ev ?? []) as { kind: BreakdownEvent["kind"]; from_status: BreakdownStatus | null; to_status: BreakdownStatus; payload: Record<string, unknown> | null; actor_id: string | null; created_at: string }[]).map(
    (e) => ({ kind: e.kind, fromStatus: e.from_status, toStatus: e.to_status, payload: e.payload ?? {}, actorId: e.actor_id, at: e.created_at }),
  );
  const label = await labels([r], unitNumbers);
  // "Stale" is judged at the moment the case was located: how old Samsara's sample was when we read it.
  const locatedAt = [...events].reverse().find((e) => e.kind === "located")?.at ?? null;
  const origin: BreakdownOrigin | null =
    r.origin_lat != null && r.origin_lng != null && r.origin_source && r.origin_at
      ? {
          lat: r.origin_lat,
          lng: r.origin_lng,
          source: r.origin_source,
          at: r.origin_at,
          stale: r.origin_source !== "manual" && locatedAt !== null &&
            (Date.parse(locatedAt) - Date.parse(r.origin_at)) / 1000 > BREAKDOWN_POSITION_STALE_SECONDS,
        }
      : null;
  return {
    ...toSummary(r, label(r)),
    openedFrom: r.opened_from,
    followUpId: r.follow_up_id,
    problemNote: r.problem_note,
    canMove: r.can_move,
    loaded: r.loaded,
    hazmat: r.hazmat,
    reeferRunning: r.reefer_running,
    origin,
    chosenShopId: r.chosen_shop_id,
    fleetpalWorkOrderId: r.fleetpal_work_order_id,
    closeReason: r.close_reason,
    closedAt: r.closed_at,
    events,
  };
}

/** 0675's SQLSTATEs → HTTP answers (the follow-up desk's mapping, `followups/acts.ts`). */
export const BREAKDOWN_ERRORS: Record<string, { status: number; code: string; message: string }> = {
  BD001: { status: 404, code: "not_found", message: "That truck, trailer, shop or breakdown is not in your organisation." },
  BD002: { status: 409, code: "conflict", message: "Someone else changed this breakdown. It has been refreshed — check it and try again." },
  BD003: { status: 422, code: "invalid_action", message: "That is not possible on this breakdown now." },
  BD004: { status: 422, code: "invalid_value", message: "Something this needs is missing." },
};

export type WriteResult<T> = { ok: true; data: T } | { ok: false; status: number; code: string; message: string };

function mapError<T>(error: { code?: string; message: string }): WriteResult<T> {
  const known = error.code ? BREAKDOWN_ERRORS[error.code] : undefined;
  if (known) return { ok: false, ...known };
  throw new Error(error.message);
}

export async function openBreakdown(
  admin: SupabaseClient,
  orgId: string,
  actorId: string,
  input: OpenBreakdownInput,
): Promise<WriteResult<{ id: string; created: boolean }>> {
  const { data, error } = await admin.rpc("open_breakdown", {
    p_org: orgId,
    p_actor: actorId,
    p_input: {
      unit_kind: input.unitKind,
      vehicle_id: input.vehicleId ?? null,
      trailer_id: input.trailerId ?? null,
      opened_from: input.openedFrom,
      follow_up_id: input.followUpId ?? null,
    },
  });
  if (error) return mapError(error);
  return { ok: true, data: data as { id: string; created: boolean } };
}

export async function actOnBreakdown(
  admin: SupabaseClient,
  orgId: string,
  actorId: string,
  id: string,
  version: number,
  action: string,
  payload: Record<string, unknown>,
): Promise<WriteResult<{ id: string; status: BreakdownStatus; version: number }>> {
  const { data, error } = await admin.rpc("act_on_breakdown", {
    p_org: orgId,
    p_actor: actorId,
    p_id: id,
    p_version: version,
    p_action: action,
    p_payload: payload,
  });
  if (error) return mapError(error);
  return { ok: true, data: data as { id: string; status: BreakdownStatus; version: number } };
}
