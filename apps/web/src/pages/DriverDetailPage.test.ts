import { beforeEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import { mount, flushPromises } from "@vue/test-utils";
import { createRouter, createMemoryHistory } from "vue-router";
import { VueQueryPlugin } from "@tanstack/vue-query";
import DriverDetailPage from "@/pages/DriverDetailPage.vue";
// Notes are pinned in components/notes/notesOnPages.test.ts; here the viewer holds no `notes` surface.
vi.mock("@/components/notes/useUnitNotes", async () => (await import("@/components/notes/notesTesting")).notesOff());
vi.mock("@/components/notes/NotesDrawer.vue", async () => (await import("@/components/notes/notesTesting")).notesStub());

/**
 * The driver record page after DRIVER-PAGE-REDESIGN-PLAN DP4 (and R7).
 *
 * DP4 made `?section=` real tabs again (D-DP2, owner 2026-12-05): one panel at a time, the truck
 * page's pattern. Pinned: the header names the driver in display case with their truck, the facts card
 * leads with phone and email, each tab shows ONLY its own panel, the Fuel tab is not drawn for a
 * reader without `fuel` (and its reads go with it), and the export keeps requesting this driver's
 * binder.
 *
 * R7 moved recruiting off this page, but `?section=application|employment|screening` are a PUBLIC
 * SURFACE — in bookmarks and binder references — so they must still land the reader somewhere real.
 * The page redirects them; it does not render an empty section and it does not silently show the
 * profile instead.
 */
const driver = ref<Record<string, unknown> | null>({
  id: "d-1",
  full_name: "MARCUS REYES",
  status: "active",
  phone: "(555) 555-0100",
  email: "marcus@example.test",
  employee_id: "E-77",
  driver_type: "company",
  hire_date: "2024-03-12",
  current_hos_vehicle: "654",
  cdl_class: "A",
  cdl_state: "LA",
  cdl_expires_at: "2027-06-03",
  medical_card_expires_at: "2026-12-20",
});
const requestBinder = vi.hoisted(() => vi.fn());
/** The api's per-reader view of the dispatch hold (`dispatchHoldForReader`), as the page receives it. */
const hold = vi.hoisted(() => ({ value: { held: false, cause: null, violationOn: null } as { held: boolean; cause: string | null; violationOn: string | null } }));

vi.mock("@/lib/supabase", () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: driver.value, error: null }) }),
        in: () => ({ order: async () => ({ data: [], error: null }) }),
        order: async () => ({ data: [], error: null }),
      }),
    }),
  },
}));
vi.mock("@/lib/api", () => ({
  apiDownload: vi.fn(async () => undefined),
  apiFetch: vi.fn(async (path: string) =>
    path.endsWith("/dispatch-hold") ? { ok: true, data: hold.value } : { ok: true, data: { driver: driver.value } }),
}));
const fuelReader = vi.hoisted(() => ({ value: true }));
/** The sections this reader MANAGES — `can(section)`; everything is viewable. */
const manages = vi.hoisted(() => ({ value: new Set(["roster", "recruitment"]) }));
vi.mock("@/stores/session", () => ({
  useSessionStore: () => ({ can: (s: string) => manages.value.has(s), canView: (s: string) => s !== "fuel" || fuelReader.value }),
}));
vi.mock("@/stores/toast", () => ({ useToastStore: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("@/composables/useDqExports", async () => {
  const { ref } = await import("vue");
  return {
    useRequestBinder: () => ({ mutateAsync: requestBinder, isPending: ref(false) }),
  };
});

// The heavy children are stubbed: this file is about the page's SHAPE, not their contents, and each
// owns its own suite.
const STUBS = {
  QualificationSection: { props: ["driverId"], template: '<div data-testid="qualification" />' },
  DriverAttentionCard: { name: "DriverAttentionCard", props: ["driverId"], emits: ["openFile"], template: '<div data-testid="attention" />' },
  DriverFuelSection: { props: ["driverId"], template: '<div data-testid="fuel" />' },
  DriverOverview: { name: "DriverOverview", props: ["driver", "canEdit", "canSeePay"], emits: ["edit"], template: '<div data-testid="contact" />' },
  DriverEditDrawer: { name: "DriverEditDrawer", props: ["open", "driver", "lifecycle"], template: '<div data-testid="edit-drawer" :data-open="open" />' },
  SevenDayStatementSection: { props: ["driverId"], template: '<div data-testid="seven-day" />' },
  BaseChart: { template: "<div />" },
  DataTable: { template: "<table />" },
  ChatAboutCard: { name: "ChatAboutCard", props: ["kind", "recordId", "label"], template: "<div />" },
};

const mountAt = async (query = "") => {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/drivers/:id", name: "driver-detail", component: DriverDetailPage },
      { path: "/recruitment/:id", name: "applicant-record", component: { template: "<div />" } },
    ],
  });
  await router.push(`/drivers/d-1${query}`);
  await router.isReady();
  // Attached to the document, because the page finds its anchors with `getElementById` — a detached
  // mount would make the scroll assertion pass or fail for a reason that is not the behaviour.
  const w = mount(DriverDetailPage, {
    attachTo: document.body,
    global: { plugins: [router, VueQueryPlugin], stubs: STUBS },
  });
  await flushPromises();
  return { w, router };
};

