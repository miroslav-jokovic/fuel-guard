import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory, createRouter } from "vue-router";
import { createPinia, setActivePinia } from "pinia";
import { computed, ref, type Ref } from "vue";
import { roadsideInspectionsToQuery, type RoadsideFeed, type RoadsideInspectionDto, type RoadsideInspectionWorkDto } from "@silvicom/shared";
import { ROUTE_TABLE } from "@/router/table";

/**
 * Roadside inspections (INSPECTION-CHALLENGE-PLAN §6's first slice; FLEET-MANAGER-HOME-PLAN Q-FM7 (a))
 * — the list behind the Roadside card. What it can get wrong that the card's test would not see:
 *
 *   1. **The window is cut on the wrong calendar.** The card's "last 90 days" was cut by the server on
 *      the org's day; the page must ask for the same first day, or its count is not the card's.
 *   2. **The OOS filter is a different predicate.** `?oos=vehicle` must keep exactly the inspections
 *      the server counted, an inspection with both a vehicle and a hazmat order included.
 *   3. **An unmatched unit drops out or reads as ours** (D-IC7).
 *   4. **The toolbar count is a page's, not the list's.**
 */

const inspections = ref<RoadsideInspectionDto[]>([]);
const FEED = { fetchedAt: "2026-10-13T14:17:00Z", sourceUpdatedAt: "2026-10-13T03:02:00Z", state: "fresh" as RoadsideFeed["state"] };
const summary = ref<{ feed: typeof FEED } | undefined>({ feed: FEED });
/** The range each read was asked for: `{ from, to }`, each end null when open. */
const askedFrom = ref<{ from: string | null; to: string | null } | undefined>(undefined);
const work = ref<RoadsideInspectionWorkDto[] | undefined>([]);
const workFrom = ref<{ from: string | null; to: string | null } | undefined>(undefined);
vi.mock("@/features/roadside/useRoadsideInspections", async () => {
  const { ref: r, watchEffect } = await import("vue");
  return {
    useRoadsideInspectionsQuery: (range: Ref<{ from: string | null; to: string | null }>) => {
      watchEffect(() => (askedFrom.value = { ...range.value }));
      return { data: inspections, isLoading: r(false), isError: r(false), refetch: vi.fn() };
    },
    useRoadsideFeedQuery: () => ({ data: computed(() => summary.value?.feed) }),
    useUploadReportTo: () => ({ mutateAsync: vi.fn() }),
    useRoadsideWorkQuery: (range: Ref<{ from: string | null; to: string | null }>) => {
      watchEffect(() => (workFrom.value = { ...range.value }));
      return { data: work, isLoading: r(false), isError: r(false), refetch: vi.fn() };
    },
  };
});
vi.mock("@/composables/useOrgTimezone", () => ({
  useOrgTimezone: () => ({ zone: computed(() => "America/Los_Angeles"), isResolved: computed(() => true) }),
}));
// The Units filter's menu: trucks, then trailers.
vi.mock("@/composables/useRosterOptions", () => ({
  useUnitOptions: () => computed(() => [{ value: "v848", label: "848" }, { value: "v1848", label: "1848" }, { value: "t848", label: "Trailer 848" }]),
}));
let canManageSafety = true;
vi.mock("@/stores/session", () => ({ useSessionStore: () => ({ can: () => canManageSafety, canView: () => true }) }));
// jsdom has no `matchMedia`, so DataTable draws its narrow cards unless a test asks for the desktop table.
const wide = ref(false);
vi.mock("@vueuse/core", async (orig) => ({ ...((await orig()) as Record<string, unknown>), useMediaQuery: () => wide }));

const RoadsideInspectionsPage = (await import("@/pages/RoadsideInspectionsPage.vue")).default;

async function page(url: string) {
  const router = createRouter({ history: createMemoryHistory(), routes: [...ROUTE_TABLE] });
  await router.push(url);
  await router.isReady();
  const w = mount(RoadsideInspectionsPage as never, { global: { plugins: [router] } });
  await flushPromises();
  return w;
}

