import { beforeEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import { driverEmailCutOff } from "@silvicom/shared";
import type { DriverConsentFormState, DriverContactConsentView, DriverDetail } from "@silvicom/shared";
import DriverContactConsent from "@/features/roster/DriverContactConsent.vue";

/**
 * "Record verbal consent" on the driver page (ORC-CN0, Q-ORC45 (a)): the office reads the filed script and the calls
 * question, ticks what the driver said yes to, and the two answers go as two flags — never one.
 */
const view = (o: Partial<DriverContactConsentView> = {}): DriverContactConsentView => ({
  phone: "+17085550100",
  texts: { state: "none", at: null, method: null },
  calls: { state: "none", at: null, method: null },
  lineStopped: false,
  // The API's script for this carrier (audit SHOULD-FIX): the page shows these words, never its own copy.
  script: {
    texts: { read: "\"This is [your name] from Silvicom Inc. … Reply STOP to end, HELP for help. Do you agree?\"", confirm: "They agreed to texts.", version: "texts-v9" },
    calls: { read: "\"And may we also call you with an automated assistant?\"", confirm: "They agreed to calls.", version: "calls-v9" },
  },
  ...o,
});
const state = vi.hoisted(() => ({ data: null as unknown, manages: true, views: true }));
const record = vi.hoisted(() => ({ isPending: { value: false }, mutateAsync: vi.fn(async (_v: unknown) => ({})) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const makeLink = vi.hoisted(() => ({ isPending: { value: false }, mutateAsync: vi.fn(async (_id: string) => ({ url: "https://360.example/consent/Abcdefghijklmnopqrstuv_-", expiresAt: "2027-01-03T15:00:00Z" })) }));
const sendForm = vi.hoisted(() => ({ isPending: { value: false }, mutateAsync: vi.fn(async (_id: string) => ({ status: "sent", sentTo: "dana@x.test" })) }));
const stopRec = vi.hoisted(() => ({ isPending: { value: false }, mutateAsync: vi.fn(async (_v: unknown) => ({})) }));
vi.mock("@/composables/useDriverContactConsent", () => ({
  useDriverContactConsent: () => ({ data: ref(state.data), isError: ref(false) }),
  useRecordVerbalConsent: () => record,
  useRecordOfficeStop: () => stopRec,
  useMakeConsentLink: () => makeLink,
  useSendConsentForm: () => sendForm,
}));
vi.mock("@/stores/toast", () => ({ useToastStore: () => toast }));
vi.mock("@/stores/session", () => ({ useSessionStore: () => ({ can: () => state.manages, canView: () => state.views }) }));

const driver = { id: "d-1", full_name: "Dana Driver", email: "dana@x.test", email_source: "mcleod" } as unknown as DriverDetail;
const withEmail = (email: string | null, email_source: "mcleod" | "manual" | null = "mcleod") => ({ ...driver, email, email_source }) as DriverDetail;

beforeEach(() => {
  state.data = view();
  state.manages = true;
  state.views = true;
  record.mutateAsync.mockClear();
});

describe("DriverContactConsent", () => {
  it("shows each channel's standing, and the script to read once the office starts recording", async () => {
    state.data = view({ texts: { state: "granted", at: "2026-12-04T15:00:00Z", method: "verbal" } });
    const w = mount(DriverContactConsent, { props: { driver } });
    expect(w.text()).toContain("Agreed");
    expect(w.text()).toContain("Not asked");
    await w.get("[data-test='record-consent']").trigger("click");
    expect(w.get("[data-test='consent-script']").text()).toContain("from Silvicom Inc.");
    expect(w.get("[data-test='consent-calls-question']").text()).toContain("automated assistant");
  });

  it("sends texts and calls as two answers — a calls-only yes stays calls-only", async () => {
    const w = mount(DriverContactConsent, { props: { driver } });
    await w.get("[data-test='record-consent']").trigger("click");
    expect(w.get("[data-test='consent-save']").attributes("disabled")).toBeDefined();
    await w.get("input[data-test='consent-calls']").setValue(true);
    await w.get("[data-test='consent-save']").trigger("click");
    await flushPromises();
    // The versions of the words on screen go back with the answer, so the API can refuse words that moved.
    expect(record.mutateAsync).toHaveBeenCalledWith({ driverId: "d-1", input: { texts: false, calls: true, versions: { texts: "texts-v9", calls: "calls-v9" } } });
    expect(toast.success).toHaveBeenCalled();
  });

  it("shows the standing but no button to somebody who cannot manage Dispatch, and nothing to somebody who cannot see it", () => {
    state.manages = false;
    const w = mount(DriverContactConsent, { props: { driver } });
    expect(w.find("[data-test='contact-consent']").exists()).toBe(true);
    expect(w.find("[data-test='record-consent']").exists()).toBe(false);
    state.views = false;
    expect(mount(DriverContactConsent, { props: { driver } }).find("[data-test='contact-consent']").exists()).toBe(false);
  });

  it("never crashes the driver page: loading shows no standing, a missing channel or malformed answer reads as \"could not read\"", () => {
    state.data = null;
    const loading = mount(DriverContactConsent, { props: { driver } });
    expect(loading.find("[data-test='contact-consent']").exists()).toBe(true);
    expect(loading.text()).not.toContain("Could not read");
    const { script: _script, ...noScript } = view();
    for (const bad of [{}, { texts: { state: "granted", at: null, method: null } }, "<html>", noScript]) {
      state.data = bad;
      expect(mount(DriverContactConsent, { props: { driver } }).text()).toContain("Could not read the consent");
    }
  });

  it("hands the office a link to the signed form, to copy — never a send button (ORC-CN1)", async () => {
    const w = mount(DriverContactConsent, { props: { driver } });
    await w.get("[data-test='make-consent-link']").trigger("click");
    await flushPromises();
    expect(makeLink.mutateAsync).toHaveBeenCalledWith("d-1");
    expect(w.get("[data-test='consent-link-url']").text()).toContain("/consent/");
    expect(w.get("[data-test='consent-link']").text()).toContain("Do not text it");
  });

  it("offers no form link for a driver without a mobile number", () => {
    state.data = view({ phone: null });
    const w = mount(DriverContactConsent, { props: { driver } });
    expect(w.get("[data-test='make-consent-link']").attributes("disabled")).toBeDefined();
  });

  it("anybody who sees the row can record that the driver asked us to stop, per channel (B4)", async () => {
    state.manages = false;
    const w = mount(DriverContactConsent, { props: { driver } });
    await w.get("[data-test='office-stop']").trigger("click");
    expect(w.get("[data-test='stop-panel']").text()).toContain("+17085550100");
    await w.get("input[data-test='stop-texts']").setValue(true);
    await w.get("[data-test='stop-save']").trigger("click");
    await flushPromises();
    expect(stopRec.mutateAsync).toHaveBeenCalledWith({ driverId: "d-1", input: { texts: true, calls: false, said: "" } });
  });

  describe("Send form (ORC-CN1b, D-ORC80)", () => {
    const form = (o: Partial<DriverConsentFormState> = {}): DriverConsentFormState =>
      ({ status: "not_sent", sentTo: null, sentAt: null, openedAt: null, signedAt: null, expiresAt: null, ...o });

    it("emails the driver a link and says where the form stands", async () => {
      state.data = view({ form: form({ status: "opened", openedAt: "2026-12-04T15:00:00Z", sentTo: "dana@x.test" }) });
      const w = mount(DriverContactConsent, { props: { driver } });
      expect(w.get("[data-test='consent-form-status']").text()).toContain("Opened, not signed");
      expect(w.get("[data-test='send-consent-form']").text()).toBe("Send form again");
      await w.get("[data-test='send-consent-form']").trigger("click");
      await flushPromises();
      expect(sendForm.mutateAsync).toHaveBeenCalledWith("d-1");
      expect(toast.success).toHaveBeenCalledWith("Form sent", "Emailed to dana@x.test");
    });

    it("is off for a driver with no email, and gone once they signed", () => {
      state.data = view({ form: form() });
      expect(mount(DriverContactConsent, { props: { driver: withEmail(null) } }).get("[data-test='send-consent-form']").attributes("disabled")).toBeDefined();
      state.data = view({ form: form({ status: "signed", signedAt: "2026-12-04T15:00:00Z" }) });
      const w = mount(DriverContactConsent, { props: { driver } });
      expect(w.find("[data-test='send-consent-form']").exists()).toBe(false);
      expect(w.get("[data-test='consent-form-status']").text()).toContain("Signed");
    });

    /**
     * ORC-CN1e: the panel's address is the driver page's own driver row — the one the Contact card shows and Edit
     * corrects — and its warning is the card's rule (`driverEmailCutOff`), so the two can never disagree.
     */
    it("names the address Send emails, from the driver row the Contact card shows", () => {
      state.data = view({ form: form() });
      expect(mount(DriverContactConsent, { props: { driver } }).get("[data-test='consent-form-to']").text()).toBe("Send form emails dana@x.test");
    });

    it("a cut-off address turns Send off with the Contact card's sentence; the office's own typed 28 characters does not", () => {
      state.data = view({ form: form() });
      const cut = mount(DriverContactConsent, { props: { driver: withEmail("dana1975@gmail.co") } });
      const why = driverEmailCutOff("dana1975@gmail.co", "mcleod")!;
      expect(cut.get("[data-test='send-consent-form']").attributes("disabled")).toBeDefined();
      expect(cut.get("[data-test='send-consent-form']").attributes("title")).toBe(why);
      expect(cut.get("[data-test='consent-email-cut-off']").text()).toContain(why);
      expect(cut.find("[data-test='consent-form-to']").exists()).toBe(false);

      const at28 = "abcdefghijklmnop@example.org";
      expect(mount(DriverContactConsent, { props: { driver: withEmail(at28, "mcleod") } }).find("[data-test='consent-email-cut-off']").exists()).toBe(true);
      const typed = mount(DriverContactConsent, { props: { driver: withEmail(at28, "manual") } });
      expect(typed.find("[data-test='consent-email-cut-off']").exists()).toBe(false);
      expect(typed.get("[data-test='send-consent-form']").attributes("disabled")).toBeUndefined();
    });
  });
});
