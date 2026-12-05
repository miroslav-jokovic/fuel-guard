import { beforeEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import type { DriverConsentBulkPlan } from "@silvicom/shared";
import DriverConsentBulkSend from "@/features/roster/DriverConsentBulkSend.vue";

/**
 * "Send consent forms" on the driver list (ORC-CN1b, D-ORC80): the count comes first, drivers without an email or a
 * mobile number are named, and nothing is sent until the press.
 */
const PLAN: DriverConsentBulkPlan = {
  toSend: [{ driverId: "a", name: "Amy Able" }, { driverId: "f", name: "Fay Fox" }],
  withoutEmail: [{ driverId: "b", name: "Bob Baker" }],
  withoutPhone: [{ driverId: "c", name: "Cal Cole" }],
  waiting: 3,
  signed: 4,
};
const state = vi.hoisted(() => ({ dispatch: true }));
const send = vi.hoisted(() => ({ isPending: { value: false }, mutateAsync: vi.fn(async () => ({ sent: 2, failed: [], withoutEmail: [{ driverId: "b", name: "Bob Baker" }], withoutPhone: [] })) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@/composables/useDriverContactConsent", () => ({
  useConsentFormPlan: () => ({ data: ref(PLAN), isLoading: ref(false), isError: ref(false) }),
  useSendConsentFormsToAll: () => send,
}));
vi.mock("@/stores/toast", () => ({ useToastStore: () => toast }));
vi.mock("@/stores/session", () => ({ useSessionStore: () => ({ can: () => state.dispatch }) }));

beforeEach(() => {
  state.dispatch = true;
  send.mutateAsync.mockClear();
});

describe("DriverConsentBulkSend", () => {
  it("counts first, names who is skipped, and sends only on the press", async () => {
    const w = mount(DriverConsentBulkSend, { attachTo: document.body });
    await w.get("[data-test='consent-bulk-open']").trigger("click");
    await flushPromises();
    const dialog = document.body.querySelector("[data-test='consent-bulk']")!;
    expect(dialog.textContent).toContain("2 active drivers will get an email");
    expect(dialog.textContent).toContain("3 already emailed");
    expect(document.body.querySelector("[data-test='consent-bulk-no-email']")!.textContent).toContain("Bob Baker");
    expect(document.body.querySelector("[data-test='consent-bulk-no-phone']")!.textContent).toContain("Cal Cole");
    expect(send.mutateAsync).not.toHaveBeenCalled();
    (document.body.querySelector("[data-test='consent-bulk-send']") as HTMLButtonElement).click();
    await flushPromises();
    expect(send.mutateAsync).toHaveBeenCalledTimes(1);
    expect(document.body.querySelector("[data-test='consent-bulk-result']")!.textContent).toContain("Emailed 2 drivers");
    w.unmount();
  });

  it("is not offered to somebody without Dispatch", () => {
    state.dispatch = false;
    expect(mount(DriverConsentBulkSend).find("[data-test='consent-bulk-open']").exists()).toBe(false);
  });
});
