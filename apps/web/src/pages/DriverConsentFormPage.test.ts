import { beforeEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import type { DriverConsentFormView } from "@silvicom/shared";
import DriverConsentFormPage from "@/pages/DriverConsentFormPage.vue";

/**
 * The driver's signed consent form (ORC-CN1, D-ORC80/81): both boxes start unticked, Sign waits for a box and a name,
 * only the ticked boxes are sent, and a signed link shows what was agreed instead of the form.
 */
const form = (o: Partial<DriverConsentFormView> = {}): DriverConsentFormView => ({
  carrier: "Silvicom Inc",
  firstName: "Dana",
  phoneLast4: "0100",
  words: {
    texts: "Text me at the number ending 0100 about my work for Silvicom Inc. Reply STOP to end, HELP for help.",
    calls: "Call me at the number ending 0100 with an automated assistant (a computer voice).",
    terms: "Saying yes is not a condition of my job.",
  },
  version: "driver-consent-form-2026-12-04",
  signedAt: null,
  agreed: null,
  ...o,
});
const state = vi.hoisted(() => ({ data: null as unknown, isError: false }));
const signing = vi.hoisted(() => ({ isPending: { value: false }, isError: { value: false }, error: { value: null }, mutate: vi.fn() }));
vi.mock("vue-router", () => ({ useRoute: () => ({ params: { token: "Abcdefghijklmnopqrstuv_-" } }) }));
vi.mock("@/composables/useDriverConsentForm", () => ({
  useDriverConsentForm: () => ({ data: ref(state.data), isPending: ref(false), isError: ref(state.isError), error: ref(state.isError ? new Error("This link has expired. Ask the office for a new one.") : null) }),
  useSignDriverConsent: () => signing,
}));

beforeEach(() => {
  state.data = form();
  state.isError = false;
  signing.mutate.mockClear();
});

describe("DriverConsentFormPage", () => {
  it("shows the terms and both boxes unticked; Sign waits for a box and a typed name", async () => {
    const w = mount(DriverConsentFormPage);
    expect(w.text()).toContain("May Silvicom Inc text and call you?");
    expect(w.text()).toContain("ending 0100");
    expect(w.get("[data-testid='words-texts']").text()).toContain("Reply STOP");
    expect((w.get("input[data-testid='box-texts']").element as HTMLInputElement).checked).toBe(false);
    expect((w.get("input[data-testid='box-calls']").element as HTMLInputElement).checked).toBe(false);
    expect(w.get("[data-testid='sign']").attributes("disabled")).toBeDefined();
    await w.get("input[data-testid='box-calls']").setValue(true);
    expect(w.get("[data-testid='sign']").attributes("disabled")).toBeDefined();
    await w.get("input[data-testid='signed-name']").setValue("Dana Q Driver");
    expect(w.get("[data-testid='sign']").attributes("disabled")).toBeUndefined();
  });

  it("sends only what was ticked — a calls-only yes stays calls-only", async () => {
    const w = mount(DriverConsentFormPage);
    await w.get("input[data-testid='box-calls']").setValue(true);
    await w.get("input[data-testid='signed-name']").setValue("  Dana Q Driver ");
    await w.get("[data-testid='consent-form']").trigger("submit");
    await flushPromises();
    expect(signing.mutate).toHaveBeenCalledWith({ texts: false, calls: true, signedName: "Dana Q Driver" });
  });

  it("a signed link shows what was agreed and how to stop, not the form", () => {
    state.data = form({ signedAt: "2026-12-04T18:00:00Z", agreed: { texts: true, calls: false } });
    const w = mount(DriverConsentFormPage);
    expect(w.find("[data-testid='consent-form']").exists()).toBe(false);
    expect(w.get("[data-testid='signed']").text()).toContain("You agreed to texts. You did not agree to automated calls.");
    expect(w.text()).toContain("reply STOP");
  });

  it("a dead link says what to do", () => {
    state.data = null;
    state.isError = true;
    expect(mount(DriverConsentFormPage).get("[data-testid='dead-link']").text()).toContain("Ask the office");
  });
});
