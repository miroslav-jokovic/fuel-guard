import type { SupabaseClient } from "@supabase/supabase-js";
import {
  BREAKDOWN_ERRORS,
  type BreakdownActRequest,
  type BreakdownDetail,
  type BreakdownEvent,
  type BreakdownListQuery,
  type BreakdownSummary,
  type DetectorBreakdownOrigin,
} from "@silvicom/shared";

/**
 * The breakdown case's reads and its two doors (REPAIR-SEARCH-PLAN RS5b, D-IRS2). Every move goes through 0681's
 * `open_breakdown` / `act_on_breakdown`, which check the unit, follow-up and shop belong to the org, hold one open
 * case per unit, version every act and write its event — so this file adds no rule of its own beyond org-scoping
 * the reads (the service role bypasses RLS) and turning the functions' SQLSTATEs into answers.
 *
 * The office's route and the driver's (S8a, DRIVER-APP-ENTERPRISE-PLAN Q-DA3) both call `openBreakdown`; the
 * driver's stamps `opened_from = 'driver_app'` itself. The road worker's detectors call `openBreakdownAsPolicy`
 * (0740 + 0746, REPAIR-WORKER-PLAN D-RW15, D-RW38, D-RW39) — written here by lane R under D-RW39, beside the
 * person's door, because `breakdowns` is this module's table.
 */

const COLUMNS =
  "id, unit_kind, vehicle_id, trailer_id, status, opened_from, problem_chips, problem_note, can_move, loaded, hazmat, " +
  "reefer_running, origin_lat, origin_lng, origin_source, origin_at, chosen_shop_id, fleetpal_work_order_id, " +
  "close_reason, closed_at, version, created_at, updated_at, opened_by_policy";

/** Oldest first is how a case reads; the list puts the newest change on top. */
const LIST_LIMIT = 200;
/** The case's columns as `toSummary` reads them, for this module's other readers (RW-R5 slice 2's check-back list). */
export const BREAKDOWN_SUMMARY_COLUMNS = COLUMNS;

export type BreakdownFailure = { status: number; code: string; message: string };
export const isBreakdownFailure = (v: unknown): v is BreakdownFailure =>
  typeof v === "object" && v !== null && "status" in v && "code" in v && !("id" in v);

type Row = Record<string, unknown>;
const iso = (v: unknown): string => new Date(Date.parse(String(v))).toISOString();
const isoOrNull = (v: unknown): string | null => (v == null ? null : iso(v));

