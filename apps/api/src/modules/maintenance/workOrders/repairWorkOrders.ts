import type { SupabaseClient } from "@supabase/supabase-js";
import {
  OPEN_REPAIR_WORK_ORDER_STATUSES,
  REPAIR_WORK_ORDER_STATUSES,
  repairWorkOrderDraftSchema,
  type RepairFleetpalIds,
  type RepairJobLine,
  type RepairWorkOrderBill,
  type RepairWorkOrderDraftInput,
  type RepairWorkOrderDto,
  type RepairWorkOrderEdit,
  type RepairWorkOrderStatus,
} from "@silvicom/shared";
import { labelOf, memberLabels } from "../../../lib/memberLabels.js";
import { readRepairVendorLocations, type RepairVendorLocation } from "../../fleetpal/index.js";
import { getEquipmentIdentities } from "../../roster/index.js";

/**
 * The 360 repair work order's service (REPAIR-WORKER-PLAN D-RW24, RW-W2): the list the Open work orders page
 * puts on top, a person's edit, approve and reject, and the two doors other lanes write through —
 * `draftRepairWorkOrder` (lanes B and R: a worker run drafts from a bill or a breakdown case) and
 * `recordFleetpalIds` (lane F: `fleetpal.open_work_order` records what it created).
 *
 * ── ONE WRITER EACH WAY: 0737's FUNCTIONS ────────────────────────────────────────────────────────────
 * Nothing here updates `repair_work_orders`: every move is `act_on_repair_work_order`, versioned and evented,
 * and a new order is `draft_repair_work_order`. Their SQLSTATEs (RW001-RW007) become the refusals below, so a
 * stale screen hears `conflict` and a bill already on an open order hears `duplicate`, in words.
 *
 * ── THE VENDOR STORE IS CHECKED HERE, NOT IN SQL ────────────────────────────────────────────────────
 * `fleetpal_vendor_locations` is the `fleetpal` collector's raw table; a `maintenance` function reading it is
 * the cross-module read D-ARC3 forbids (`lint:boundaries`), so 0737 checks only that place and store agree,
 * and this file checks the store is one of THIS org's repair stores through fleetpal's own reader. Repair
 * stores only (`REPAIR_SERVICES`), because a work order is only ever opened at one: every `WORK_ORDER`
 * purchase order in production's last 180 days — 3,292 at 1,446 stores — is at a repair store, and the 55
 * parts-only stores carry STANDARD and CREDIT purchase orders alone (measured 2026-12-07). An archived store
 * is refused: it is where old repairs were done, not where a new one can be sent.
 *
 * ── EVERY QUERY IS THE ORG's ────────────────────────────────────────────────────────────────────────
 * The service role bypasses RLS, so each read filters `org_id` itself, and each function call passes it as
 * `p_org` — the functions refuse an id from another org as `not_found` (0737, its matrix).
 */

export type RepairWorkOrderRefusalCode = "not_found" | "conflict" | "not_allowed" | "invalid" | "fleetpal_conflict" | "duplicate";
export interface RepairWorkOrderRefusal {
  refused: true;
  code: RepairWorkOrderRefusalCode;
  message: string;
}
export const isRepairWorkOrderRefusal = (v: unknown): v is RepairWorkOrderRefusal =>
  !!v && typeof v === "object" && (v as { refused?: unknown }).refused === true;

const refuse = (code: RepairWorkOrderRefusalCode, message: string): RepairWorkOrderRefusal => ({ refused: true, code, message });

/** 0737's SQLSTATEs, in the API's words. Anything else is a fault, thrown for the route's 500. */
const SQLSTATE_CODES: Record<string, RepairWorkOrderRefusalCode> = {
  RW001: "not_found",
  RW002: "conflict",
  RW003: "not_allowed",
  RW004: "invalid",
  RW006: "fleetpal_conflict",
  RW007: "duplicate",
};

function refusalOf(error: { code?: string; message?: string }): RepairWorkOrderRefusal {
  const code = error.code ? SQLSTATE_CODES[error.code] : undefined;
  if (!code) throw new Error(`repair work order: ${error.message ?? "the database refused the call"}`);
  // "missing_value: a work order needs at least one job line" → the sentence after the tag.
  const sentence = (error.message ?? "").replace(/^[a-z_]+:\s*/, "");
  return refuse(code, sentence ? sentence[0]!.toUpperCase() + sentence.slice(1) : "The work order could not be changed");
}

