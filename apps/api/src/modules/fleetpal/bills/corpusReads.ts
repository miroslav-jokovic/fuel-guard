import type { SupabaseClient } from "@supabase/supabase-js";
import { FleetpalClient } from "../client.js";
import { getCredential } from "../credentials.js";
import { downloadInvoiceFilesWith, type DownloadedInvoiceFile } from "../invoiceFiles.js";
import { componentCodes } from "../vmrs.js";

/**
 * The repair-bill replay corpus's reads (REPAIR-WORKER-PLAN RW-B0, D-RW6): every outside-shop invoice FleetPal holds,
 * beside what a person typed from it. They live here, inside the collector, because `fleetpal_*` are its raw staging
 * tables (`lint:boundaries` → check-table-access, D-SEP1); the playbook's exporter
 * (`orchestration/playbooks/repairBills/replay/exportCorpus.ts`) asks through `fleetpal/index.ts` and anonymises.
 *
 * ── WHAT "OUTSIDE" IS, MEASURED (production, read-only, 2026-12-07) ────────────────────────────────────────
 * Invoices dated in the last 90 days, by purchase-order type: `WORK_ORDER` 304 (all STANDARD, every one on a staged
 * work order whose unit is staged — 199 trucks, 105 trailers — over 303 work orders, 2 of them carrying two
 * invoices); `STANDARD` 195 (parts bought for stock: no work order on any); `CREDIT` 22 (credit invoices sit on
 * their own CREDIT-type purchase orders). A repair bill is a `WORK_ORDER` purchase order's invoice, so that is the
 * scope; credits are a hand-off in phase 1 anyway (Q-RW9, D-RW28). Every one of the 326 jobs on those work orders
 * carries a component — FleetPal's opaque VMRS component id, resolved to its code by `componentCodes` (codes may
 * be stored, D-FP8; the licensed DESCRIPTIONS never leave `vmrs.ts`).
 *
 * Every read filters on the org: the service role bypasses RLS.
 */

export interface BillCorpusJob {
  fleetpalId: string;
  /** FleetPal's VMRS component id (opaque); `componentCodes` turns it into the code. */
  componentId: string | null;
  /** What the person typed as the job's name — kept only in the private answer file, never in a fixture. */
  name: string | null;
}

export interface BillCorpusRow {
  invoiceId: string;
  invoiceNumber: string | null;
  /** The invoice date as FleetPal holds it (an instant; the bill prints a calendar day). */
  invoiceDate: string | null;
  amount: number | null;
  invoiceType: string | null;
  purchaseOrderId: string;
  vendorLocationId: string | null;
  workOrderId: string;
  workOrderNumber: number | null;
  /** How many invoices the work order carries: its jobs are the work order's, so >1 means shared. */
  invoicesOnWorkOrder: number;
  unit: { fleetpalId: string | null; number: string | null; kind: "truck" | "trailer" | null };
  jobs: BillCorpusJob[];
}

interface InvoiceRow { fleetpal_id: string; purchase_order_fleetpal_id: string | null; invoice_type: string | null; invoice_number: string | null; invoice_date: string | null; amount: number | string | null }
interface PoRow { fleetpal_id: string; vendor_location_fleetpal_id: string | null; work_order_fleetpal_id: string | null }
interface WoRow { fleetpal_id: string; number: number | null; unit_fleetpal_id: string | null }
interface UnitRow { fleetpal_id: string; number: string | null; vehicle_id: string | null; trailer_id: string | null }
interface JobRow { fleetpal_id: string; work_order_fleetpal_id: string | null; component: string | null; name: string | null }

/** Every row of a filtered select, 1,000 at a time (PostgREST's page). */
async function all<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await page(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if ((data ?? []).length < 1000) return out;
  }
}

/** `ids` in slices of 100, so no `.in()` list outgrows a URL (the 2026-12-03 follow-ups outage). */
async function inChunks<T>(ids: readonly string[], read: (slice: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 100) out.push(...(await read(ids.slice(i, i + 100))));
  return out;
}

