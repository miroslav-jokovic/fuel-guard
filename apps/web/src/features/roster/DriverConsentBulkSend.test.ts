import { beforeEach, describe, expect, it, vi } from "vitest";
import { ref, type Ref } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import type { DriverConsentBulkPlan, DriverConsentBulkScope } from "@silvicom/shared";
import DriverConsentBulkSend from "@/features/roster/DriverConsentBulkSend.vue";

/**
 * "Send consent form" from the driver list (ORC-CN1b, D-ORC80; ORC-CN1c, the owner's 12-05 gap): the count comes
 * first, every skipped driver is named with the reason, nothing is sent until the press, and the ticked drivers or
 * every unsigned driver is one choice in the same dialog.
 */
const PLAN: DriverConsentBulkPlan = {
  toSend: [{ driverId: "a", name: "Amy Able" }, { driverId: "f", name: "Fay Fox" }],
  notActive: [{ driverId: "g", name: "Gus Gray" }],
  withoutEmail: [{ driverId: "b", name: "Bob Baker" }],
  withoutPhone: [{ driverId: "c", name: "Cal Cole" }],
  waiting: 3,
  signed: 4,
};
const seen = vi.hoisted(() => ({ scope: null as unknown as Ref<DriverConsentBulkScope | null> }));
const send = vi.hoisted(() => ({
  isPending: { value: false },
  mutateAsync: vi.fn(async (_scope: unknown) => ({ sent: 2, failed: [], notActive: [], withoutEmail: [{ driverId: "b", name: "Bob Baker" }], withoutPhone: [] })),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@/composables/useDriverContactConsent", () => ({
  useConsentFormPlan: (scope: Ref<DriverConsentBulkScope | null>) => {
    seen.scope = scope;
    return { data: ref(PLAN), isLoading: ref(false), isError: ref(false), isFetching: ref(false) };
  },
  useSendConsentForms: () => send,
}));
vi.mock("@/stores/toast", () => ({ useToastStore: () => toast }));

beforeEach(() => send.mutateAsync.mockClear());

const q = (sel: string) => document.body.querySelector(sel);
const radio = (value: string) =>
  [...document.body.querySelectorAll("[data-test='consent-bulk-choice'] input")].find((i) => (i as HTMLInputElement).value === value) as HTMLInputElement;
const open = (mode: "selected" | "unsigned", selected: string[] = []) =>
  mount(DriverConsentBulkSend, { attachTo: document.body, props: { mode, selected } });

describe("DriverConsentBulkSend", () => {
  it("counts first, names who is skipped and why, and sends only on the press", async () => {
    const w = open("unsigned");
    await flushPromises();
    expect(q("[data-test='consent-bulk']")!.textContent).toContain("2 drivers will get an email");
    expect(q("[data-test='consent-bulk']")!.textContent).toContain("3 already emailed");
    expect(q("[data-test='consent-bulk-not-active']")!.textContent).toContain("Gus Gray");
    expect(q("[data-test='consent-bulk-no-email']")!.textContent).toContain("Bob Baker");
    expect(q("[data-test='consent-bulk-no-phone']")!.textContent).toContain("Cal Cole");
    // Nothing ticked: no choice to make, and the scope is every unsigned driver.
    expect(q("[data-test='consent-bulk-choice']")).toBeNull();
    expect(seen.scope.value).toEqual({ scope: "unsigned" });
    expect(send.mutateAsync).not.toHaveBeenCalled();
    (q("[data-test='consent-bulk-send']") as HTMLButtonElement).click();
    await flushPromises();
    expect(send.mutateAsync).toHaveBeenCalledWith({ scope: "unsigned" });
    expect(q("[data-test='consent-bulk-result']")!.textContent).toContain("Emailed 2 drivers");
    w.unmount();
  });

  it("opened from the selection, sends to the ticked drivers — and every unsigned driver stays one choice away", async () => {
    const w = open("selected", ["a", "b"]);
    await flushPromises();
    expect(q("[data-test='consent-bulk-choice']")!.textContent).toContain("The 2 drivers you selected");
    expect(seen.scope.value).toEqual({ scope: "selected", driverIds: ["a", "b"] });

    radio("unsigned").click();
    await flushPromises();
    expect(seen.scope.value).toEqual({ scope: "unsigned" });

    radio("selected").click();
    await flushPromises();
    (q("[data-test='consent-bulk-send']") as HTMLButtonElement).click();
    await flushPromises();
    expect(send.mutateAsync).toHaveBeenCalledWith({ scope: "selected", driverIds: ["a", "b"] });
    w.unmount();
  });

  it("is closed, and asks for nothing, until the page opens it", () => {
    const w = mount(DriverConsentBulkSend, { attachTo: document.body, props: { mode: null, selected: ["a"] } });
    expect(q("[data-test='consent-bulk']")).toBeNull();
    expect(seen.scope.value).toBeNull();
    w.unmount();
  });
});
