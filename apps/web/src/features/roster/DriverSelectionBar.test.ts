import { describe, expect, it, vi, beforeEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { ref } from "vue";
import { DQ_EXPORT_MAX_DRIVERS, DRIVER_CONSENT_SELECT_MAX } from "@silvicom/shared";
import DriverSelectionBar from "./DriverSelectionBar.vue";

/**
 * The binder bar on the Drivers page (DQ-INTO-DRIVERS-PLAN DD2): what it sends, what it says, and
 * that the restricted opt-in reaches the request only from a role allowed to make it (D-DQ15).
 */
const mutateAsync = vi.fn();
const isPending = ref(false);
vi.mock("@/composables/useDqExports", () => ({ useRequestBinder: () => ({ mutateAsync, isPending }) }));
const fetchObjectUrl = vi.hoisted(() => vi.fn(async () => "blob:cover-sheets"));
vi.mock("@/lib/api", () => ({ fetchObjectUrl }));
const toast = { success: vi.fn(), error: vi.fn(), warning: vi.fn() };
vi.mock("@/stores/toast", () => ({ useToastStore: () => toast }));
vi.mock("@/stores/session", async () => {
  const { fakeSession } = await import("@/testing/fakeSession");
  const s = fakeSession("safety_manager");
  return { useSessionStore: () => s, __session: s };
});

const session = async () =>
  ((await import("@/stores/session")) as unknown as { __session: import("@/testing/fakeSession").FakeSession }).__session;
const mountBar = (selected = new Set(["d1", "d2"]), o: { matching?: number; binder?: boolean; consent?: boolean } = {}) =>
  mount(DriverSelectionBar, { props: { selected, matching: o.matching ?? selected.size, binder: o.binder ?? true, consent: o.consent ?? false } });
const ids = (n: number) => new Set(Array.from({ length: n }, (_, i) => `d${i}`));
const buildButton = (w: ReturnType<typeof mountBar>) => w.findAll("button").find((b) => b.text().includes("Build audit binder"))!;

beforeEach(async () => {
  mutateAsync.mockReset().mockResolvedValue({ exportId: "e1" });
  toast.success.mockReset();
  toast.error.mockReset();
  (await session()).role = "safety_manager";
});

describe("DriverSelectionBar — the audit binder", () => {
  it("renders nothing with no driver ticked", () => {
    expect(mountBar(new Set()).text()).toBe("");
  });

  it("builds one binder for the ticked drivers, then clears the selection and opens the ledger", async () => {
    const w = mountBar();
    await buildButton(w).trigger("click");
    await flushPromises();
    expect(mutateAsync).toHaveBeenCalledWith({ driverIds: ["d1", "d2"], asAt: null, includeRestricted: false });
    expect(w.emitted("clear")).toHaveLength(1);
    expect(w.emitted("built")).toHaveLength(1);
    expect(toast.success).toHaveBeenCalledWith("Building the binder", "2 qualification files. It appears under Audit binders in a minute or two.");
  });

  it("sends restricted records only when a role that reads them all ticks the box", async () => {
    const w = mountBar();
    await w.find("input[type=checkbox]").setValue(true);
    await buildButton(w).trigger("click");
    await flushPromises();
    expect(mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ includeRestricted: true }));
  });

  it("offers no restricted opt-in to a role that may not read restricted records", async () => {
    (await session()).role = "fleet_manager";
    const w = mountBar();
    expect(w.find("input[type=checkbox]").exists()).toBe(false);
    await buildButton(w).trigger("click");
    await flushPromises();
    expect(mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ includeRestricted: false }));
  });

  it("drops a ticked opt-in when the role lost restricted access before the build (session refresh)", async () => {
    const w = mountBar();
    await w.find("input[type=checkbox]").setValue(true);
    (await session()).role = "fleet_manager";
    await buildButton(w).trigger("click");
    await flushPromises();
    expect(mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ includeRestricted: false }));
  });

  it("says why it failed and keeps the selection", async () => {
    mutateAsync.mockRejectedValue(new Error("No drivers selected."));
    const w = mountBar();
    await buildButton(w).trigger("click");
    await flushPromises();
    expect(toast.error).toHaveBeenCalledWith("Could not start the binder", "No drivers selected.");
    expect(w.emitted("clear")).toBeUndefined();
  });

  it("past one binder's limit turns the binder and the cover sheets off and says why — the ticks themselves stand", () => {
    const over = mountBar(ids(DQ_EXPORT_MAX_DRIVERS + 1));
    expect(over.text()).toContain(`${DQ_EXPORT_MAX_DRIVERS + 1} selected`);
    expect(over.find("[data-test='binder-limit']").exists()).toBe(true);
    expect(buildButton(over).attributes("disabled")).toBeDefined();
    expect(over.findAll("button").find((b) => b.text().includes("Print scan cover sheets"))!.attributes("disabled")).toBeDefined();
    const at = mountBar(ids(DQ_EXPORT_MAX_DRIVERS));
    expect(at.find("[data-test='binder-limit']").exists()).toBe(false);
    expect(buildButton(at).attributes("disabled")).toBeUndefined();
  });
});

