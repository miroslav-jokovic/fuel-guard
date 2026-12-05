import { describe, it, expect, vi, beforeEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createRouter, createMemoryHistory } from "vue-router";
import { ref } from "vue";

/**
 * D-US2 (UI-STANDARDIZATION, 2026-10-12) — a list keeps its state in the URL. The qualification file
 * is a SECTION of the driver page, so its key is scoped `dq.` and sits beside the page's own
 * `?section=` without disturbing it. Since DRIVER-PAGE-REDESIGN-PLAN DP2 the one thing it keeps
 * there is the view (cards or the table, Q-DP6); the search, group filter and "Show all" went with
 * the table-first layout — every paper is drawn, in its folder.
 */

const query = <T>(data: T) => ({ data: ref(data), isLoading: ref(false), isFetching: ref(false), isError: ref(false), error: ref(null), refetch: vi.fn() });
vi.mock("@/composables/useCompliance", () => ({
  useCertificationsQuery: () => query([]),
  useDocumentsQuery: () => query([]),
  useQualificationRecordsQuery: () => query([]),
  useUploadDocument: () => ({ mutateAsync: vi.fn(), isPending: { value: false } }),
  useDispatchHoldQuery: () => query({ held: false, cause: null, violationOn: null }),
}));
// The carrier's calendar day (`useOrgToday`), fixed: the real one reads the org row through vue-query.
vi.mock("@/composables/useOrgTimezone", () => ({ useOrgToday: () => () => "2026-12-01" }));
vi.mock("@/composables/useModules", () => ({ useModulesQuery: () => query(null) }));
/** F10: the driver read refused. */
const driverRead = vi.hoisted(() => ({ fails: false }));
vi.mock("@/composables/useDrivers", () => ({
  useDriverQuery: () =>
    driverRead.fails
      ? { ...query(undefined), isError: ref(true) }
      : query({ full_name: "Ann Driver", cdl_number: "X1" }),
}));
vi.mock("@/composables/useDqExports", () => ({ useExportDocument: () => ({ mutateAsync: vi.fn() }) }));
vi.mock("@/stores/session", () => ({ useSessionStore: () => ({ can: () => false, canReadKind: () => true }) }));
vi.mock("@/stores/toast", () => ({ useToastStore: () => ({ success: vi.fn(), error: vi.fn() }) }));

import QualificationSection from "./QualificationSection.vue";

async function mountAt(url: string) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/drivers/:id", component: { template: "<div/>" } }],
  });
  await router.push(url);
  await router.isReady();
  const w = mount(QualificationSection, {
    props: { driverId: "d1" },
    global: {
      plugins: [router],
      stubs: {
        SlideOver: true,
        ScreeningIdentityCard: true,
        DocumentDropCard: true,
        CertificationHistory: true,
        RequirementDrawer: true,
        DocumentPreview: true,
      },
    },
  });
  await flushPromises();
  return { w, query: () => router.currentRoute.value.query };
}
type Mounted = Awaited<ReturnType<typeof mountAt>>["w"];
const cards = (w: Mounted) => w.findAll("[data-test^=paper-]");

describe("the qualification file keeps its view in the URL", () => {
  it("draws every paper as a card in its folder by default", async () => {
    const { w } = await mountAt("/drivers/d1?section=qualification");
    expect(cards(w).length).toBeGreaterThan(10);
    expect(w.find("[data-test=folder-hiring]").exists()).toBe(true);
    expect(w.find("[data-test=folder-medical]").exists()).toBe(true);
  });

  it("reads the table view from a pasted link, scoped beside the page's own section", async () => {
    const { w } = await mountAt("/drivers/d1?section=qualification&dq.view=list");
    expect(cards(w)).toHaveLength(0);
    expect(w.findComponent({ name: "RequirementTable" }).exists()).toBe(true);
  });

  it("writes a view change under its scope and leaves the page's section alone", async () => {
    const { w, query } = await mountAt("/drivers/d1?section=qualification");
    w.findComponent({ name: "AppSegmentedControl" }).vm.$emit("update:modelValue", "list");
    await flushPromises();
    expect(query()).toEqual({ section: "qualification", "dq.view": "list" });
  });
});

/**
 * F10 (US6b): a verdict on the file is built from five reads. Before, a failed driver read drew every
 * group "Blocked" above a table that said the file could not be loaded. The tiles are gone (DP2); the
 * summary line that replaced them keeps the rule.
 */
describe("the summary line waits for the file's reads", () => {
  beforeEach(() => {
    driverRead.fails = false;
  });

  it("counts the file once every read has answered", async () => {
    const { w } = await mountAt("/drivers/d1");
    expect(w.find("[data-test=file-summary]").text()).toMatch(/of \d+ on file/);
  });

  it("prints no count when a read failed", async () => {
    driverRead.fails = true;
    const { w } = await mountAt("/drivers/d1");
    expect(w.find("[data-test=file-summary]").text()).not.toMatch(/on file/);
  });
});
