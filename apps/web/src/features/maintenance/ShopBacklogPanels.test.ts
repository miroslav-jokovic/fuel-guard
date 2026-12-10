import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory, createRouter } from "vue-router";
import { createPinia, setActivePinia } from "pinia";
import { computed, ref } from "vue";
import { shopAnnualDueToQuery, type AnnualDueDto, type ShopDefectDto, type ShopWorkOrderDto } from "@silvicom/shared";
import { ROUTE_TABLE } from "@/router/table";

/**
 * Open work orders and open defects (FLEET-MANAGER-HOME-PLAN Q-FM6 (a)) — the lists behind the Shop
 * card's figures. What they can get wrong that the card's test would not see:
 *
 *   1. **The toolbar count is not the whole list.** The card says 24 and links here; the toolbar must
 *      say 24 too, past the first page of twenty.
 *   2. **The day is the server's, not the carrier's.** An order opened at 03:00 UTC was opened the
 *      evening before in Chicago, and "Open for" counts from that day — the definition the card's
 *      "oldest open N days" uses.
 *   3. **A row with no unit vanishes or reads as a unit.** FleetPal's mapping can be unmatched; the
 *      row stays and the unit reads as a dash.
 */

const orders = ref<ShopWorkOrderDto[]>([]);
const defects = ref<ShopDefectDto[]>([]);
const annual = ref<AnnualDueDto[]>([]);
vi.mock("@/features/maintenance/useShopBacklog", async () => {
  const { ref: r } = await import("vue");
  const q = (data: unknown) => ({ data, isLoading: r(false), isError: r(false), refetch: vi.fn() });
  return { useOpenWorkOrdersQuery: () => q(orders), useUnresolvedDefectsQuery: () => q(defects), useAnnualDueQuery: () => q(annual) };
});
vi.mock("@/composables/useWorkOrder", async () => {
  const { ref: r } = await import("vue");
  const q = () => ({ data: r(null), isLoading: r(false), isError: r(false), isPending: r(false), isFetching: r(false), refetch: vi.fn() });
  return { useWorkOrderDetailQuery: q, useWorkOrderFilesQuery: q, workOrderFilePath: () => "" };
});
// RW-W2: the tab's "Waiting for approval" section reads 360's own orders; none wait here, so it stays hidden.
vi.mock("@/features/maintenance/useRepairWorkOrders", async () => {
  const { ref: r } = await import("vue");
  const none = () => ({ data: r([]), isLoading: r(false), isError: r(false), refetch: vi.fn() });
  return { useRepairWorkOrdersQuery: none, useRepairCanWaitQuery: none };
});
vi.mock("@/composables/useOrgTimezone", () => ({
  useOrgTimezone: () => ({ zone: computed(() => "America/Chicago"), isResolved: computed(() => true) }),
}));
vi.mock("@/stores/session", () => ({ useSessionStore: () => ({ can: () => true, canView: () => true }) }));

const WorkOrdersPage = (await import("@/features/maintenance/ShopWorkOrdersPanel.vue")).default;
const DefectsPage = (await import("@/features/maintenance/ShopDefectsPanel.vue")).default;
const AnnualDuePanel = (await import("@/features/maintenance/ShopAnnualDuePanel.vue")).default;

async function page(component: unknown, url: string) {
  const router = createRouter({ history: createMemoryHistory(), routes: [...ROUTE_TABLE] });
  await router.push(url);
  await router.isReady();
  const w = mount(component as never, { global: { plugins: [router] } });
  await flushPromises();
  return w;
}

const order = (o: Partial<ShopWorkOrderDto> = {}): ShopWorkOrderDto => ({
  id: "w1", referenceNumber: "WO-1001", unitNumber: "654", vehicleId: null, trailerId: null, description: "Brake chamber leaking", priority: "HIGH",
  openedAt: "2026-06-24T15:12:00+00:00", ...o,
});
const defect = (o: Partial<ShopDefectDto> = {}): ShopDefectDto => ({
  id: "d1", unitNumber: "654", vehicleId: null, trailerId: null, name: "Air leak", description: "Left rear", driverComment: "Hissing at the glad hand",
  detectedAt: "2026-10-10T14:00:00+00:00", ...o,
});

beforeEach(() => {
  setActivePinia(createPinia());
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-12T17:00:00.000Z")); // noon in Chicago
  orders.value = [];
  defects.value = [];
  annual.value = [];
});
afterEach(() => vi.useRealTimers());

