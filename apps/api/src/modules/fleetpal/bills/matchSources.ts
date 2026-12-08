import type { SupabaseClient } from "@supabase/supabase-js";
import { readRepairVendorLocations, type RepairVendorLocation } from "../vendorLocationReads.js";
import { normalBillNumber, type BillMatchSources, type MatchUnit, type OpenPaperwork } from "./matchBill.js";
import { all, inChunks } from "./pagedReads.js";

/**
 * What the bill matcher compares a bill with (`matchBill.ts`, REPAIR-WORKER-PLAN D-RW5): FleetPal's staged units,
 * repair stores, open paperwork and invoices, read here because `fleetpal_*` are this collector's raw tables
 * (check-table-access, D-SEP1). Every read filters on the org — the service role bypasses RLS.
 *
 * ── "OPEN" ─────────────────────────────────────────────────────────────────────────────────────────
 * A work order takes a bill while it is `OPEN` or `COMPLETED` (the shop finished; the bill often comes after)
 * and its `WORK_ORDER` purchase order at that store is `OPEN`. Measured on production 2026-12-07: work orders
 * CLOSED 5,856 · COMPLETED 139 · OPEN 54 · CANCELED 6; WORK_ORDER POs CLOSED 3,114 · OPEN 171 · CANCELED 8.
 *
 * ── `asOf`: THE REPLAY'S VIEW OF THE PAST ──────────────────────────────────────────────────────────
 * The replay (RW-B2) matches each past bill against FleetPal as it stood when the person entered the invoice:
 * rows created before `asOf` only, a purchase order open unless it closed or was cancelled before then, a unit
 * or store live unless archived before then. A work order's own close time is not staged, so as of a past
 * instant it counts while its PO at the store was open and it was not cancelled. Without `asOf` this is the
 * live view a running worker uses.
 */
export interface BillMatchSourceOptions {
  /** The bills ledger (RW-B3) already settled this file's SHA-256. */
  alreadySettled: boolean;
  asOf?: string;
}

interface UnitRow { fleetpal_id: string; number: string | null; vin: string | null; archived_at: string | null }
interface WoRow { fleetpal_id: string; number: number | null; reference_number: string | null; status: string | null; vendor_created_at: string | null }
interface PoRow {
  fleetpal_id: string; number: number | null; reference_number: string | null; status: string | null;
  work_order_fleetpal_id: string | null; closed_on: string | null; canceled_on: string | null; vendor_created_at: string | null;
}
interface InvoiceRow { invoice_number: string | null; vendor_created_at: string | null }

const before = (at: string | null, asOf: string) => at !== null && at < asOf;
const liveAt = (endedAt: string | null, asOf: string | undefined) => (asOf ? endedAt === null || endedAt >= asOf : endedAt === null);

/** The org's units and repair stores, archived ones included: read once, filtered per bill (a replay reads 304). */
export interface BillMatchBase {
  units: UnitRow[];
  stores: RepairVendorLocation[];
}

export async function readBillMatchBase(admin: SupabaseClient, orgId: string): Promise<BillMatchBase> {
  const units = await all<UnitRow>((a, b) => admin.from("fleetpal_units").select("fleetpal_id, number, vin, archived_at")
    .eq("org_id", orgId).order("fleetpal_id").range(a, b));
  return { units, stores: await readRepairVendorLocations(admin, orgId) };
}

