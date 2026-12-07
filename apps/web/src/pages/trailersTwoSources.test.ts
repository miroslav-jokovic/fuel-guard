import { describe, it, expect, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createRouter, createMemoryHistory } from "vue-router";
import { createPinia } from "pinia";
import { ref } from "vue";
// Notes are pinned in components/notes/notesOnPages.test.ts; here the viewer holds no `notes` surface.
vi.mock("@/components/notes/useUnitNotes", async () => (await import("@/components/notes/notesTesting")).notesOff());
vi.mock("@/components/notes/NotesDrawer.vue", async () => (await import("@/components/notes/notesTesting")).notesStub());

/**
 * TRAILER-LINK-PLAN TL4 (D-TL1): the Trailers page shows which truck a trailer is on from both sources,
 * labelled — the load McLeod put it on, and the truck the GPS last saw it with, with how old that is.
 * On 2026-10-19 they disagreed on 72 of 114 trucks, so a page that showed one would mislead half the time.
 */
const trailer = { id: "t1", unit_number: "R-501", make: "Utility", model: "3000R", year: null, plate: null, vin: "1UYVS2538L2756034", trailer_type: "reefer", is_reefer: true,
  reefer_tank_capacity_gal: 50, assigned_vehicle_id: "v-gps", pairing_source: "inferred", pairing_confirmed_at: "2026-08-04T16:06:27Z",
  dot_annual_inspection_expires_at: null, status: "active", mcleod_trailer_id: "R-501", identity_source: "mcleod" };
// A second trailer, so a search has something to leave out.
const other = { ...trailer, id: "t2", unit_number: "R-777", make: "Wabash", vin: "1JJV532D8KL000111", assigned_vehicle_id: null, mcleod_trailer_id: "R-777" };

// The pages read every unit's file for the File column (UNIT-FILES-PLAN UF4); none is filed here.
vi.mock("@/composables/useOrgTimezone", () => ({ useOrgTimezone: () => ({ zone: ref("America/Chicago"), isResolved: ref(true) }) }));
vi.mock("@/composables/useCompliance", () => ({ useUnitFilesQuery: () => ({ data: ref({ units: [] }) }), useDocumentsQuery: () => ({ data: ref([]) }) }));
vi.mock("@/composables/useTrailerLink", () => ({
  useTrailersOnLoadsQuery: () => ({ byTrailerId: { value: new Map([["t1", { trailerId: "t1", vehicleId: "v-load", loadId: "l1", ref: "291013" }]]) } }),
}));
vi.mock("@/composables/useTrailers", () => {
  const idle = () => ({ mutateAsync: vi.fn(), isPending: ref(false) });
  return {
    useTrailersQuery: () => ({ data: ref([trailer, other]), isLoading: ref(false), isError: ref(false), error: ref(null), refetch: vi.fn(), isFetching: ref(false) }),
    useCreateTrailer: idle, useUpdateTrailer: idle, useRetireTrailer: idle, useBulkUpdateTrailers: idle,
  };
});
vi.mock("@/composables/useVehicles", () => ({
  useVehiclesQuery: () => ({ data: ref([{ id: "v-load", unit_number: "512" }, { id: "v-gps", unit_number: "718" }]) }),
}));
vi.mock("@/stores/session", () => ({ useSessionStore: () => ({ can: () => true, canView: () => true, canManage: true }) }));
vi.mock("@vueuse/core", async (orig) => ({ ...((await orig()) as object), useMediaQuery: () => ref(true) }));

import TrailersPage from "./TrailersPage.vue";

describe("the Trailers page names a trailer's truck from both sources", () => {
  it("shows the McLeod load's truck and the GPS pairing's truck side by side, with the pairing's age", async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/trailers", component: { template: "<div/>" }, meta: { title: "Trailers" } }] });
    await router.push("/trailers");
    await router.isReady();
    const w = mount(TrailersPage, { global: { plugins: [router, createPinia()], stubs: { SlideOver: true, RosterFreshnessLine: true, KebabMenu: true } } });
    await flushPromises();
    const heads = w.findAll("thead th").map((th) => th.text());
    expect(heads).toEqual(expect.arrayContaining(["On load (McLeod)", "GPS pairing"]));
    const row = w.find("tbody tr").text();
    expect(row).toContain("512");
    expect(row).toContain("Load 291013");
    expect(row).toContain("718");
    expect(row).toContain("GPS, as of 08/04/2026");
  });
});

/** UNIT-FILES-PLAN UF5b: a trailer has a page now, and its unit number on the list is the door to it. */
describe("the Trailers page opens a trailer's own page", () => {
  it("links the unit number to /trailers/:id", async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: "/trailers", component: { template: "<div/>" }, meta: { title: "Trailers" } }, { path: "/trailers/:id", component: { template: "<div/>" } }],
    });
    await router.push("/trailers");
    await router.isReady();
    const w = mount(TrailersPage, { global: { plugins: [router, createPinia()], stubs: { SlideOver: true, RosterFreshnessLine: true, KebabMenu: true } } });
    await flushPromises();
    const link = w.find('tbody tr a[href="/trailers/t1"]');
    expect(link.exists()).toBe(true);
    expect(link.text()).toBe("R-501");
  });
});

/**
 * 2026-11-17: McLeod's VIN (`dbo.trailer.serial_number`) reached the database on every active trailer
 * and no screen showed it. The list shows it in its own column, and finds a trailer by it.
 */
describe("the Trailers page shows each trailer's VIN", () => {
  it("draws the VIN under the make and model, and a VIN search finds the trailer", async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/trailers", component: { template: "<div/>" }, meta: { title: "Trailers" } }] });
    await router.push("/trailers?search=2756034");
    await router.isReady();
    const w = mount(TrailersPage, { global: { plugins: [router, createPinia()], stubs: { SlideOver: true, RosterFreshnessLine: true, KebabMenu: true } } });
    await flushPromises();
    expect(w.findAll("thead th").map((th) => th.text())).not.toContain("VIN");
    const rows = w.findAll("tbody tr").map((r) => r.text());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain("R-501");
    expect(rows[0]).toContain("1UYVS2538L2756034");
    expect(w.find("tbody tr").findAll("td").some((td) => td.find("span.font-mono").exists() && td.text().includes("1UYVS2538L2756034"))).toBe(true);
  });
});

/** Search audit, 2026-12-06: the two truck columns and the load are searched, as every column shown is. */
describe("the Trailers search reads the trucks and the load the list shows", () => {
  it.each([
    ["718", "the GPS pairing's truck"],
    ["512", "the McLeod load's truck"],
    ["291013", "the load"],
    ["501", "the unit without its R"],
  ])("finds R-501 by %s (%s)", async (term) => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/trailers", component: { template: "<div/>" }, meta: { title: "Trailers" } }] });
    await router.push(`/trailers?search=${term}`);
    await router.isReady();
    const w = mount(TrailersPage, { global: { plugins: [router, createPinia()], stubs: { SlideOver: true, RosterFreshnessLine: true, KebabMenu: true } } });
    await flushPromises();
    const rows = w.findAll("tbody tr").map((r) => r.text());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain("R-501");
  });
});
