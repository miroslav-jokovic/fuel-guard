import { FleetpalClient } from "../client.js";
import type { FleetpalWriter } from "./ports.js";
import { writerOfClient } from "./actions.js";

/**
 * An in-memory FleetPal for the RW-F1 recorder tests: the REAL `FleetpalClient` over a `fetchImpl` that keeps its
 * own rows, so a timeout reaches the steps exactly as production's would (an aborted fetch → `transport`, a write
 * attempted once). Rows carry every field the read contracts require. Never imported by production code.
 *
 * What it models of the vendor, and from where (live spec, 2026-12-07):
 *   • list filters: work orders by `unit` + `updated_after` (exclusive), jobs by `work_order`, purchase orders by
 *     `work_order` + `type`, invoices by `purchase_order` + `number`, issues by `unit`;
 *   • `vendor_location` on a new work order raises a WORK_ORDER purchase order (`WorkOrderRequest.vendor_location`)
 *     — switchable, because whether it happens on create is RW-F0's to prove;
 *   • an invoice number repeated at the same store is refused 400 `duplicate` (`POInvoiceRequest.number`);
 *   • `complete` moves an OPEN work order to COMPLETED;
 *   • every POST is served ONLY at the spec's own path, which has no trailing slash (174 paths, `docs/FleetPal/SOURCE.md`
 *     2026-11-18; audit F#6) — a slashed POST is this fake's 404, so a regression fails the tests. GETs keep the
 *     slashed form the read side measured in production (`ingest/purchasing.ts`).
 */

export type Fault =
  /** The write lands, then the connection drops before the answer: the case M16 makes dangerous. */
  | { when: string; kind: "timeout_after_write" }
  /** An HTTP answer instead of the route's own. */
  | { when: string; kind: "status"; status: number; body: unknown; retryAfter?: string };

type Row = Record<string, unknown> & { id: string };

export interface FakeFleetpal {
  client: FleetpalClient;
  writer: FleetpalWriter;
  workOrders: Row[];
  jobs: Row[];
  purchaseOrders: Row[];
  invoices: Row[];
  issues: Row[];
  /** Every request, in order: `"POST /v1/jobs"`. */
  calls: string[];
  /** Every JSON write's body, by its call (`"POST /v1/work-orders/WO0001/complete"` → `{}`), last one wins. */
  bodies: Record<string, unknown>;
  /** POSTs (creates, completes and uploads) by path prefix. */
  posts(prefix: string): number;
}