export function billMatchSources(admin: SupabaseClient, orgId: string, base: BillMatchBase, opts: BillMatchSourceOptions): BillMatchSources {
  const { asOf } = opts;
  const units: MatchUnit[] = base.units.filter((u) => liveAt(u.archived_at, asOf)).map((u) => ({ fleetpalId: u.fleetpal_id, number: u.number, vin: u.vin }));
  const stores = base.stores.filter((s) => liveAt(s.archivedAt, asOf));

  const poColumns = "fleetpal_id, number, reference_number, status, work_order_fleetpal_id, closed_on, canceled_on, vendor_created_at";
  const poOpen = (p: PoRow) => asOf
    ? before(p.vendor_created_at, asOf) && liveAt(p.closed_on, asOf) && liveAt(p.canceled_on, asOf)
    : p.status === "OPEN";
  const woOpen = (w: WoRow) => asOf
    ? before(w.vendor_created_at, asOf) && w.status !== "CANCELED"
    : w.status === "OPEN" || w.status === "COMPLETED";

  return {
    alreadySettled: opts.alreadySettled,
    units,
    stores: stores.map((s) => ({ fleetpalId: s.fleetpalId, vendorName: s.vendorName, name: s.name, phone: s.phone, street: s.street, zip: s.zip })),

    async invoiceNumbersAtStore(storeId) {
      const pos = await all<{ fleetpal_id: string }>((a, b) => admin.from("fleetpal_purchase_orders").select("fleetpal_id")
        .eq("org_id", orgId).eq("vendor_location_fleetpal_id", storeId).order("fleetpal_id").range(a, b));
      const invoices = await inChunks(pos.map((p) => p.fleetpal_id), (ids) => all<InvoiceRow>((a, b) => admin.from("fleetpal_po_invoices")
        .select("invoice_number, vendor_created_at").eq("org_id", orgId).in("purchase_order_fleetpal_id", ids).order("fleetpal_id").range(a, b)));
      return invoices
        .filter((i) => i.invoice_number && (!asOf || before(i.vendor_created_at, asOf)))
        .map((i) => normalBillNumber(i.invoice_number!));
    },

    async openPaperwork(unitId, storeId) {
      const wos = (await all<WoRow>((a, b) => admin.from("fleetpal_work_orders")
        .select("fleetpal_id, number, reference_number, status, vendor_created_at")
        .eq("org_id", orgId).eq("unit_fleetpal_id", unitId).order("fleetpal_id").range(a, b))).filter(woOpen);
      if (wos.length === 0) return [];
      const woById = new Map(wos.map((w) => [w.fleetpal_id, w]));
      const pos = (await inChunks([...woById.keys()], (ids) => all<PoRow>((a, b) => admin.from("fleetpal_purchase_orders").select(poColumns)
        .eq("org_id", orgId).eq("po_type", "WORK_ORDER").eq("vendor_location_fleetpal_id", storeId).in("work_order_fleetpal_id", ids)
        .order("fleetpal_id").range(a, b)))).filter(poOpen);
      return pos.map((p): OpenPaperwork => {
        const wo = woById.get(p.work_order_fleetpal_id!)!;
        return {
          workOrderFleetpalId: wo.fleetpal_id,
          workOrderNumber: wo.number === null ? null : String(wo.number),
          workOrderReference: wo.reference_number,
          purchaseOrderFleetpalId: p.fleetpal_id,
          purchaseOrderNumber: p.number === null ? null : String(p.number),
          purchaseOrderReference: p.reference_number,
        };
      });
    },

    async ourNumbers(printed) {
      // Our numbers are FleetPal's integers or the reference typed on the order; a printed number is compared in
      // the matcher's normal form, so a reference is fetched by its raw spellings' normal form after the read.
      const numeric = [...new Set(printed.filter((n) => /^\d{1,9}$/.test(n)).map(Number))];
      const found = new Set<string>();
      const collect = (got: { data: unknown[] | null; error: { message: string } | null }) => {
        if (got.error) throw new Error(got.error.message);
        for (const r of (got.data ?? []) as { number?: number | null; reference_number?: string | null }[]) {
          if (r.number != null) found.add(String(r.number));
          if (r.reference_number) found.add(normalBillNumber(r.reference_number));
        }
      };
      if (numeric.length > 0) {
        collect(await admin.from("fleetpal_work_orders").select("number").eq("org_id", orgId).in("number", numeric));
        collect(await admin.from("fleetpal_purchase_orders").select("number").eq("org_id", orgId).in("number", numeric));
      }
      if (printed.length > 0) {
        collect(await admin.from("fleetpal_work_orders").select("reference_number").eq("org_id", orgId).in("reference_number", [...printed]));
        collect(await admin.from("fleetpal_purchase_orders").select("reference_number").eq("org_id", orgId).in("reference_number", [...printed]));
      }
      return new Set(printed.filter((p) => found.has(p)));
    },
  };
}
