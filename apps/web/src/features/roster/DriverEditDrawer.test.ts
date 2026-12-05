import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import DriverEditDrawer from "./DriverEditDrawer.vue";

/**
 * The driver page's one Edit driver drawer (DRIVER-PAGE-REDESIGN-PLAN D-DP6, DP5). Pinned: it sends
 * only what changed — so a recruiter's contact fix never carries the `status` the API refuses them,
 * and the audit log gets one row per real edit — and a save that changed nothing sends nothing.
 */
const mutateAsync = vi.fn(async () => ({ driver: {}, claimedFromTelematics: false, lifecycleChanged: false }));
vi.mock("@/composables/useDrivers", () => ({ useUpdateDriverProfile: () => ({ mutateAsync }) }));
vi.mock("@/stores/toast", () => ({ useToastStore: () => ({ success: vi.fn(), error: vi.fn() }) }));

const driver = {
  id: "d-1", full_name: "Dana Whitfield", employee_id: "E12", phone: "5555550100", status: "active",
  identity_source: "manual", phone_alt: null, date_of_birth: "1974-10-30",
} as never;
const STUBS = {
  SlideOver: { props: ["open"], template: "<div><slot /><slot name='footer' /></div>" },
  DriverForm: { name: "DriverForm", props: ["driver", "detail", "lifecycle"], emits: ["submit"], template: "<form id='driver-form' />" },
};
const mountDrawer = () => mount(DriverEditDrawer, { props: { open: true, driver, lifecycle: false }, global: { stubs: STUBS } });
const identity = (over: Record<string, unknown> = {}) => ({ full_name: "Dana Whitfield", employee_id: "E12", phone: "5555550100", status: "active", ...over });

beforeEach(() => mutateAsync.mockClear());

describe("DriverEditDrawer", () => {
  it("sends only the fields that changed, never an untouched status", async () => {
    const w = mountDrawer();
    w.findComponent({ name: "DriverForm" }).vm.$emit("submit", identity({ employee_id: "E13" }), { phone_alt: "5551112222" });
    await flushPromises();
    expect(mutateAsync).toHaveBeenCalledWith({ id: "d-1", input: { employee_id: "E13", phone_alt: "5551112222" } });
    expect(w.emitted("close")).toHaveLength(1);
  });

  it("closes without a request when nothing changed", async () => {
    const w = mountDrawer();
    w.findComponent({ name: "DriverForm" }).vm.$emit("submit", identity(), null);
    await flushPromises();
    expect(mutateAsync).not.toHaveBeenCalled();
    expect(w.emitted("close")).toHaveLength(1);
  });

  it("hands the form the reader's lifecycle answer", () => {
    expect(mountDrawer().findComponent({ name: "DriverForm" }).props("lifecycle")).toBe(false);
  });
});