/** Who acts: a person (`userId`) or a worker run (`runId`) — exactly one, as 0737 requires. */
export type RepairActor = { userId: string; runId?: undefined } | { runId: string; userId?: undefined };

const COLUMNS =
  "id, status, version, unit_kind, vehicle_id, trailer_id, work_place, fleetpal_vendor_location_id, job_lines, estimate, " +
  "approved_amount, bill_invoice_number, bill_invoice_date, bill_amount, bill_sha256, document_source_id, source, breakdown_id, drafted_by_kind, " +
  "drafted_by_user, approved_by, approved_at, fleetpal_work_order_id, priority, repair_priority_class, started, " +
  "created_at, updated_at";

interface Row {
  id: string;
  status: RepairWorkOrderStatus;
  version: number;
  unit_kind: "truck" | "trailer";
  vehicle_id: string | null;
  trailer_id: string | null;
  work_place: "vendor" | "own_shop" | null;
  fleetpal_vendor_location_id: string | null;
  job_lines: Array<{ component_fleetpal_id?: string | null; description?: string; amount?: number | string | null }>;
  estimate: number | string | null;
  approved_amount: number | string | null;
  bill_invoice_number: string | null;
  bill_invoice_date: string | null;
  bill_amount: number | string | null;
  bill_sha256: string | null;
  document_source_id: string | null;
  source: RepairWorkOrderDto["source"];
  breakdown_id: string | null;
  drafted_by_kind: "run" | "user";
  drafted_by_user: string | null;
  approved_by: string | null;
  approved_at: string | null;
  fleetpal_work_order_id: string | null;
  priority: RepairWorkOrderDto["priority"];
  repair_priority_class: RepairWorkOrderDto["repairPriorityClass"];
  started: string | null;
  created_at: string;
  updated_at: string;
}

const num = (v: number | string | null | undefined): number | null => (v == null || v === "" ? null : Number(v));

/**
 * The open statuses that wait on 360 — a person's decision or the FleetPal write — read apart from `in_fleetpal`
 * (audit W#5, MAIN's rulings 2026-12-09). Orders that FleetPal holds stay `in_fleetpal` until they are completed, and
 * they pile up: at ~18 a day (production's FleetPal work orders, 2026-12-07) one shared oldest-first page of 500
 * would fill in about four weeks and push the newest orders waiting for approval off the page.
 */
const WAITING_STATUSES = OPEN_REPAIR_WORK_ORDER_STATUSES.filter((s) => s !== "in_fleetpal");
/** The most orders read per group. Five hundred waiting at once is a stuck queue, not a busy shop. */
export const REPAIR_WORK_ORDER_LIST_LIMIT = 500;

/**
 * Every open order, named for a person: the unit's number (roster's reader), the store (fleetpal's), who drafted
 * and approved it (the org's directory). The orders still waiting on 360 (draft, awaiting approval, approved) come
 * from their own read, oldest first so none starves; the ones FleetPal holds from a second read, newest first.
 * Neither group can push the other off the list.
 */
export async function listRepairWorkOrders(admin: SupabaseClient, orgId: string): Promise<RepairWorkOrderDto[]> {
  const [waiting, inFleetpal] = await Promise.all([
    admin
      .from("repair_work_orders")
      .select(COLUMNS)
      .eq("org_id", orgId)
      .in("status", WAITING_STATUSES)
      .order("created_at", { ascending: true })
      .limit(REPAIR_WORK_ORDER_LIST_LIMIT),
    admin
      .from("repair_work_orders")
      .select(COLUMNS)
      .eq("org_id", orgId)
      .eq("status", "in_fleetpal")
      .order("created_at", { ascending: false })
      .limit(REPAIR_WORK_ORDER_LIST_LIMIT),
  ]);
  if (waiting.error) throw new Error(`read repair_work_orders: ${waiting.error.message}`);
  if (inFleetpal.error) throw new Error(`read repair_work_orders: ${inFleetpal.error.message}`);
  return toDtos(admin, orgId, [...(waiting.data ?? []), ...(inFleetpal.data ?? [])] as unknown as Row[]);
}