const insp = (id: string, oos: [number, number, number] = [0, 0, 0], o: Partial<RoadsideInspectionDto> = {}): RoadsideInspectionDto => ({
  id, reportNumber: `IL${id}`, reportState: "IL", inspectionDate: "2026-10-09", level: 2, locationDesc: "I-55 MM 210",
  hazmatPlacardRequired: false, violations: 1, driverOos: oos[0], vehicleOos: oos[1], hazmatOos: oos[2],
  units: [{ seq: 1, kind: "tractor", companyNumber: "701", plate: "P1", plateState: "IL", matched: true }], ...o,
});

beforeEach(() => {
  setActivePinia(createPinia());
  vi.useFakeTimers({ toFake: ["Date"] });
  // 2026-10-12 in Los Angeles (the org), already 2026-10-13 in Chicago and UTC.
  vi.setSystemTime(new Date("2026-10-13T06:30:00.000Z"));
  inspections.value = [];
  askedFrom.value = undefined;
  work.value = [];
  workFrom.value = undefined;
  canManageSafety = true;
  wide.value = false;
  summary.value = { feed: FEED };
});
afterEach(() => vi.useRealTimers());

describe("roadside inspections", () => {
  it("asks for the card's own days when it arrives with them, and for the whole record by default (IC16)", async () => {
    await page("/roadside-inspections?view=all&from=2026-09-12&to=2026-10-12");
    expect(askedFrom.value).toEqual({ from: "2026-09-12", to: "2026-10-12" });
    await page("/roadside-inspections?view=all");
    expect(askedFrom.value).toEqual({ from: null, to: null });
    // A day that is not one is no day: the whole record, not a 400.
    await page("/roadside-inspections?view=all&from=garbage");
    expect(askedFrom.value).toEqual({ from: null, to: null });
  });

  it("filters OOS by the server's predicate — an inspection with two kinds is in both", async () => {
    inspections.value = [insp("1", [0, 1, 1]), insp("2", [1, 0, 0]), insp("3"), insp("4", [0, 2, 0])];
    const vehicle = await page("/roadside-inspections?view=all&from=2026-07-15&to=2026-10-12&oos=vehicle");
    expect(vehicle.text()).toContain("2 roadside inspections");
    expect(vehicle.text()).toContain("IL1");
    expect(vehicle.text()).toContain("IL4");
    const hazmat = await page("/roadside-inspections?view=all&from=2026-07-15&to=2026-10-12&oos=hazmat");
    expect(hazmat.text()).toContain("1 roadside inspection");
    expect(hazmat.findAll("[data-test='oos']").map((c) => c.text())).toEqual(["Vehicle · Hazmat"]);
  });

  it("narrows to one of our units by its roster id, so truck 848 is neither 1848 nor trailer 848 (Q-SB5)", async () => {
    const unit = (companyNumber: string, ids: { vehicleId?: string; trailerId?: string }, kind: "tractor" | "trailer" = "tractor") =>
      ({ seq: 1, kind, companyNumber, plate: null, plateState: null, matched: true, vehicleId: ids.vehicleId ?? null, trailerId: ids.trailerId ?? null });
    inspections.value = [
      insp("1", [0, 0, 0], { units: [unit("848", { vehicleId: "v848" })] }),
      insp("2", [0, 0, 0], { units: [unit("1848", { vehicleId: "v1848" })] }),
      insp("3", [0, 0, 0], { units: [unit("848", { trailerId: "t848" }, "trailer")] }),
      // Printed 848 but not tied to our roster (D-IC7): nobody's as far as anybody knows.
      insp("4", [0, 0, 0], { units: [{ ...unit("848", {}), matched: false }] }),
    ];
    const w = await page(`/roadside-inspections?${new URLSearchParams(roadsideInspectionsToQuery({ unitIds: ["v848"] }))}`);
    expect(w.text()).toContain("1 roadside inspection");
    expect(w.text()).toContain("IL1");
    const trailer = await page(`/roadside-inspections?${new URLSearchParams(roadsideInspectionsToQuery({ unitIds: ["t848"] }))}`);
    expect(trailer.text()).toContain("1 roadside inspection");
    expect(trailer.text()).toContain("IL3");
  });

  it("shows an unmatched unit as the officer wrote it, marked, never dropped (D-IC7)", async () => {
    inspections.value = [
      insp("1", [0, 0, 0], {
        units: [
          { seq: 1, kind: "tractor", companyNumber: "701", plate: null, plateState: null, matched: true },
          { seq: 2, kind: "trailer", companyNumber: null, plate: "T998", plateState: "WI", matched: false },
        ],
      }),
    ];
    const w = await page("/roadside-inspections?view=all");
    expect(w.findAll("[data-test='unit']").map((u) => u.text())).toEqual(["701", "T998 (WI) · not matched"]);
  });

  it("counts the whole list in the toolbar, past the first page", async () => {
    inspections.value = Array.from({ length: 111 }, (_, i) => insp(String(i)));
    const w = await page("/roadside-inspections?view=all&from=2026-07-15&to=2026-10-12");
    expect(w.text()).toContain("111 roadside inspections");
    expect(w.text()).toContain("Showing 1–25 of 111");
  });
});