export function toSummary(r: Row): BreakdownSummary {
  return {
    id: String(r.id),
    unitKind: r.unit_kind as BreakdownSummary["unitKind"],
    vehicleId: (r.vehicle_id as string | null) ?? null,
    trailerId: (r.trailer_id as string | null) ?? null,
    status: r.status as BreakdownSummary["status"],
    openedFrom: r.opened_from as BreakdownSummary["openedFrom"],
    openedByPolicy: (r.opened_by_policy as string | null) ?? null,
    problemChips: (r.problem_chips as string[] | null) ?? [],
    problemNote: (r.problem_note as string | null) ?? null,
    canMove: (r.can_move as boolean | null) ?? null,
    loaded: (r.loaded as boolean | null) ?? null,
    hazmat: (r.hazmat as boolean | null) ?? null,
    reeferRunning: (r.reefer_running as boolean | null) ?? null,
    // 0681's `breakdowns_origin_whole` makes the four null together or set together.
    origin:
      r.origin_lat == null
        ? null
        : {
            lat: Number(r.origin_lat),
            lng: Number(r.origin_lng),
            source: r.origin_source as NonNullable<BreakdownSummary["origin"]>["source"],
            at: iso(r.origin_at),
          },
    chosenShopId: (r.chosen_shop_id as string | null) ?? null,
    fleetpalWorkOrderId: (r.fleetpal_work_order_id as string | null) ?? null,
    closeReason: (r.close_reason as BreakdownSummary["closeReason"]) ?? null,
    closedAt: isoOrNull(r.closed_at),
    version: Number(r.version),
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
}

/** A function's refusal, by its SQLSTATE; anything else is a fault and throws. */
function refusal(error: { code?: string; message?: string }): BreakdownFailure {
  const known = error.code ? BREAKDOWN_ERRORS[error.code] : undefined;
  if (known) return known;
  throw new Error(`breakdown function failed: ${error.message ?? "no answer"}`);
}

export async function listBreakdowns(admin: SupabaseClient, orgId: string, q: BreakdownListQuery): Promise<BreakdownSummary[]> {
  let query = admin.from("breakdowns").select(COLUMNS).eq("org_id", orgId);
  if (q.state === "open") query = query.neq("status", "closed");
  if (q.state === "closed") query = query.eq("status", "closed");
  const { data, error } = await query.order("updated_at", { ascending: false }).limit(LIST_LIMIT);
  if (error) throw new Error(`breakdowns could not be read: ${error.message}`);
  return ((data ?? []) as unknown as Row[]).map(toSummary);
}

export async function readBreakdown(admin: SupabaseClient, orgId: string, id: string): Promise<BreakdownDetail | null> {
  const { data, error } = await admin.from("breakdowns").select(COLUMNS).eq("org_id", orgId).eq("id", id).maybeSingle();
  if (error) throw new Error(`breakdown could not be read: ${error.message}`);
  if (!data) return null;
  const ev = await admin
    .from("breakdown_events")
    .select("id, kind, from_status, to_status, payload, actor_id, policy, created_at")
    .eq("org_id", orgId)
    .eq("breakdown_id", id)
    .order("created_at", { ascending: true });
  if (ev.error) throw new Error(`breakdown events could not be read: ${ev.error.message}`);
  const events: BreakdownEvent[] = ((ev.data ?? []) as Row[]).map((e) => ({
    id: String(e.id),
    kind: e.kind as BreakdownEvent["kind"],
    fromStatus: (e.from_status as BreakdownEvent["fromStatus"]) ?? null,
    toStatus: e.to_status as BreakdownEvent["toStatus"],
    payload: (e.payload as Record<string, unknown>) ?? {},
    actorId: (e.actor_id as string | null) ?? null,
    policy: (e.policy as string | null) ?? null,
    at: iso(e.created_at),
  }));
  return { ...toSummary(data as unknown as Row), events };
}

/** Opens a case for the unit, or lands on the one it already has (`created: false`). */
export async function openBreakdown(
  admin: SupabaseClient,
  orgId: string,
  actorId: string,
  input: {
    unit_kind: "truck" | "trailer";
    vehicle_id?: string;
    trailer_id?: string;
    opened_from: BreakdownSummary["openedFrom"];
    follow_up_id?: string;
  },
): Promise<{ id: string; created: boolean } | BreakdownFailure> {
  const { data, error } = await admin.rpc("open_breakdown", { p_org: orgId, p_actor: actorId, p_input: input });
  if (error) return refusal(error);
  const r = data as { id: string; created: boolean };
  return { id: r.id, created: r.created };
}

/** What the detectors' door takes: 0740's `open_breakdown_as_policy` p_input, exactly. */
export interface BreakdownPolicyInput {
  unit_kind: "truck" | "trailer";
  vehicle_id?: string;
  trailer_id?: string;
  opened_from: DetectorBreakdownOrigin;
  signal: { source_kind: string; source_id: string; at?: string; facts?: unknown };
}

/**
 * The detectors' door (0740 + 0746): opens the unit's case as `policy:<playbook>`, or records the signal as ONE
 * event on the unit's open case (`created: false, recorded: true`). A source already on ANY of the unit's cases —
 * open, or closed by a person — returns that case and writes nothing (`recorded: false`, D-RW38), so a person's
 * close stands against a fault Samsara keeps re-sending. The org, unit and policy are checked by the function.
 */
export async function openBreakdownAsPolicy(
  admin: SupabaseClient,
  orgId: string,
  policy: string,
  input: BreakdownPolicyInput,
): Promise<{ id: string; created: boolean; recorded: boolean } | BreakdownFailure> {
  const { data, error } = await admin.rpc("open_breakdown_as_policy", { p_org: orgId, p_policy: policy, p_input: input });
  if (error) return refusal(error);
  const r = data as { id: string; created: boolean; recorded: boolean };
  return { id: r.id, created: r.created, recorded: r.recorded };
}

export async function actOnBreakdown(
  admin: SupabaseClient,
  orgId: string,
  actorId: string,
  id: string,
  act: BreakdownActRequest,
): Promise<{ id: string; status: BreakdownSummary["status"]; version: number } | BreakdownFailure> {
  const { data, error } = await admin.rpc("act_on_breakdown", {
    p_org: orgId,
    p_actor: actorId,
    p_id: id,
    p_version: act.version,
    p_action: act.action,
    p_payload: act.payload,
  });
  if (error) return refusal(error);
  return data as { id: string; status: BreakdownSummary["status"]; version: number };
}
