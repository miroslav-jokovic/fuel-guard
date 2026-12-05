import { describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { AppCallout } from "@silvicom/ui";
import type { Driver } from "@silvicom/shared";
import DriverForm from "@/features/roster/DriverForm.vue";

// The date of birth is judged against the carrier's day; the form reads the org's zone through vue-query.
vi.mock("@/composables/useOrgTimezone", () => ({ useOrgToday: () => () => "2026-12-05" }));

/**
 * The claim warning (R6a, D-ROS4).
 *
 * On a row telematics owns — 282 of 287 live drivers when this was written — editing a name or a
 * phone claims the driver away from the sync PERMANENTLY, and editing the field back does not undo
 * it. That is the decision D-ROS1 is built on, so the person doing it has to be told BEFORE Save,
 * not in a toast afterwards.
 *
 * The warning has to be true of THIS edit, not of this driver: a permanent banner on every synced
 * row would be wallpaper, and wallpaper is what people stop reading.
 */
const driver = (over: Partial<Driver> = {}): Driver =>
  ({
    id: "d-1", org_id: "o", user_id: null, full_name: "Marcus Reyes", employee_id: "D-104",
    phone: "5558675309", status: "active", samsara_driver_id: "s-1", samsara_username: "marcus",
    current_hos_status: null, current_hos_vehicle: null, current_hos_at: null, current_location: null,
    app_username: null, app_access_enabled: null, created_at: "", updated_at: "", archived_at: null,
    identity_source: "samsara", ...over,
  }) as Driver;

const mountForm = (d: Driver | null) => mount(DriverForm, { props: { driver: d } });
// Found by its words, not its tag: the warning is an AppCallout since D-US3, not a hand-tinted <p>.
const warning = (w: ReturnType<typeof mountForm>) =>
  w.findAllComponents(AppCallout).find((c) => c.text().includes("claims"));

const typeInto = async (w: ReturnType<typeof mountForm>, index: number, value: string) => {
  await w.findAll("input")[index]!.setValue(value);
};

describe("DriverForm — the claim warning", () => {
  it("says nothing until something has actually changed", () => {
    expect(warning(mountForm(driver()))).toBeUndefined();
  });

  it("warns when an identity field changes on a telematics-owned row", async () => {
    const w = mountForm(driver());
    await typeInto(w, 0, "Marcus Reyez");
    expect(warning(w)?.text()).toContain("claims Marcus Reyes from the samsara sync");
    // …and says the part that matters: it does not undo.
    expect(warning(w)?.text()).toContain("does not undo");
  });

  it("does not warn for a field the sync does not own", async () => {
    // `employee_id` is the office's own; changing it claims nothing.
    const w = mountForm(driver());
    await typeInto(w, 1, "D-999");
    expect(warning(w)).toBeUndefined();
  });

  it("does not warn on a row the office already owns", async () => {
    const w = mountForm(driver({ identity_source: "manual" }));
    await typeInto(w, 0, "Marcus Reyez");
    expect(warning(w)).toBeUndefined();
  });

  it("does not warn when creating a driver, which claims nothing from anybody", async () => {
    const w = mountForm(null);
    await typeInto(w, 0, "New Person");
    expect(warning(w)).toBeUndefined();
  });

  it("goes away again if the edit is reverted before saving", async () => {
    const w = mountForm(driver());
    await typeInto(w, 0, "Marcus Reyez");
    expect(warning(w)).toBeDefined();
    await typeInto(w, 0, "Marcus Reyes");
    expect(warning(w)).toBeUndefined();
  });
});

/**
 * The driver page's Edit driver drawer passes the full record (DRIVER-PAGE-REDESIGN-PLAN D-DP6, DP5):
 * the form then also edits the office's own fields and the date of birth — what the retired inline
 * form and `ScreeningIdentityCard` held — and hands back only what changed.
 */
const detail = (over: Record<string, unknown> = {}) =>
  ({
    ...driver({ identity_source: "manual" }), phone_alt: "5550000000", emergency_contact_name: "Ana Reyes",
    emergency_contact_phone: null, emergency_contact_relation: "Sister", eld_id: null, date_of_birth: "1974-10-30",
    ...over,
  }) as never;
const mountDetail = (d = detail(), lifecycle = true) =>
  mount(DriverForm, { props: { driver: d, detail: d, lifecycle } });
const submitted = async (w: ReturnType<typeof mountDetail>) => {
  await w.find("form").trigger("submit");
  return w.emitted("submit")?.[0] as [unknown, Record<string, unknown> | null] | undefined;
};

describe("DriverForm — the record's own fields, from the driver page (D-DP6)", () => {
  it("draws no contact or date-of-birth inputs for the roster's list row, which does not carry them", () => {
    const w = mountForm(driver());
    expect(w.text()).not.toContain("Alternate phone");
    expect(w.text()).not.toContain("Date of birth");
  });

  it("offers exactly the shared office list, so the warned and unwarned sections cannot drift", () => {
    const w = mountDetail();
    for (const label of ["Alternate phone", "Emergency contact", "Relationship", "Emergency contact phone", "ELD id", "Date of birth"]) {
      expect(w.text()).toContain(label);
    }
  });

  it("hands back nothing extra when no record field changed", async () => {
    const [, more] = (await submitted(mountDetail()))!;
    expect(more).toBeNull();
  });

  it("hands back only the field that changed, a cleared one as null", async () => {
    const w = mountDetail();
    const alt = w.findAll("input").find((i) => i.element.value === "5550000000")!;
    await alt.setValue("  ");
    const [, more] = (await submitted(w))!;
    expect(more).toEqual({ phone_alt: null });
  });

  it("refuses a date of birth in the future and submits nothing", async () => {
    const w = mountDetail();
    // Through the date field's own v-model, the way the picker reports a chosen day.
    w.findComponent({ name: "AppDateField" }).vm.$emit("update:modelValue", "2030-01-01");
    await w.vm.$nextTick();
    expect(await submitted(w)).toBeUndefined();
  });

  it("hands back a corrected date of birth", async () => {
    const w = mountDetail();
    w.findComponent({ name: "AppDateField" }).vm.$emit("update:modelValue", "1975-01-02");
    await w.vm.$nextTick();
    const [, more] = (await submitted(w))!;
    expect(more).toEqual({ date_of_birth: "1975-01-02" });
  });

  it("shows the status read-only to a reader who may not change it", () => {
    const w = mountDetail(detail(), false);
    expect(w.findComponent({ name: "AppSelect" }).props("disabled")).toBe(true);
  });
});

/**
 * The email in the Edit driver drawer (OPERATIONS-ORCHESTRATOR-PLAN D-ORC114/115). McLeod writes it from a
 * 28-character field, so typing one claims that field from the sweep; the hint says so only once it is
 * changed, and a domain cut short is refused by the shared rule before the Save. Synthetic addresses only.
 */
describe("DriverForm — the email, which McLeod writes (D-ORC114)", () => {
  const cut = () => detail({ email: "amy.able.driver1975@gmail.co", email_source: "mcleod" });
  const emailInput = (w: ReturnType<typeof mountDetail>) => w.find("[data-test=driver-form-email]");

  it("refuses a domain cut short, with the likely fix, and submits nothing", async () => {
    const w = mountDetail(cut());
    expect(await submitted(w)).toBeUndefined();
    expect(w.text()).toContain('probably "gmail.com"');
  });

  it("hands back the corrected email, and says McLeod stops changing it only once it is changed", async () => {
    const w = mountDetail(cut());
    expect(w.text()).not.toContain("McLeod no longer changes");
    await emailInput(w).setValue("amy.able.driver1975@gmail.com");
    expect(w.text()).toContain("Once saved, McLeod no longer changes this email.");
    const [, more] = (await submitted(w))!;
    expect(more).toEqual({ email: "amy.able.driver1975@gmail.com" });
  });

  it("a cleared email goes back as null, which hands it back to McLeod", async () => {
    const w = mountDetail(detail({ email: "dee@example.org", email_source: "manual" }));
    await emailInput(w).setValue("");
    expect(w.text()).toContain("McLeod fills it again");
    const [, more] = (await submitted(w))!;
    expect(more).toEqual({ email: null });
  });
});
