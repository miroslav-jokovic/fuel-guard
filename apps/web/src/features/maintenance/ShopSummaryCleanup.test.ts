import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory, createRouter } from "vue-router";
import { createPinia, setActivePinia } from "pinia";
import { computed, ref } from "vue";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import type { CoverageMonth, FleetpalCleanupDto, RollupAnswer, ShopDefectDto, ShopWorkOrderDto, UnitAttentionDto } from "@silvicom/shared";

/**
 * The Shop's Summary and FleetPal cleanup tabs (audit of 2026-11-28). What they could get wrong:
 *
 *   1. **A summary figure that is not its list's.** Every count must be the length of the list its card
 *      opens, and every card must open that list.
 *   2. **A money total without its McLeod share (D-FP4).** The spend cards are the newest two swept
 *      months, each with "at least X% … found in McLeod", and the unswept month is named, not shown.
 *   3. **A card for a list this reader cannot open (SP5).** Closed screens draw no card.
 *   4. **Cleanup rows that say nothing to do.** Each row names its problem and the fix in FleetPal,
 *      and the problem filter narrows the one table.
 */

const defects = ref<ShopDefectDto[] | undefined>([]);
const orders = ref<ShopWorkOrderDto[] | undefined>([]);
const cleanup = ref<FleetpalCleanupDto[] | undefined>([]);
const attention = ref<UnitAttentionDto[] | undefined>([]);
/** Lists whose read fails in this test. */
const failing = vi.hoisted(() => new Set<string>());
vi.mock("@/features/maintenance/useShopBacklog", async () => {
  const { ref: r } = await import("vue");
  const q = (data: unknown, name = "") => ({ data, isLoading: r(false), isError: r(failing.has(name)), refetch: vi.fn() });
  return {
    useOpenWorkOrdersQuery: () => q(orders),
    useUnresolvedDefectsQuery: () => q(defects, "defects"),
    useAnnualDueQuery: () => q(r([])),
    useFleetpalCleanupQuery: () => q(cleanup),
  };
});
vi.mock("@/features/maintenance/useUnitShop", async () => {
  const { ref: r } = await import("vue");
  return { useUnitsAttentionQuery: () => ({ data: attention, isLoading: r(false), isError: r(false) }) };
});
const closed = new Set<string>();
vi.mock("@/composables/useOpens", () => ({ useOpens: () => (to: string) => !closed.has(to) }));
vi.mock("@/composables/useWorkOrder", async () => {
  const { ref: r } = await import("vue");
  const q = () => ({ data: r(null), isLoading: r(false), isError: r(false), isPending: r(false), isFetching: r(false), refetch: vi.fn() });
  return { useWorkOrderDetailQuery: q, useWorkOrderFilesQuery: q, workOrderFilePath: () => "" };
});
vi.mock("@/composables/useOrgTimezone", () => ({
  useOrgTimezone: () => ({ zone: computed(() => "America/Chicago"), isResolved: computed(() => true) }),
}));
vi.mock("@/stores/session", () => ({ useSessionStore: () => ({ can: () => true, canView: () => true }) }));
vi.mock("@vueuse/core", async (orig) => ({ ...((await orig()) as object), useMediaQuery: () => ref(true) }));

const cov = (month: string, ratio: number | null): CoverageMonth => ({
  month, fleetpalInvoiced: 0, glMaintenance: ratio === null ? null : 1, confirmedInLedger: 0, ratioLowerBound: ratio,
  matchedExactlyOne: 0, matchedSeveral: 0, matchedNone: 0, amountDiffers: 0,
});
const money = (operational: number | null, repairs = 1) => ({ operational, external: operational, repairs, unpriced: 0 });
const ANSWER: RollupAnswer = {
  buckets: [
    { key: "2026-09", from: "2026-09-01", to: "2026-10-01", months: ["2026-09"], fleet: money(227_000, 400),
      byKind: { tractor: money(1), trailer: money(1), unmatched: money(null, 0) } },
    { key: "2026-10", from: "2026-10-01", to: "2026-11-01", months: ["2026-10"], fleet: money(246_000, 450),
      byKind: { tractor: money(1), trailer: money(1), unmatched: money(null, 0) } },
  ],
  units: [
    { fleetpalUnitIds: ["u1"], kind: "tractor", label: "777", vehicleId: "veh-777", trailerId: null, total: money(9_000, 4), buckets: {}, miles: 20_000, costPerMile: 0.45 },
    { fleetpalUnitIds: ["u2"], kind: "trailer", label: "T9", vehicleId: null, trailerId: "tr-9", total: money(4_000, 2), buckets: {}, miles: null, costPerMile: null },
  ],
  unitTotal: 2,
  coverage: [cov("2026-09", 0.6), cov("2026-10", 0.58)],
  unmatchedUnits: 2,
};
const api = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock("@/lib/api", () => ({
  apiFetch: vi.fn(async (path: string) => {
    api.calls.push(path);
    if (path.startsWith("/api/maintenance/fleetpal/coverage")) {
      return { ok: true, data: { months: [cov("2026-09", 0.6), cov("2026-10", 0.58), cov("2026-11", null)] } };
    }
    return { ok: true, data: ANSWER };
  }),
}));

const Summary = (await import("./ShopSummaryPanel.vue")).default;
const Cleanup = (await import("./ShopCleanupPanel.vue")).default;