/** DRIVER-PAPER-INTAKE-PLAN PI1: the same selection prints one scan cover sheet per driver. */
describe("DriverSelectionBar — scan cover sheets", () => {
  const coverButton = (w: ReturnType<typeof mountBar>) => w.findAll("button").find((b) => b.text().includes("Print scan cover sheets"))!;
  beforeEach(() => {
    fetchObjectUrl.mockClear();
    URL.revokeObjectURL = vi.fn();
  });

  it("asks for a sheet for every ticked driver and says what to do with them", async () => {
    const w = mountBar(new Set(["d1", "d2"]));
    await coverButton(w).trigger("click");
    await flushPromises();
    expect(fetchObjectUrl).toHaveBeenCalledWith("/api/compliance/cover-sheets", { method: "POST", body: { driverIds: ["d1", "d2"] } });
    expect(toast.success).toHaveBeenCalledWith("Cover sheets ready", expect.stringContaining("on top of that driver's folder"));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:cover-sheets");
  });

  it("reports the API's refusal instead of a silent nothing", async () => {
    fetchObjectUrl.mockRejectedValueOnce(new Error("One of those drivers is not on this organization's roster."));
    const w = mountBar(new Set(["d1"]));
    await coverButton(w).trigger("click");
    await flushPromises();
    expect(toast.error).toHaveBeenCalledWith("Could not make the cover sheets", "One of those drivers is not on this organization's roster.");
  });
});

/** ORC-CN1c (the owner, 12-05): filter, tick all that match, send them the consent form. */
describe("DriverSelectionBar — select all, and the consent form", () => {
  it("offers every driver the filters leave, not only this page's", async () => {
    const w = mountBar(ids(20), { matching: 57 });
    await w.get("[data-test='select-all-matching']").trigger("click");
    expect(w.emitted("selectAll")).toHaveLength(1);
    expect(w.get("[data-test='select-all-matching']").text()).toBe("Select all 57 matching");
    expect(mountBar(ids(57), { matching: 57 }).find("[data-test='select-all-matching']").exists()).toBe(false);
  });

  it("sends the consent form to the ticked drivers only for a reader the page allows, and only within one send's limit", async () => {
    expect(mountBar().find("[data-test='consent-selected-open']").exists()).toBe(false);
    const w = mountBar(ids(3), { consent: true, binder: false });
    expect(w.text()).not.toContain("Build audit binder");
    await w.get("[data-test='consent-selected-open']").trigger("click");
    expect(w.emitted("sendConsent")).toHaveLength(1);
    expect(mountBar(ids(DRIVER_CONSENT_SELECT_MAX + 1), { consent: true }).get("[data-test='consent-selected-open']").attributes("disabled")).toBeDefined();
  });
});
