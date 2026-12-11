import type { Page } from "@playwright/test";
import type { RepairCanWaitIssueDto, RepairStoreSearchResponse, RepairWorkOrderDto, RepairWorkOrderListResponse, RepairWorkOrderRunResponse, ShopWorkOrderDto } from "@silvicom/shared";
import { ORIGIN } from "./stubApi";

/**
 * The Open work orders page with 360 repair work orders waiting for approval (REPAIR-WORKER-PLAN D-RW24, RW-W2),
 * stubbed. Lane W's own fixture: `stubApi.ts` is every spec's and is not edited for one page. Raw JSON, as
 * `/api/maintenance/…` answers, typed against the shared contracts so a shape that drifts fails the build rather
 * than the browser. Signed in as an admin, whose token the app only decodes — the admin holds every named
 * permission. Every write is recorded with its parsed body, so a spec asserts what the page SENT. Invented data.
 */
const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const exp = Math.floor(Date.now() / 1000) + 365 * 86400;
const ACCESS = `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url({ sub: "u-admin", email: "admin@e2e.test", org_id: "org-e2e", user_role: "admin", exp })}.e2e`;
const SESSION = {
  access_token: ACCESS, refresh_token: "e2e-refresh", token_type: "bearer", expires_in: 365 * 86400, expires_at: exp,
  user: { id: "u-admin", email: "admin@e2e.test", aud: "authenticated", app_metadata: { provider: "email" }, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" },
};

const order = (o: Partial<RepairWorkOrderDto> & Pick<RepairWorkOrderDto, "id">): RepairWorkOrderDto => ({
  status: "awaiting_approval",
  version: 2,
  unit: { kind: "truck", id: "00000000-0000-4000-8000-000000000702", number: "702" },
  workPlace: "vendor",
  vendorPlace: { fleetpalId: "loc-1", name: "Interstate Tire 14", vendorName: "Interstate Tire", city: "Joliet", state: "IL" },
  fleetpalVendorLocationId: "loc-1",
  jobLines: [{ componentFleetpalId: "cmp-1", description: "Replace left steer tire", amount: 412.5 }],
  estimate: 412.5,
  approvedAmount: null,
  bill: null,
  // FleetPal's three fields (D-RW33): set on the truck's order, so it can be approved.
  priority: "HIGH",
  repairPriorityClass: "EMERGENCY",
  started: "2026-12-07T13:30:00.000Z",
  source: "case",
  breakdownId: null,
  draftedBy: { kind: "run", name: null },
  approvedAt: null,
  approvedBy: null,
  fleetpalWorkOrderId: null,
  fleetpalRun: null,
  createdAt: "2026-12-07T14:10:00.000Z",
  updatedAt: "2026-12-07T14:10:00.000Z",
  ...o,
});

export const WAITING: RepairWorkOrderDto[] = [
  order({ id: "10000000-0000-4000-8000-000000000001" }),
  order({
    id: "10000000-0000-4000-8000-000000000002",
    unit: { kind: "trailer", id: "00000000-0000-4000-8000-000000005310", number: "5310" },
    vendorPlace: { fleetpalId: "loc-2", name: "Road Ready Trailer Repair", vendorName: "Road Ready", city: "Gary", state: "IN" },
    fleetpalVendorLocationId: "loc-2",
    jobLines: [
      { componentFleetpalId: "cmp-2", description: "Replace right rear marker lamp", amount: 64 },
      { componentFleetpalId: "cmp-3", description: "Re-seal roof seam, driver side", amount: 310 },
    ],
    estimate: null,
    approvedAmount: 300,
    bill: { invoiceNumber: "RR-88213", invoiceDate: "2026-12-05", amount: 374, sha256: "b".repeat(64), documentSourceId: "20000000-0000-4000-8000-000000000002" },
    // A bill proposed only the class; the approver still owes the priority and the start time.
    priority: null,
    repairPriorityClass: "NON_SCHEDULED",
    started: null,
    source: "bill",
  }),
  // Audit W#7: a worker's draft it could not finish — no place, one line without its part, no estimate.
  order({
    id: "10000000-0000-4000-8000-000000000004",
    status: "draft",
    version: 1,
    unit: { kind: "truck", id: "00000000-0000-4000-8000-000000000655", number: "655" },
    workPlace: null,
    vendorPlace: null,
    fleetpalVendorLocationId: null,
    jobLines: [
      { componentFleetpalId: null, description: "Replace brake chamber, axle 2 left", amount: null },
      { componentFleetpalId: "cmp-4", description: "Replace air line to chamber", amount: null },
    ],
    estimate: null,
    priority: null,
    repairPriorityClass: null,
    started: null,
    source: "bill",
  }),
  // D-RW66: approved, and the worker that opens it in FleetPal gave up — listed "Stuck — not in FleetPal".
  order({
    id: "10000000-0000-4000-8000-000000000005",
    status: "approved",
    unit: { kind: "truck", id: "00000000-0000-4000-8000-000000000731", number: "731" },
    jobLines: [{ componentFleetpalId: "cmp-5", description: "Replace turbo actuator", amount: 1840 }],
    estimate: 1840,
    approvedAmount: 1840,
    approvedBy: "E2E Admin",
    approvedAt: "2026-12-08T16:00:00.000Z",
    fleetpalRun: { runId: "70000000-0000-4000-8000-000000000005", state: "held", reason: "attempts_exhausted", updatedAt: "2026-12-08T16:20:00.000Z" },
  }),
  order({ id: "10000000-0000-4000-8000-000000000003", status: "approved", approvedAmount: 900, approvedBy: "E2E Admin", approvedAt: "2026-12-07T13:00:00.000Z" }),
];

const FLEETPAL_OPEN: ShopWorkOrderDto[] = [
  { id: "wo-1", referenceNumber: "WO-4471", unitNumber: "1204", vehicleId: null, trailerId: null, description: "PM service A, oil and filters", priority: "Normal", openedAt: "2026-12-03T15:00:00.000Z" },
  { id: "wo-2", referenceNumber: "WO-4475", unitNumber: "1188", vehicleId: null, trailerId: null, description: "Check engine light, DEF sensor", priority: "High", openedAt: "2026-12-06T12:00:00.000Z" },
] as ShopWorkOrderDto[];

/** The store picker's answer (W#7): what `GET …/stores?q=` returns for any search. */
const STORES: RepairStoreSearchResponse = {
  stores: [
    { fleetpalId: "loc-1", name: "Interstate Tire 14", vendorName: "Interstate Tire", city: "Joliet", state: "IL" },
    { fleetpalId: "loc-3", name: "Interstate Tire 22", vendorName: "Interstate Tire", city: "Bolingbrook", state: "IL" },
  ],
};

const step = (at: string, outcome: string) => ({
  id: at, kind: "act", outcome, holdReason: null, stepKey: "fleetpal.open_work_order", attempt: 1, mode: "on", principal: null, actionId: null, createdAt: at, detail: {}, worker: null,
});
/** The stuck order's run (D-RW66 (c)): three failed tries, then held. */
const RUN: RepairWorkOrderRunResponse = {
  timeline: {
    run: { id: "70000000-0000-4000-8000-000000000005", playbookKey: "repair_work_orders", playbookVersion: 1, state: "held", outcome: null, reason: "attempts_exhausted", dueAt: "2026-12-08T16:00:00.000Z", createdAt: "2026-12-08T16:00:00.000Z", endedAt: "2026-12-08T16:20:00.000Z" },
    steps: [step("2026-12-08T16:00:00.000Z", "error"), step("2026-12-08T16:05:00.000Z", "error"), step("2026-12-08T16:15:00.000Z", "error")],
    truncated: false,
  },
  holdLabels: { awaiting_approval: "Waiting for someone to approve it" },
} as unknown as RepairWorkOrderRunResponse;

/** "Can wait — FleetPal issue" (D-RW56): one proposed issue on a trailer. */
const CAN_WAIT: RepairCanWaitIssueDto[] = [
  {
    breakdownId: "80000000-0000-4000-8000-000000000001",
    version: 5,
    unit: { kind: "trailer", id: "t-5322", number: "5322" },
    name: "Left side marker lamp out",
    description: "Driver reports the left side marker lamp is out after the pre-trip. Trailer is loaded and rolling; fix at the next shop visit.",
    priority: "LOW",
    component: "034-001-002",
    proposedAt: "2026-12-10T14:00:00.000Z",
  },
];

/** The part picker's answer (W#6): what lane F's `GET /api/maintenance/fleetpal/components?q=` returns for any search. */
const COMPONENTS = {
  connected: true,
  components: [
    { id: "cmp-13-1-5", code: "013-001-005", description: "Chamber, brake", level: 3 },
    { id: "cmp-13-1-6", code: "013-001-006", description: "Chamber, brake, spring", level: 3 },
  ],
};

export interface RepairCall { method: string; path: string; body: unknown }

/** Signs in and answers every request the Shop page and the shell make. */
export async function stubRepairWorkOrders(page: Page, opts: { orders?: RepairWorkOrderDto[]; issues?: RepairCanWaitIssueDto[] } = {}): Promise<{ calls: RepairCall[]; unstubbed: string[] }> {
  const calls: RepairCall[] = [];
  const unstubbed: string[] = [];
  const list: RepairWorkOrderListResponse = { orders: opts.orders ?? WAITING };
  await page.addInitScript((s) => localStorage.setItem("sb-example-auth-token", s), JSON.stringify(SESSION));
  await page.route("**/*", (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === ORIGIN && !url.pathname.startsWith("/api/")) return route.continue();
    if (url.pathname.startsWith("/api/maintenance/repair-work-orders")) {
      if (req.method() !== "GET") {
        calls.push({ method: req.method(), path: url.pathname, body: req.postDataJSON() ?? null });
        if (url.pathname.includes("/can-wait/")) return route.fulfill({ json: { id: url.pathname.split("/")[5], version: 6 } });
        const id = url.pathname.split("/")[4]!;
        const end = url.pathname.split("/").at(-1);
        const status = end === "approve" ? "approved" : end === "reject" ? "rejected" : end === "cancel" ? "cancelled" : "awaiting_approval";
        return route.fulfill({ json: { id, status, version: 3 } });
      }
      if (url.pathname.endsWith("/can-wait")) return route.fulfill({ json: { issues: opts.issues ?? CAN_WAIT } });
      if (url.pathname.endsWith("/stores")) return route.fulfill({ json: STORES });
      if (url.pathname.endsWith("/run")) return route.fulfill({ json: RUN });
      return route.fulfill({ json: list });
    }
    if (url.pathname === "/api/maintenance/fleetpal/components") return route.fulfill({ json: COMPONENTS });
    if (url.pathname === "/api/maintenance/work-orders") return route.fulfill({ json: { data: FLEETPAL_OPEN } });
    if (url.pathname === "/api/me") return route.fulfill({ json: { fullName: "E2E Admin", surfaces: {}, permissions: null } });
    if (url.pathname === "/rest/v1/org_modules") return route.fulfill({ json: ["maintenance", "dispatch"].map((module_key) => ({ module_key, enabled: true, config: {} })) });
    if (url.origin === ORIGIN || url.pathname.startsWith("/rest/v1/")) return route.fulfill({ json: [] });
    unstubbed.push(url.href);
    return route.abort();
  });
  return { calls, unstubbed };
}