describe("opening a row", () => {
  async function list() {
    inspections.value = [insp("abc")];
    const router = createRouter({ history: createMemoryHistory(), routes: [...ROUTE_TABLE] });
    await router.push("/roadside-inspections?view=all&from=2026-07-15&to=2026-10-12");
    await router.isReady();
    const w = mount(RoadsideInspectionsPage as never, { global: { plugins: [router] } });
    await flushPromises();
    return { w, router };
  }

  it("links the report number to the inspection's page, on a phone's cards as on the desktop table", async () => {
    const { w } = await list();
    expect(w.get("a[href='/roadside-inspections/abc']").text()).toBe("ILabc");
    expect(w.text()).toContain("2 · Walk-Around");
  });

  it("opens the inspection's page from anywhere on the desktop row", async () => {
    wide.value = true;
    const { w, router } = await list();
    await w.get("tbody tr td:nth-child(5)").trigger("click");
    // The route's component is a lazy import, so the navigation settles after it loads.
    // The click loads the inspection page's module for the first time in this file — measured 0.8–1.3 s under
    // a full local run, past `waitFor`'s 1 s default — so the wait is for the import, not for the logic.
    await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe("/roadside-inspections/abc"), { timeout: 5000 });
  });
});

describe("how current the record is (IC1c)", () => {
  it("says it quietly when fresh, and as a caution above the list when the fetch has stopped", async () => {
    const fresh = await page("/roadside-inspections?view=all");
    expect(fresh.get("[data-test='feed']").text()).toMatch(/^FMCSA's record as of/);
    expect(fresh.get("[data-test='feed']").element.tagName).toBe("P");

    summary.value = { feed: { ...FEED, state: "fmcsa_late" } };
    const late = await page("/roadside-inspections?view=all");
    expect(late.get("[data-test='feed']").text()).toContain("FMCSA has not published since");
    expect(late.get("[data-test='feed']").element.tagName).not.toBe("P");
  });
});

/**
 * Needs action (Q-IC17): the inspections with a step open, most urgent first, with the Next step, Driver and
 * CSA points columns — every figure the server's `roadsideNextSteps`, never worked out here.
 */
describe("needs action", () => {
  const line = (id: string, o: Partial<RoadsideInspectionWorkDto> = {}): RoadsideInspectionWorkDto => ({
    id, driver: null, open: { total: 0, byOwner: { safety: 0, maintenance: 0 } }, next: null, points: 0, awaitsReport: false, categories: [], ...o,
  });
  const open = (title: string, clock: { overdue: boolean; days: number } | null, dueOn: string | null = null) => ({
    open: { total: 1, byOwner: { safety: 0, maintenance: 1 } },
    next: { title, owner: "maintenance" as const, dueOn, clock },
  });

  it("opens on the inspections with a step open, the most overdue first, and asks for the same window as the list", async () => {
    wide.value = true;
    inspections.value = [insp("a"), insp("b"), insp("c"), insp("d")];
    work.value = [
      line("a", open("Truck 1: name the repair", { overdue: false, days: 5 }, "2026-10-17")),
      line("b"),
      // Nine days overdue outranks five days left — sorting on the day count alone would not.
      line("c", open("Truck 2: name the repair", { overdue: true, days: 9 }, "2026-10-03")),
      line("d", { open: { total: 1, byOwner: { safety: 1, maintenance: 0 } }, next: { title: "Say who was driving", owner: "safety", dueOn: null, clock: null } }),
    ];
    const w = await page("/roadside-inspections?from=2026-07-15&to=2026-10-12");
    expect(workFrom.value).toEqual(askedFrom.value);
    expect(w.findAll("[data-test='next-step']").map((n) => n.text())).toEqual([
      "Truck 2: name the repair Maintenance",
      "Truck 1: name the repair Maintenance",
      "Say who was driving Safety",
    ]);
    expect(w.text()).toContain("9 days overdue");
    expect(w.text()).toContain("Due 10/17/2026 · 5 days left");
    expect(w.get("[role='tab'][aria-selected='true']").text()).toContain("Needs action");
    expect(w.get("[role='tab'][aria-selected='true']").text()).toContain("3");
  });

  it("names the driver on whose word, and the CSA points, on every row of All", async () => {
    wide.value = true;
    inspections.value = [insp("a")];
    work.value = [line("a", { driver: { name: "Ann Roster", by: "samsara" }, points: 63 })];
    const w = await page("/roadside-inspections?view=all");
    expect(w.get("[data-test='driver']").text()).toBe("Ann Roster");
    expect(w.text()).toContain("from Samsara");
    expect(w.get("[data-test='points']").text()).toBe("63");
    expect(w.get("[data-test='next-step']").text()).toBe("Nothing left");
  });

  it("says nothing needs action, rather than that nothing is on the record", async () => {
    inspections.value = [insp("a")];
    work.value = [line("a")];
    expect((await page("/roadside-inspections")).text()).toContain("Nothing needs action.");
  });
});

describe("uploading officer's reports from the list", () => {
  it("is offered to a safety manager, and not to a reader who only views safety", async () => {
    expect((await page("/roadside-inspections")).find("[data-test='bulk-open']").exists()).toBe(true);
    canManageSafety = false;
    expect((await page("/roadside-inspections")).find("[data-test='bulk-open']").exists()).toBe(false);
  });
});

/**
 * The strip and the card's doors (IC16): each figure is `roadsideStats` over the range shown, and each door's
 * filter keeps exactly the inspections the figure counted (D-FM9).
 */
describe("the range's statistics and the card's filters", () => {
  const lvl = (id: string, level: number, o: Partial<RoadsideInspectionDto> = {}) => insp(id, [0, 0, 0], { level, violations: 0, ...o });

  it("rates vehicle OOS over vehicle inspections and driver OOS over driver ones, and says what each is of", async () => {
    inspections.value = [lvl("1", 1, { vehicleOos: 1, violations: 1 }), lvl("2", 2), lvl("3", 3, { driverOos: 1, vehicleOos: 1, violations: 2 }), lvl("4", 2)];
    const w = await page("/roadside-inspections?view=all");
    const strip = w.get("[data-test='roadside-stats']").text();
    expect(strip).toContain("1 of 3 vehicle inspections");
    expect(strip).toContain("33%");
    expect(strip).toContain("1 of 4 driver inspections");
    expect(strip).toContain("2 of 4 with no violation");
  });

  it("keeps exactly what the card's vehicle OOS figure counted: OOS AND a vehicle inspection", async () => {
    inspections.value = [lvl("1", 1, { vehicleOos: 1 }), lvl("3", 3, { vehicleOos: 1 }), lvl("2", 2)];
    const w = await page("/roadside-inspections?view=all&oos=vehicle&insp=vehicle");
    expect(w.text()).toContain("1 roadside inspection");
    expect(w.text()).toContain("IL1");
    expect(w.text()).not.toContain("IL3");
  });

  it("keeps the clean ones, and the ones with a violation of the category asked for", async () => {
    inspections.value = [lvl("1", 2), lvl("2", 2, { violations: 3 }), lvl("3", 2, { violations: null })];
    work.value = [
      { id: "2", driver: null, open: { total: 0, byOwner: { safety: 0, maintenance: 0 } }, next: null, points: 0, awaitsReport: false, categories: [23] },
    ];
    expect((await page("/roadside-inspections?view=all&clean=1")).text()).toContain("1 roadside inspection");
    const tires = await page("/roadside-inspections?view=all&category=23");
    expect(tires.text()).toContain("1 roadside inspection");
    expect(tires.text()).toContain("IL2");
  });
});