/** Every `WORK_ORDER` purchase order's invoice dated on or after `since` (a calendar day), with its work order, unit and jobs. */
export async function readBillCorpus(admin: SupabaseClient, orgId: string, since: string): Promise<BillCorpusRow[]> {
  // From the dated invoices inward, so every later read is bounded by the corpus (reading every WORK_ORDER purchase
  // order ever first timed out on 2026-12-07).
  const INVOICE_COLUMNS = "fleetpal_id, purchase_order_fleetpal_id, invoice_type, invoice_number, invoice_date, amount";
  const dated = await all<InvoiceRow>((a, b) => admin.from("fleetpal_po_invoices").select(INVOICE_COLUMNS)
    .eq("org_id", orgId).gte("invoice_date", since).order("fleetpal_id").range(a, b));
  const datedPoIds = [...new Set(dated.flatMap((i) => (i.purchase_order_fleetpal_id ? [i.purchase_order_fleetpal_id] : [])))];
  const scopedPos = await inChunks(datedPoIds, (ids) => all<PoRow>((a, b) => admin.from("fleetpal_purchase_orders")
    .select("fleetpal_id, vendor_location_fleetpal_id, work_order_fleetpal_id")
    .eq("org_id", orgId).eq("po_type", "WORK_ORDER").in("fleetpal_id", ids).order("fleetpal_id").range(a, b)));
  const woIds = [...new Set(scopedPos.flatMap((p) => (p.work_order_fleetpal_id ? [p.work_order_fleetpal_id] : [])))];
  // Every WORK_ORDER purchase order on those work orders, and every invoice on them (any date), for the per-work-order count.
  const pos = await inChunks(woIds, (ids) => all<PoRow>((a, b) => admin.from("fleetpal_purchase_orders")
    .select("fleetpal_id, vendor_location_fleetpal_id, work_order_fleetpal_id")
    .eq("org_id", orgId).eq("po_type", "WORK_ORDER").in("work_order_fleetpal_id", ids).order("fleetpal_id").range(a, b)));
  const poById = new Map(pos.map((p) => [p.fleetpal_id, p]));
  const invoices = await inChunks(pos.map((p) => p.fleetpal_id), (ids) => all<InvoiceRow>((a, b) => admin.from("fleetpal_po_invoices")
    .select(INVOICE_COLUMNS).eq("org_id", orgId).in("purchase_order_fleetpal_id", ids).order("fleetpal_id").range(a, b)));
  const inScope = invoices.filter((i) => i.invoice_date !== null && i.invoice_date.slice(0, 10) >= since);

  const wos = await inChunks(woIds, (ids) => all<WoRow>((a, b) => admin.from("fleetpal_work_orders")
    .select("fleetpal_id, number, unit_fleetpal_id").eq("org_id", orgId).in("fleetpal_id", ids).order("fleetpal_id").range(a, b)));
  const woById = new Map(wos.map((w) => [w.fleetpal_id, w]));
  const unitIds = [...new Set(wos.flatMap((w) => (w.unit_fleetpal_id ? [w.unit_fleetpal_id] : [])))];
  const units = await inChunks(unitIds, (ids) => all<UnitRow>((a, b) => admin.from("fleetpal_units")
    .select("fleetpal_id, number, vehicle_id, trailer_id").eq("org_id", orgId).in("fleetpal_id", ids).order("fleetpal_id").range(a, b)));
  const unitById = new Map(units.map((u) => [u.fleetpal_id, u]));
  const jobs = await inChunks(woIds, (ids) => all<JobRow>((a, b) => admin.from("fleetpal_jobs")
    .select("fleetpal_id, work_order_fleetpal_id, component, name").eq("org_id", orgId).in("work_order_fleetpal_id", ids).order("fleetpal_id").range(a, b)));

  // Invoices per work order counts EVERY invoice on it (all dates), not only the in-scope ones.
  const invoicesPerWo = new Map<string, number>();
  for (const i of invoices) {
    const wo = poById.get(i.purchase_order_fleetpal_id ?? "")?.work_order_fleetpal_id;
    if (wo) invoicesPerWo.set(wo, (invoicesPerWo.get(wo) ?? 0) + 1);
  }

  return inScope.flatMap((i): BillCorpusRow[] => {
    const po = poById.get(i.purchase_order_fleetpal_id ?? "");
    const woId = po?.work_order_fleetpal_id;
    if (!po || !woId) return [];
    const wo = woById.get(woId);
    const unit = wo?.unit_fleetpal_id ? unitById.get(wo.unit_fleetpal_id) : undefined;
    return [{
      invoiceId: i.fleetpal_id,
      invoiceNumber: i.invoice_number,
      invoiceDate: i.invoice_date,
      amount: i.amount === null ? null : Number(i.amount),
      invoiceType: i.invoice_type,
      purchaseOrderId: po.fleetpal_id,
      vendorLocationId: po.vendor_location_fleetpal_id,
      workOrderId: woId,
      workOrderNumber: wo?.number ?? null,
      invoicesOnWorkOrder: invoicesPerWo.get(woId) ?? 1,
      unit: {
        fleetpalId: wo?.unit_fleetpal_id ?? null,
        number: unit?.number ?? null,
        kind: unit?.vehicle_id ? "truck" : unit?.trailer_id ? "trailer" : null,
      },
      jobs: jobs.filter((j) => j.work_order_fleetpal_id === woId)
        .map((j) => ({ fleetpalId: j.fleetpal_id, componentId: j.component, name: j.name })),
    }];
  }).sort((a, b) => (a.invoiceDate ?? "").localeCompare(b.invoiceDate ?? "") || a.invoiceId.localeCompare(b.invoiceId));
}

/**
 * The live half: a FleetPal client made from an explicit key (the operator's read-only key from `apps/api/.env`; the
 * sealed production key cannot be opened off the server) against the org's own base URL. Reads only: invoice
 * attachments (signed links fetched WITHOUT the key, D-FP28) and component codes.
 */
export async function openBillCorpusSource(admin: SupabaseClient, orgId: string, apiKey: string) {
  const credential = await getCredential(admin, orgId);
  if (!credential) throw new Error("this org has no FleetPal connection (fleetpal_credentials)");
  const client = new FleetpalClient({ apiKey, baseUrl: credential.baseUrl, timeoutMs: 20_000, maxRetries: 1 });
  return {
    /** One invoice's files, all or nothing (one bill excluded on failure, not the corpus). */
    files: (invoiceId: string): Promise<{ state: "read"; files: DownloadedInvoiceFile[] } | { state: "unreachable" | "too_large" }> =>
      downloadInvoiceFilesWith(client, [invoiceId]),
    /** VMRS codes for component ids; a 404 answers null, an outage throws. */
    componentCodes: (ids: readonly string[]) => componentCodes(client, orgId, ids),
  };
}