export function fakeFleetpal(opts: { raisesPurchaseOrder?: boolean; faults?: Fault[]; clock?: () => Date } = {}): FakeFleetpal {
  const raises = opts.raisesPurchaseOrder ?? true;
  const faults = [...(opts.faults ?? [])];
  const clock = opts.clock ?? (() => new Date("2026-12-07T18:00:00Z"));
  let seq = 0;
  const id = (p: string) => `${p}${String(++seq).padStart(4, "0")}`;
  const stamp = () => new Date(clock().getTime() + seq * 1000).toISOString();
  const f: FakeFleetpal = {
    client: null as unknown as FleetpalClient,
    writer: null as unknown as FleetpalWriter,
    workOrders: [],
    jobs: [],
    purchaseOrders: [],
    invoices: [],
    issues: [],
    calls: [],
    bodies: {},
    posts: (prefix) => f.calls.filter((c) => c.startsWith(`POST ${prefix}`)).length,
  };

  const page = (results: Row[]) => ({ count: results.length, next: null, previous: null, results });
  const answer = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    ({ ok: status >= 200 && status < 300, status, headers: new Headers(headers), json: async () => body }) as unknown as Response;

  const route = (method: string, url: URL, body: Record<string, unknown>): Response => {
    const p = url.pathname;
    const q = url.searchParams;
    const now = stamp();
    if (method === "GET" && p === "/v1/work-orders/") {
      const since = q.get("updated_after");
      return answer(200, page(f.workOrders.filter((w) => w.unit === q.get("unit") && (!since || String(w.updated) > since))));
    }
    if (method === "POST" && p === "/v1/work-orders") {
      const wo: Row = {
        url: "", id: id("WO"), number: seq, reference_number: `WO-${seq}`, status: body.status, unit: body.unit, shop: body.shop,
        priority: body.priority, repair_priority_class: body.repair_priority_class, description: body.description ?? "",
        scheduled_start: null, started: body.started ?? null, expected_completion: null, completed: null,
        cancellation_reason: "", created: now, updated: now, total: null,
      };
      f.workOrders.push(wo);
      if (body.vendor_location && raises) {
        f.purchaseOrders.push({
          url: "", id: id("PO"), number: seq, reference_number: `PO-${seq}`, type: "WORK_ORDER", status: "OPEN", shop: body.shop,
          vendor_location: body.vendor_location, payable_to: null, work_order: wo.id, description: "", payment_method: null,
          date_last_received: null, closed_on: null, canceled_on: null, cancellation_reason: "", invoices_count: 0,
          total_invoices: null, payments_count: 0, total_payments: null, total_items: null, created: now, updated: now,
        });
      }
      return answer(201, wo);
    }
    // GET `/v1/work-orders/{id}/` (the read side's measured form) or POST `/v1/work-orders/{id}/complete` (the spec's,
    // F#6): a POST to the slashed form falls through to the 404 below, so a regression back to it fails the tests.
    const one = method === "GET" ? /^\/v1\/work-orders\/([^/]+)\/$/.exec(p) : /^\/v1\/work-orders\/([^/]+)\/complete$/.exec(p);
    if (one) {
      const wo = f.workOrders.find((w) => w.id === one[1]);
      if (!wo) return answer(404, { detail: "No object with that id" });
      if (method === "GET") return answer(200, wo);
      if (wo.status !== "OPEN") return answer(400, { non_field_errors: { code: "invalid", message: "not open" } });
      Object.assign(wo, { status: "COMPLETED", completed: now, updated: now });
      return answer(200, wo);
    }
    if (method === "GET" && p === "/v1/jobs/") return answer(200, page(f.jobs.filter((j) => j.work_order === q.get("work_order"))));
    if (method === "POST" && p === "/v1/jobs") {
      const job: Row = {
        url: "", id: id("JB"), work_order: body.work_order, name: body.name, description: body.description ?? "", source: "MANUAL",
        component: body.component, reason_for_repair: null, complaint: null, pm_schedule: null, defect: null, issue: null,
        billable: false, items_count: 0, total: null, created: now, updated: now,
      };
      f.jobs.push(job);
      return answer(201, job);
    }
    if (method === "GET" && p === "/v1/purchase-orders/") {
      return answer(200, page(f.purchaseOrders.filter((o) => o.work_order === q.get("work_order") && (!q.get("type") || o.type === q.get("type")))));
    }
    if (method === "GET" && p === "/v1/purchase-order-invoices/") {
      return answer(200, page(f.invoices.filter((i) => i.purchase_order === q.get("purchase_order") && (!q.get("number") || i.number === q.get("number")))));
    }
    if (method === "POST" && p === "/v1/purchase-order-invoices") {
      const po = f.purchaseOrders.find((o) => o.id === body.purchase_order);
      const store = po?.vendor_location;
      const repeat = f.invoices.some((i) => i.number === body.number && f.purchaseOrders.find((o) => o.id === i.purchase_order)?.vendor_location === store);
      if (repeat) return answer(400, { number: { code: "duplicate", message: "Invoice number already used at this vendor location." } });
      const inv: Row = {
        url: "", id: id("IN"), purchase_order: body.purchase_order, type: "STANDARD", number: body.number, date: body.date,
        amount: body.amount, payable_to: null, payment_term: null, created: now, updated: now, attachments: [],
      };
      f.invoices.push(inv);
      return answer(201, inv);
    }
    // `POInvoiceAttachmentRequest`: one required multipart part `file`; answered 200 with the invoice. A body that is
    // not multipart, or has no `file` part, is the 400 the vendor would give.
    const att = /^\/v1\/purchase-order-invoices\/([^/]+)\/attachments$/.exec(p);
    if (att && method === "POST") {
      const row = f.invoices.find((i) => i.id === att[1]);
      if (!row) return answer(404, { detail: "No object with that id" });
      const file = body.file;
      if (!(file instanceof File)) return answer(400, { file: { code: "required", message: "No file was submitted." } });
      const list = row.attachments as Array<Record<string, unknown>>;
      list.push({ index: list.length, filename: file.name, content_type: file.type, url: "https://files.example/x" });
      return answer(200, row);
    }
    const inv = /^\/v1\/purchase-order-invoices\/([^/]+)\/$/.exec(p);
    if (inv && method === "GET") {
      const row = f.invoices.find((i) => i.id === inv[1]);
      return row ? answer(200, row) : answer(404, { detail: "No object with that id" });
    }
    if (method === "GET" && p === "/v1/issues/") return answer(200, page(f.issues.filter((i) => i.unit === q.get("unit"))));
    if (method === "POST" && p === "/v1/issues") {
      const issue: Row = {
        url: "", id: id("IS"), name: body.name, unit: body.unit, description: body.description ?? "", priority: body.priority,
        component: body.component, reason_for_repair: null, complaint: null, reported: now, status: "OPEN", reason_closed: "",
        created: now, updated: now,
      };
      f.issues.push(issue);
      return answer(201, issue);
    }
    return answer(404, { detail: `fake FleetPal has no route ${method} ${p}` });
  };

  const fetchImpl = (async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    f.calls.push(`${method} ${url.pathname}`);
    const key = `${method} ${url.pathname}`;
    const at = faults.findIndex((x) => key.startsWith(x.when));
    const fault = at >= 0 ? faults.splice(at, 1)[0] : undefined;
    if (fault?.kind === "status") return answer(fault.status, fault.body, fault.retryAfter ? { "retry-after": fault.retryAfter } : {});
    const body = readBody(init?.body);
    if (method !== "GET" && !(init?.body instanceof FormData)) f.bodies[key] = body;
    const res = route(method, url, body);
    if (fault?.kind === "timeout_after_write") throw new Error("socket hang up");
    return res;
  }) as unknown as typeof fetch;

  f.client = new FleetpalClient({ apiKey: "fp_test_key", baseUrl: "https://openapi.fleetpal.io", fetchImpl, sleep: async () => undefined });
  f.writer = writerOfClient(f.client);
  return f;
}

/** A JSON body as its object; a multipart one as `{ part: value }`, the way a form-data server sees it. */
function readBody(body: RequestInit["body"]): Record<string, unknown> {
  if (!body) return {};
  if (body instanceof FormData) return Object.fromEntries(body.entries());
  return JSON.parse(String(body)) as Record<string, unknown>;
}
