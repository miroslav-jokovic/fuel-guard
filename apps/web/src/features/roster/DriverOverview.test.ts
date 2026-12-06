import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import DriverOverview from "./DriverOverview.vue";

/**
 * The driver page's Overview cards (DRIVER-PAGE-REDESIGN-PLAN D-DP6, DP5): read-only facts, pay only
 * for a roster manager (Q-DP4 (a)), the date of birth masked behind Show (Q-DP5 (a)), and the
 * screening gap said on the card where it is fixed.
 */
const base = {
  id: "d-1", full_name: "Dana Whitfield", phone: "5555550100", phone_alt: null, email: "dana.w@example.test",
  address_line1: "1 Road", address_line2: null, city: "Joliet", state: "IL", postal_code: "60432",
  emergency_contact_name: "Ana Whitfield", emergency_contact_relation: "Sister", emergency_contact_phone: "5555550199",
  employee_id: "E12", driver_type: "company", hire_date: "2024-03-12", termination_date: null,
  pay_type: "mileage", pay_rate: 0.62, per_diem: true, settlement_company: "Acme Settlements",
  cdl_number: "X1", cdl_state: "LA", cdl_class: "A", cdl_issued_at: null, cdl_expires_at: "2027-06-03",
  cdl_restrictions: null, medical_card_expires_at: "2027-01-10", medical_examiner_name: null, medical_registry_number: null,
  date_of_birth: "1974-10-30", is_shared_login: false,
};
const STUBS = { SharedLoginSwitch: true, DriverContactConsent: true };
const mountOverview = (over: Record<string, unknown> = {}, props: Record<string, unknown> = {}) =>
  mount(DriverOverview, { props: { driver: { ...base, ...over } as never, canEdit: true, canSeePay: true, ...props }, global: { stubs: STUBS } });

describe("DriverOverview", () => {
  it("reads the contact a dispatcher comes here for, including the emergency contact", () => {
    const card = mountOverview().find("[data-test=overview-contact]");
    expect(card.text()).toContain("dana.w@example.test");
    expect(card.text()).toContain("1 Road, Joliet, IL 60432");
    expect(card.text()).toContain("Ana Whitfield · Sister");
  });

  it("shows pay in its own unit to a roster manager", () => {
    const card = mountOverview().find("[data-test=overview-employment]");
    expect(card.text()).toContain("$0.62 a mile");
    expect(card.text()).toContain("Acme Settlements");
  });

  it("shows no pay to anybody else (Q-DP4)", () => {
    const card = mountOverview({}, { canSeePay: false }).find("[data-test=overview-employment]");
    expect(card.text()).not.toContain("Pay");
    expect(card.text()).not.toContain("0.62");
  });

  it("masks the date of birth until Show (Q-DP5)", async () => {
    const w = mountOverview();
    const card = w.find("[data-test=overview-licence]");
    expect(card.text()).toContain("••/••/1974");
    expect(card.text()).not.toContain("10/30/1974");
    await card.findAll("button").find((b) => b.text() === "Show")!.trigger("click");
    expect(card.text()).toContain("10/30/1974");
  });

  it("says what screening still lacks, on the card where it is fixed", () => {
    const w = mountOverview({ date_of_birth: null, cdl_number: null });
    expect(w.find("[data-test=screening-gaps]").text()).toContain("no date of birth, licence number");
    expect(mountOverview().find("[data-test=screening-gaps]").exists()).toBe(false);
  });

  it("offers Edit only to a reader who may edit, and every Edit opens the one drawer", async () => {
    expect(mountOverview({}, { canEdit: false }).findAll("button").some((b) => b.text() === "Edit")).toBe(false);
    const w = mountOverview();
    const edits = w.findAll("button").filter((b) => b.text() === "Edit");
    expect(edits).toHaveLength(3);
    await edits[2]!.trigger("click");
    expect(w.emitted("edit")).toHaveLength(1);
  });

  it("says who wrote the email, and warns on the contact card when McLeod cut it off (D-ORC114/115)", () => {
    const card = mountOverview({ email: "amy.able.driver1975@gmail.co", email_source: "mcleod" }).find("[data-test=overview-contact]");
    expect(card.find("[data-test=driver-email-source]").text()).toBe("From McLeod");
    expect(card.find("[data-test=driver-email-problem]").text()).toContain('probably "gmail.com"');
  });

  it("raises no warning for a whole address, and none for a missing one, whose dash says it", () => {
    expect(mountOverview({ email_source: "manual" }).find("[data-test=driver-email-problem]").exists()).toBe(false);
    const none = mountOverview({ email: null, email_source: null });
    expect(none.find("[data-test=driver-email-problem]").exists()).toBe(false);
    expect(none.find("[data-test=driver-email-source]").exists()).toBe(false);
  });
});