beforeEach(() => {
  fuelReader.value = true;
  manages.value = new Set(["roster", "recruitment"]);
  hold.value = { held: false, cause: null, violationOn: null };
  requestBinder.mockReset();
  requestBinder.mockResolvedValue(undefined);
  document.body.innerHTML = "";
});

describe("DriverDetailPage — the header and the facts lead (D-DP3, D-DP4)", () => {
  it("names the driver in display case, with their truck, type and hire date", async () => {
    const { w } = await mountAt();
    expect(w.find("h1").text()).toBe("Marcus Reyes");
    expect(w.text()).toContain("Truck 654 · Company driver · Hired 03/12/2024");
  });

  it("puts phone, email, truck, CDL, medical card and employee ID in the facts card", async () => {
    const { w } = await mountAt();
    const facts = w.find("[data-test=driver-facts]");
    expect(facts.findAll("dt").map((d) => d.text())).toEqual(["Phone", "Email", "Truck", "CDL · Class A · LA", "Medical card", "Employee ID"]);
    expect(facts.text()).toContain("marcus@example.test");
    expect(facts.text()).toContain("Expires 06/03/2027");
  });

  it("uses the standard export action and requests this driver's binder, with no loose scope text", async () => {
    const { w } = await mountAt();
    const exportButton = w.findAll("button").find((button) => button.text().includes("Export the file"));
    expect(exportButton).toBeTruthy();
    expect(w.text()).not.toContain("Complete qualification file");

    await exportButton!.trigger("click");
    await flushPromises();

    expect(requestBinder).toHaveBeenCalledOnce();
    expect(requestBinder).toHaveBeenCalledWith({ driverIds: ["d-1"], asAt: null });
  });

  it("opens the File tab from the Needs attention card", async () => {
    const { w, router } = await mountAt();
    w.findComponent({ name: "DriverAttentionCard" }).vm.$emit("openFile");
    await flushPromises();
    expect(router.currentRoute.value.query.section).toBe("qualification");
  });
});

describe("DriverDetailPage — one Edit driver drawer (D-DP6)", () => {
  const editButton = (w: Awaited<ReturnType<typeof mountAt>>["w"]) => w.findAll("button").find((b) => b.text() === "Edit driver");

  it("opens the drawer from the header, with the reader's lifecycle answer", async () => {
    const { w } = await mountAt();
    await editButton(w)!.trigger("click");
    const drawer = w.findComponent({ name: "DriverEditDrawer" });
    expect(drawer.props("open")).toBe(true);
    expect(drawer.props("lifecycle")).toBe(true);
  });

  it("opens the same drawer from an Overview card's Edit", async () => {
    const { w } = await mountAt();
    w.findComponent({ name: "DriverOverview" }).vm.$emit("edit");
    await flushPromises();
    expect(w.findComponent({ name: "DriverEditDrawer" }).props("open")).toBe(true);
  });

  it("lets a recruiter edit, without status or pay — the API's own split", async () => {
    manages.value = new Set(["recruitment"]);
    const { w } = await mountAt();
    expect(editButton(w)).toBeTruthy();
    expect(w.findComponent({ name: "DriverEditDrawer" }).props("lifecycle")).toBe(false);
    expect(w.findComponent({ name: "DriverOverview" }).props("canSeePay")).toBe(false);
  });

  it("offers no edit to a reader who manages neither the roster nor recruiting", async () => {
    manages.value = new Set();
    const { w } = await mountAt();
    expect(editButton(w)).toBeUndefined();
    expect(w.findComponent({ name: "DriverOverview" }).props("canEdit")).toBe(false);
  });
});

