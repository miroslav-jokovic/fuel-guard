import { beforeEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import type { DriverAttestationPlan } from "@silvicom/shared";
import DriverConsentAttestation from "@/features/roster/DriverConsentAttestation.vue";

/**
 * "Record existing consent" (D-ORC121): shown to the admin only; names who is recorded and who is not, and why,
 * with the owner's words; records nothing until the owner ticks the confirmation and presses; sends the ids shown.
 */
const PLAN: DriverAttestationPlan = {
  toRecord: [{ driverId: "a", name: "Ana Diaz", channels: ["texts", "calls"] }, { driverId: "s", name: "Sam Cole", channels: ["calls"] }],
  ownerOperators: [{ driverId: "o", name: "Ola Berg" }],
  withoutPhone: [{ driverId: "n", name: "Nia Ford" }],
  declined: [{ driverId: "d", name: "Dan Ash" }],
  alreadyAgreed: 3,
  words: "I confirm, for Silvicom Inc: this driver is a W-2 employee of Silvicom Inc.",
  wordsVersion: "driver-employment-attested-2026-12-07",
};
const session = vi.hoisted(() => ({ admin: true }));
const record = vi.hoisted(() => ({
  isPending: { value: false },
  mutateAsync: vi.fn(async (_body: unknown) => ({ recorded: [{ driverId: "a", name: "Ana Diaz", channels: ["texts", "calls"] }], notRecorded: [] })),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@/composables/useDriverContactConsent", () => ({
  useAttestationPlan: () => ({ data: ref(PLAN), isLoading: ref(false), isError: ref(false), isFetching: ref(false) }),
  useRecordAttestation: () => record,
}));
vi.mock("@/stores/session", () => ({ useSessionStore: () => session }));
vi.mock("@/stores/toast", () => ({ useToastStore: () => toast }));

beforeEach(() => {
  record.mutateAsync.mockClear();
  session.admin = true;
  document.body.innerHTML = "";
});
const q = (sel: string) => document.body.querySelector(sel);
const openDialog = async () => {
  const w = mount(DriverConsentAttestation, { attachTo: document.body });
  (q("[data-test='attest-open']") as HTMLButtonElement).click();
  await flushPromises();
  return w;
};

describe("DriverConsentAttestation", () => {
  it("is not offered to anyone but the admin", () => {
    session.admin = false;
    mount(DriverConsentAttestation, { attachTo: document.body });
    expect(q("[data-test='attest-open']")).toBeNull();
  });

  it("names who is recorded and who is not, with the owner's words", async () => {
    await openDialog();
    const body = q("[data-test='attest']")!.textContent!;
    expect(body).toContain("2 company drivers will be recorded");
    expect(body).toContain("Ana Diaz, Sam Cole");
    expect(body).toContain("W-2 employee of Silvicom Inc");
    expect(q("[data-test='attest-owner-operators']")!.textContent).toContain("Ola Berg");
    expect(q("[data-test='attest-owner-operators']")!.textContent).toContain("send them the consent form");
    expect(q("[data-test='attest-no-phone']")!.textContent).toContain("Nia Ford");
    expect(q("[data-test='attest-declined']")!.textContent).toContain("Dan Ash");
  });

  it("records nothing until the owner ticks the confirmation, then sends exactly the ids shown", async () => {
    await openDialog();
    const press = q("[data-test='attest-record']") as HTMLButtonElement;
    expect(press.disabled).toBe(true);
    (q("[data-test='attest-confirm'] input, input[data-test='attest-confirm']") as HTMLInputElement).click();
    await flushPromises();
    expect(press.disabled).toBe(false);
    press.click();
    await flushPromises();
    expect(record.mutateAsync).toHaveBeenCalledWith({ driverIds: ["a", "s"], wordsVersion: PLAN.wordsVersion, confirmed: true });
    expect(q("[data-test='attest-result']")!.textContent).toContain("Recorded 1 company driver");
  });
});