async function mountAt(component: unknown, url: string) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/shop", component: { template: "<div />" } },
      { path: "/shop/units", component: { template: "<div />" } },
      { path: "/shop/units/:kind/:id", component: { template: "<div />" } },
    ],
  });
  await router.push(url);
  await router.isReady();
  const props = component === Summary ? { roadsideDue: 0, roadsideLoading: false, roadsideError: false } : {};
  const w = mount(component as never, { props: props as never, global: { plugins: [router, createPinia(), [VueQueryPlugin, { queryClient: new QueryClient() }]] } });
  await flushPromises();
  await flushPromises();
  return w;
}
const cardFor = (w: Awaited<ReturnType<typeof mountAt>>, label: string) => w.findAll("a").find((a) => a.text().includes(label));

beforeEach(() => {
  setActivePinia(createPinia());
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-28T18:00:00.000Z"));
  defects.value = [];
  orders.value = [];
  cleanup.value = [];
  attention.value = [];
  closed.clear();
  failing.clear();
  api.calls.length = 0;
});
afterEach(() => vi.useRealTimers());

describe("the Summary tab", () => {
  it("counts each list and opens it", async () => {
    defects.value = [{ id: "d1" } as ShopDefectDto, { id: "d2" } as ShopDefectDto];
    orders.value = [{ id: "w1" } as ShopWorkOrderDto];
    cleanup.value = [{ workOrderId: "w1", problem: "not_closed" } as FleetpalCleanupDto];
    attention.value = [
      { kind: "tractor", unitId: "a", unitNumber: "1", reasons: [{ kind: "pm", name: "A", pmKind: "miles" as never, verdict: "overdue", dueOn: null, milesLeft: null }] },
      { kind: "tractor", unitId: "b", unitNumber: "2", reasons: [{ kind: "pm", name: "A", pmKind: "miles" as never, verdict: "due", dueOn: null, milesLeft: null }] },
    ];
    const w = await mountAt(Summary, "/shop");
    expect(cardFor(w, "Open defects")!.attributes("href")).toBe("/shop?tab=defects");
    expect(cardFor(w, "Open defects")!.text()).toContain("2");
    expect(cardFor(w, "Open work orders")!.text()).toContain("1");
    expect(cardFor(w, "Service due")!.text()).toContain("2");
    expect(cardFor(w, "Service due")!.text()).toContain("1 truck or trailer overdue");
    expect(cardFor(w, "Service due")!.attributes("href")).toBe("/shop/units");
    expect(cardFor(w, "FleetPal records to finish")!.attributes("href")).toBe("/shop?tab=cleanup");
  });

  it("⚠ shows the newest two swept months, each with its McLeod share, and names the month still waiting (D-FP4)", async () => {
    const w = await mountAt(Summary, "/shop");
    const rollup = new URLSearchParams(api.calls.find((c) => c.startsWith("/api/maintenance/fleetpal/rollup"))!.split("?")[1]);
    expect([rollup.get("from"), rollup.get("to"), rollup.get("bucket")]).toEqual(["2026-09-01", "2026-11-01", "month"]);
    const text = w.text();
    expect(text).toContain("Repair cost, October 2026");
    expect(text).toContain("$246,000");
    expect(text).toContain("at least 58% of the bills found in McLeod");
    expect(text).toContain("Repair cost, September 2026");
    expect(text).toContain("at least 60%");
    expect(w.find('[data-test="summary-spend-waiting"]').text()).toContain("November 2026");
  });

  it("lists the costliest units with a truck's cost per mile, and a trailer's as a dash", async () => {
    const w = await mountAt(Summary, "/shop");
    const table = w.find('[aria-label="Costliest trucks and trailers"]');
    expect(table.text()).toContain("$0.45");
    expect(table.find('a[href="/shop/units/tractor/veh-777"]').exists()).toBe(true);
    expect(table.text()).toContain("—");
  });

  it("says a failed read on its card, never a dash that reads like none", async () => {
    defects.value = undefined;
    failing.add("defects");
    const w = await mountAt(Summary, "/shop");
    expect(w.text()).toContain("Could not load");
  });

  it("draws no card or spend for a list this reader cannot open (SP5)", async () => {
    closed.add("/shop/defects");
    closed.add("/shop/repair-cost");
    const w = await mountAt(Summary, "/shop");
    expect(cardFor(w, "Open defects")).toBeUndefined();
    expect(w.text()).not.toContain("What repairs cost");
    expect(api.calls.some((c) => c.includes("/fleetpal/rollup"))).toBe(false);
  });
});

describe("the FleetPal cleanup tab", () => {
  const row = (o: Partial<FleetpalCleanupDto>): FleetpalCleanupDto => ({
    workOrderId: "w1", problem: "not_closed", referenceNumber: "WO-1", unitNumber: "777", vehicleId: null, trailerId: null,
    description: "Brakes", status: "COMPLETED", since: "2026-11-10T15:00:00Z", ...o,
  });

  it("says what is wrong and what to do in FleetPal, with how long it has waited", async () => {
    cleanup.value = [row({}), row({ workOrderId: "w2", referenceNumber: "WO-2", problem: "no_description", description: null })];
    const w = await mountAt(Cleanup, "/shop?tab=cleanup");
    const text = w.text();
    expect(text).toContain("Done, not closed");
    expect(text).toContain("Close the work order in FleetPal.");
    expect(text).toContain("No description");
    expect(text).toContain("18 days");
    expect(text).toContain("2 records to finish");
  });

  it("narrows the one table by problem", async () => {
    cleanup.value = [row({}), row({ workOrderId: "w2", referenceNumber: "WO-2", problem: "no_description" })];
    const w = await mountAt(Cleanup, "/shop?tab=cleanup&problem=no_description");
    expect(w.text()).toContain("WO-2");
    expect(w.text()).not.toContain("WO-1");
    expect(w.findAll("table")).toHaveLength(1);
  });
});