describe("DriverDetailPage — real tabs, one panel at a time (D-DP2)", () => {
  it("opens on Overview, with only the Overview panel", async () => {
    const { w } = await mountAt();
    expect(w.find("[data-testid=contact]").exists()).toBe(true);
    expect(w.find("[data-testid=qualification]").exists()).toBe(false);
    expect(w.find("[data-testid=fuel]").exists()).toBe(false);
  });

  it.each([
    ["qualification", "qualification"],
    ["fuel", "fuel"],
  ])("shows only the %s panel when the URL names it", async (value, testid) => {
    const { w } = await mountAt(`?section=${value}`);
    expect(w.find(`[data-testid=${testid}]`).exists()).toBe(true);
    expect(w.find("[data-testid=contact]").exists()).toBe(false);
  });

  it("labels the tabs Overview, File and Fuel", async () => {
    const { w } = await mountAt();
    expect(w.findAll("[role=tab]").map((t) => t.text())).toEqual(["Overview", "File", "Fuel"]);
  });

  it("draws no Fuel tab for a reader without fuel, and lands ?section=fuel on Overview", async () => {
    fuelReader.value = false;
    const { w } = await mountAt("?section=fuel");
    expect(w.findAll("[role=tab]").map((t) => t.text())).toEqual(["Overview", "File"]);
    expect(w.find("[data-testid=fuel]").exists()).toBe(false);
    expect(w.find("[data-testid=contact]").exists()).toBe(true);
  });

  it("hands the Chat card the driver's id and name (CH11c)", async () => {
    const { w } = await mountAt();
    expect(w.findComponent({ name: "ChatAboutCard" }).props()).toMatchObject({ kind: "driver", recordId: "d-1", label: "MARCUS REYES" });
  });
});

describe("DriverDetailPage — the relocated sections still land somewhere (R7)", () => {
  it.each(["application", "employment", "screening"])(
    "redirects ?section=%s to the applicant record",
    async (value) => {
      const { router } = await mountAt(`?section=${value}`);
      expect(router.currentRoute.value.path).toBe("/recruitment/d-1");
    },
  );

  it("leaves a section that still lives here alone", async () => {
    const { router } = await mountAt("?section=qualification");
    expect(router.currentRoute.value.path).toBe("/drivers/d-1");
  });
});

/**
 * MS2's open item (MEDSTOP-PLAN §7A.15): a Med-Stop hold stopped dispatch while this page said nothing.
 * The notice now reads the dispatch door's own answer — and names the result only to the reader the
 * api told (a testing-record reader); everyone else is told there is a safety review to close.
 */
describe("DriverDetailPage — the dispatch hold notice", () => {
  it("says nothing for a driver who is not held", async () => {
    const { w } = await mountAt();
    expect(w.text()).not.toContain("cannot be");
  });

  it("names the Med-Stop result and its day to a testing-record reader", async () => {
    hold.value = { held: true, cause: "violation", violationOn: "2026-10-01" };
    const { w } = await mountAt();
    expect(w.text()).toContain("Med-Stop reported a positive or refused test collected 10/01/2026");
  });

  it("tells every other reader only that a safety review is outstanding", async () => {
    hold.value = { held: true, cause: null, violationOn: null };
    const { w } = await mountAt();
    expect(w.text()).toContain("outstanding safety review");
    expect(w.text()).not.toMatch(/Med-Stop|positive|refused/);
  });

  it("keeps the application's admission notice for every reader", async () => {
    hold.value = { held: true, cause: "admission", violationOn: null };
    const { w } = await mountAt();
    expect(w.text()).toContain("This applicant said they had a positive or refused pre-employment test");
  });
});