// jsdom has no `matchMedia`, so DataTable would render its phone cards, and a card shows only its
// three marked facts (DESIGN-SYSTEM-CONTRACT.md §9 rule 3). These read the columns, which is a table's
// question, so the viewport is a desktop one.
Object.defineProperty(window, "matchMedia", {
  writable: true,
  configurable: true,
  value: (media: string) => ({
    matches: true, media, onchange: null, addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

describe("open work orders", () => {
  it("counts the whole list in the toolbar, past the first page", async () => {
    orders.value = Array.from({ length: 24 }, (_, i) => order({ id: `w${i}`, referenceNumber: `WO-${1000 + i}` }));
    const w = await page(WorkOrdersPage, "/shop/work-orders");
    expect(w.text()).toContain("24 open work orders");
    expect(w.text()).toContain("Showing 1–20 of 24");
  });

  it("dates the order on the carrier's calendar and counts the days open from it", async () => {
    // 03:00 UTC on 10-11 is 22:00 on 10-10 in Chicago: opened 10/10, two days before noon on 10-12.
    orders.value = [order({ openedAt: "2026-10-11T03:00:00+00:00" })];
    const w = await page(WorkOrdersPage, "/shop/work-orders");
    expect(w.text()).toContain("10/10/2026");
    expect(w.text()).toContain("2 days");
  });

  it("keeps an order on a unit nobody has linked, with a dash for the unit", async () => {
    orders.value = [order({ unitNumber: null, referenceNumber: "WO-77" })];
    const w = await page(WorkOrdersPage, "/shop/work-orders");
    expect(w.text()).toContain("WO-77");
    expect(w.text()).toContain("1 open work order");
  });

  it("says nothing is in progress when FleetPal has nothing open", async () => {
    expect((await page(WorkOrdersPage, "/shop/work-orders")).text()).toContain("No open work orders.");
  });

  it("opens an order in full from its row, and keeps which one in the URL (F14)", async () => {
    orders.value = [order()];
    const router = createRouter({ history: createMemoryHistory(), routes: [...ROUTE_TABLE] });
    await router.push("/shop/work-orders");
    await router.isReady();
    const w = mount(WorkOrdersPage as never, { global: { plugins: [router] } });
    await flushPromises();
    await w.find("tbody button").trigger("click"); // the reference number, an AppButton
    await flushPromises();
    expect(router.currentRoute.value.query.wo).toBe("w1");
  });

  it("finds an order by unit from a pasted search", async () => {
    orders.value = [order(), order({ id: "w2", referenceNumber: "WO-2002", unitNumber: "711" })];
    const w = await page(WorkOrdersPage, "/shop/work-orders?search=711");
    expect(w.text()).toContain("WO-2002");
    expect(w.text()).not.toContain("WO-1001");
  });
});

describe("open defects", () => {
  it("lists every open defect with the driver's own words", async () => {
    defects.value = [defect(), defect({ id: "d2", unitNumber: "711", name: "Cracked mirror", driverComment: null })];
    const w = await page(DefectsPage, "/shop/defects");
    expect(w.text()).toContain("2 open defects");
    expect(w.text()).toContain("Hissing at the glad hand");
    expect(w.text()).toContain("Cracked mirror");
    expect(w.text()).toContain("2 days");
  });

  it("shows no severity, because FleetPal sends none", async () => {
    defects.value = [defect()];
    expect((await page(DefectsPage, "/shop/defects")).text()).not.toMatch(/severity/i);
  });
});

describe("annual inspections due", () => {
  it("narrows to the kind a link built by its contract names: Ask AI's 'truck' is the page's tractor (F21 R4b)", async () => {
    annual.value = [
      { subjectType: "tractor", unitId: "v1", unitNumber: "819", expiresOn: "2026-10-20", daysRemaining: 8 },
      { subjectType: "trailer", unitId: "t1", unitNumber: "5301", expiresOn: "2026-10-01", daysRemaining: -11 },
    ] as AnnualDueDto[];
    const q = new URLSearchParams(shopAnnualDueToQuery({ kind: "truck" })).toString();
    const w = await page(AnnualDuePanel, `/shop?${q}`);
    expect(w.text()).toContain("819");
    expect(w.text()).not.toContain("5301");
  });
});