/** One order of this org, or null — what lane F's executor reads before it writes FleetPal. */
export async function getRepairWorkOrder(admin: SupabaseClient, orgId: string, id: string): Promise<RepairWorkOrderDto | null> {
  const { data, error } = await admin.from("repair_work_orders").select(COLUMNS).eq("org_id", orgId).eq("id", id).maybeSingle();
  if (error) throw new Error(`read repair_work_orders: ${error.message}`);
  if (!data) return null;
  return (await toDtos(admin, orgId, [data as unknown as Row]))[0] ?? null;
}

async function toDtos(admin: SupabaseClient, orgId: string, rows: readonly Row[]): Promise<RepairWorkOrderDto[]> {
  if (rows.length === 0) return [];
  const truckIds = rows.flatMap((r) => (r.vehicle_id ? [r.vehicle_id] : []));
  const trailerIds = rows.flatMap((r) => (r.trailer_id ? [r.trailer_id] : []));
  const [trucks, trailers, stores, people] = await Promise.all([
    getEquipmentIdentities(admin, orgId, "tractor", truckIds),
    getEquipmentIdentities(admin, orgId, "trailer", trailerIds),
    rows.some((r) => r.fleetpal_vendor_location_id) ? readRepairVendorLocations(admin, orgId) : Promise.resolve([]),
    memberLabels(admin, orgId, rows.flatMap((r) => [r.drafted_by_user, r.approved_by]).filter((id): id is string => !!id)),
  ]);
  const unitNumber = (map: typeof trucks, id: string | null) => (id && map instanceof Map ? (map.get(id)?.unitNumber ?? null) : null);
  const store = new Map(stores.map((s) => [s.fleetpalId, s]));
  return rows.map((r) => {
    const place = r.fleetpal_vendor_location_id ? store.get(r.fleetpal_vendor_location_id) : undefined;
    return {
      id: r.id,
      status: r.status,
      version: r.version,
      unit:
        r.unit_kind === "truck"
          ? { kind: "truck", id: r.vehicle_id!, number: unitNumber(trucks, r.vehicle_id) }
          : { kind: "trailer", id: r.trailer_id!, number: unitNumber(trailers, r.trailer_id) },
      workPlace: r.work_place,
      vendorPlace: place ? { fleetpalId: place.fleetpalId, name: place.name, vendorName: place.vendorName, city: place.city, state: place.state } : null,
      fleetpalVendorLocationId: r.fleetpal_vendor_location_id,
      jobLines: (r.job_lines ?? []).map((l) => ({
        componentFleetpalId: l.component_fleetpal_id ?? null,
        description: l.description ?? "",
        amount: num(l.amount),
      })),
      estimate: num(r.estimate),
      approvedAmount: num(r.approved_amount),
      bill:
        // 0737's `repair_work_orders_bill_whole` keeps all five present or all five absent.
        r.bill_invoice_number && r.bill_invoice_date && r.bill_amount != null && r.bill_sha256 && r.document_source_id
          ? {
              invoiceNumber: r.bill_invoice_number,
              invoiceDate: r.bill_invoice_date,
              amount: Number(r.bill_amount),
              sha256: r.bill_sha256,
              documentSourceId: r.document_source_id,
            }
          : null,
      priority: r.priority,
      repairPriorityClass: r.repair_priority_class,
      started: r.started,
      source: r.source,
      breakdownId: r.breakdown_id,
      draftedBy: { kind: r.drafted_by_kind, name: r.drafted_by_user ? labelOf(people.get(r.drafted_by_user)) : null },
      approvedAt: r.approved_at,
      approvedBy: r.approved_by ? labelOf(people.get(r.approved_by)) : null,
      fleetpalWorkOrderId: r.fleetpal_work_order_id,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  });
}

/**
 * A FleetPal store id named for a vendor job must be one of this org's live repair stores (see the header).
 * The reader is fleetpal's; a test hands in its own.
 */
export async function checkRepairStore(
  admin: SupabaseClient,
  orgId: string,
  locationId: string | null | undefined,
  read: (admin: SupabaseClient, orgId: string) => Promise<RepairVendorLocation[]> = readRepairVendorLocations,
): Promise<RepairWorkOrderRefusal | null> {
  if (!locationId) return null;
  const found = (await read(admin, orgId)).find((s) => s.fleetpalId === locationId);
  if (!found) return refuse("invalid", "That repair shop is not one of your FleetPal repair shops");
  if (found.archivedAt) return refuse("invalid", "That repair shop is archived in FleetPal; choose a current one");
  return null;
}

const lineRow = (l: RepairJobLine) => ({ component_fleetpal_id: l.componentFleetpalId, description: l.description, amount: l.amount });

/**
 * Lanes B and R (and a person's form later): a new 360 order, or — for a bill already on an open order — that
 * order, `created: false` (the same bill twice is one order, D-RW3). The input is validated here
 * (`repairWorkOrderDraftSchema`) and again by 0737; the store is checked here only (see the header).
 */
export async function draftRepairWorkOrder(
  admin: SupabaseClient,
  orgId: string,
  by: RepairActor,
  input: RepairWorkOrderDraftInput,
): Promise<{ id: string; created: boolean; status: RepairWorkOrderStatus | null; version: number | null } | RepairWorkOrderRefusal> {
  const parsed = repairWorkOrderDraftSchema.safeParse(input);
  if (!parsed.success) return refuse("invalid", parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "));
  const d = parsed.data;
  // One live order per breakdown case (D-RW50), as 0737 holds one per bill: a second draft lands on the first —
  // also a bill's draft naming a case that already has an order, which the bills worker then attaches its bill to
  // (`bill_attached`) instead of opening a second order. Bills alone are 0737's (its unique index); a breakdown has no
  // index yet — see liveOrderForBreakdown.
  if (d.breakdownId) {
    const live = await liveOrderForBreakdown(admin, orgId, d.breakdownId);
    if (live) return { id: live, created: false, status: null, version: null };
  }
  const storeRefusal = await checkRepairStore(admin, orgId, d.fleetpalVendorLocationId);
  if (storeRefusal) return storeRefusal;
  const { data, error } = await admin.rpc("draft_repair_work_order", {
    p_org: orgId,
    p_actor: by.userId ?? null,
    p_run: by.runId ?? null,
    p_input: {
      unit_kind: d.unit.kind,
      vehicle_id: d.unit.kind === "truck" ? d.unit.id : null,
      trailer_id: d.unit.kind === "trailer" ? d.unit.id : null,
      work_place: d.workPlace,
      fleetpal_vendor_location_id: d.fleetpalVendorLocationId,
      job_lines: d.jobLines.map(lineRow),
      estimate: d.estimate,
      source: d.source,
      breakdown_id: d.breakdownId,
      bill: d.bill
        ? {
            invoice_number: d.bill.invoiceNumber,
            invoice_date: d.bill.invoiceDate,
            amount: d.bill.amount,
            sha256: d.bill.sha256,
            document_source_id: d.bill.documentSourceId,
          }
        : null,
      submit: d.submit,
      priority: d.priority,
      repair_priority_class: d.repairPriorityClass,
      started: d.started,
      // 0752 (D-RW52): stored at draft; JSON null is "not known".
      fleetpal_work_order_id: d.fleetpalWorkOrderId,
      fleetpal_purchase_order_id: d.fleetpalPurchaseOrderId,
    },
  });
  if (error) return refusalOf(error);
  const out = data as { id: string; created: boolean; status?: RepairWorkOrderStatus; version?: number };
  return { id: out.id, created: out.created, status: out.status ?? null, version: out.version ?? null };
}

/**
 * The live (not rejected, not cancelled) order already drafted for this breakdown case, or null. D-RW50: a case
 * gets one work order, as a bill does. ⚠ Read-then-insert: two drafts of one case at the same instant could both
 * pass. The runner keeps one run per subject, so only two different playbooks racing on one case could do it;
 * the closing fix is a partial unique index on `(org_id, breakdown_id)` like 0737's bill index — raised with MAIN
 * (RW-W5 log, open item 1), not routed around here.
 */
/** 0737's "live" for a bill's unique index: every status but the two that release it. */
export const LIVE_STATUSES = REPAIR_WORK_ORDER_STATUSES.filter((s) => s !== "rejected" && s !== "cancelled");

async function liveOrderForBreakdown(admin: SupabaseClient, orgId: string, breakdownId: string): Promise<string | null> {
  const { data, error } = await admin
    .from("repair_work_orders")
    .select("id")
    .eq("org_id", orgId)
    .eq("breakdown_id", breakdownId)
    .in("status", LIVE_STATUSES)
    .order("created_at", { ascending: true })
    .limit(1);
  if (error) throw new Error(`read repair_work_orders: ${error.message}`);
  return (data as Array<{ id: string }> | null)?.[0]?.id ?? null;
}

type Moved = { id: string; status: RepairWorkOrderStatus; version: number };

async function act(
  admin: SupabaseClient,
  orgId: string,
  by: RepairActor,
  id: string,
  version: number,
  action: string,
  payload: Record<string, unknown>,
): Promise<Moved | RepairWorkOrderRefusal> {
  const { data, error } = await admin.rpc("act_on_repair_work_order", {
    p_org: orgId,
    p_actor: by.userId ?? null,
    p_run: by.runId ?? null,
    p_id: id,
    p_version: version,
    p_action: action,
    p_payload: payload,
  });
  if (error) return refusalOf(error);
  return data as Moved;
}

/** A person's edit of a draft or a waiting order: only the keys sent change (0737 `edited`). */
export async function editRepairWorkOrder(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  id: string,
  edit: RepairWorkOrderEdit,
): Promise<Moved | RepairWorkOrderRefusal> {
  const payload: Record<string, unknown> = {};
  if (edit.workPlace !== undefined) {
    payload.work_place = edit.workPlace;
    // Our own shop names no store; a place sent alone keeps the store only when it stays `vendor`.
    if (edit.workPlace !== "vendor") payload.fleetpal_vendor_location_id = null;
  }
  if (edit.fleetpalVendorLocationId !== undefined && edit.workPlace !== "own_shop" && edit.workPlace !== null) {
    payload.fleetpal_vendor_location_id = edit.fleetpalVendorLocationId;
  }
  if (edit.jobLines !== undefined) payload.job_lines = edit.jobLines.map(lineRow);
  if (edit.estimate !== undefined) payload.estimate = edit.estimate;
  // FleetPal's three fields (0742, D-RW33): `null` clears one; approving then refuses until it is set again.
  if (edit.priority !== undefined) payload.priority = edit.priority;
  if (edit.repairPriorityClass !== undefined) payload.repair_priority_class = edit.repairPriorityClass;
  if (edit.started !== undefined) payload.started = edit.started;
  const storeRefusal = await checkRepairStore(admin, orgId, payload.fleetpal_vendor_location_id as string | null | undefined);
  if (storeRefusal) return storeRefusal;
  return act(admin, orgId, { userId }, id, edit.version, "edited", payload);
}

export const approveRepairWorkOrder = (admin: SupabaseClient, orgId: string, userId: string, id: string, version: number) =>
  act(admin, orgId, { userId }, id, version, "approved", {});

export const rejectRepairWorkOrder = (admin: SupabaseClient, orgId: string, userId: string, id: string, version: number, reason: string) =>
  act(admin, orgId, { userId }, id, version, "rejected", { reason });

/** A person asks for approval of a draft that is now whole (0737 `submitted`; an incomplete one is RW004). */
export const submitRepairWorkOrder = (admin: SupabaseClient, orgId: string, userId: string, id: string, version: number) =>
  act(admin, orgId, { userId }, id, version, "submitted", {});

/**
 * A person closes an order nobody will carry on (0737 `cancelled`): a draft, a waiting order, or an approved one
 * FleetPal does not hold yet. Since 0754 an order FleetPal holds is refused (RW003 → 409).
 */
export const cancelRepairWorkOrder = (admin: SupabaseClient, orgId: string, userId: string, id: string, version: number, reason?: string) =>
  act(admin, orgId, { userId }, id, version, "cancelled", reason ? { reason } : {});

/** A person's note on an open order (0737 `note`): the status stays, the version moves, the event keeps the words. */
export const noteRepairWorkOrder = (admin: SupabaseClient, orgId: string, userId: string, id: string, version: number, note: string) =>
  act(admin, orgId, { userId }, id, version, "note", { note });

/**
 * Lane B (D-RW53): a shop's bill put on an order that is already open, as the worker run `runId` — 0737's
 * `bill_attached`. Above what was approved, the act itself sends the order back for approval with both figures
 * (Q-RW13); that is why it needs no approval of its own.
 *
 * Idempotent on the bill's SHA-256: the same bill again answers the order as it is, `attached: false`, and
 * writes nothing — a retry after a timeout must not read as a failure. A DIFFERENT bill on an order that already
 * carries one is refused `not_allowed`; a bill already on another open order is refused `duplicate` (0737 RW007).
 * Like `recordFleetpalIds`, it reads the version itself and tries once more on a `conflict`.
 */
export async function attachRepairBill(
  admin: SupabaseClient,
  orgId: string,
  runId: string,
  id: string,
  bill: RepairWorkOrderBill,
): Promise<(Moved & { attached: boolean }) | RepairWorkOrderRefusal> {
  const payload = {
    invoice_number: bill.invoiceNumber,
    invoice_date: bill.invoiceDate,
    amount: bill.amount,
    sha256: bill.sha256,
    document_source_id: bill.documentSourceId,
  };
  let last: Moved | RepairWorkOrderRefusal = refuse("not_found", "Work order not found");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { data, error } = await admin
      .from("repair_work_orders")
      .select("id, status, version, bill_sha256")
      .eq("org_id", orgId)
      .eq("id", id)
      .maybeSingle();
    if (error) throw new Error(`read repair_work_orders: ${error.message}`);
    if (!data) return refuse("not_found", "Work order not found");
    const row = data as { id: string; status: RepairWorkOrderStatus; version: number; bill_sha256: string | null };
    if (row.bill_sha256 === bill.sha256) return { id: row.id, status: row.status, version: row.version, attached: false };
    last = await act(admin, orgId, { runId }, id, row.version, "bill_attached", payload);
    if (!isRepairWorkOrderRefusal(last)) return { ...last, attached: true };
    if (last.code !== "conflict") return last;
  }
  return last;
}

/**
 * Lane F: what `fleetpal.open_work_order` created, recorded back on the 360 order. Each id is written once —
 * the same id again is a no-op, a different one is refused `fleetpal_conflict` (lookup-first, D-RW8). The
 * order moves to `in_fleetpal` once an approved order records its FleetPal work order.
 *
 * It reads the order's version itself and tries once more on a `conflict`: the ids are write-once, so the
 * latest version is always the right one to record against, and an executor holds no screen to go stale.
 */
export async function recordFleetpalIds(
  admin: SupabaseClient,
  orgId: string,
  runId: string,
  id: string,
  ids: RepairFleetpalIds,
): Promise<Moved | RepairWorkOrderRefusal> {
  const payload: Record<string, unknown> = {};
  if (ids.workOrderId) payload.work_order_id = ids.workOrderId;
  if (ids.purchaseOrderId) payload.purchase_order_id = ids.purchaseOrderId;
  if (ids.invoiceId) payload.invoice_id = ids.invoiceId;
  if (ids.jobIds && Object.keys(ids.jobIds).length > 0) payload.job_ids = Object.fromEntries(Object.entries(ids.jobIds).map(([k, v]) => [String(k), v]));
  let last: Moved | RepairWorkOrderRefusal = refuse("not_found", "Work order not found");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { data, error } = await admin.from("repair_work_orders").select("version").eq("org_id", orgId).eq("id", id).maybeSingle();
    if (error) throw new Error(`read repair_work_orders: ${error.message}`);
    if (!data) return refuse("not_found", "Work order not found");
    last = await act(admin, orgId, { runId }, id, (data as { version: number }).version, "fleetpal_recorded", payload);
    if (!isRepairWorkOrderRefusal(last) || last.code !== "conflict") return last;
  }
  return last;
}
