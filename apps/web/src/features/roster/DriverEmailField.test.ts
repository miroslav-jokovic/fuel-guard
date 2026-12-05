import { describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import type { DriverDetail } from "@silvicom/shared";
import DriverEmailField from "@/features/roster/DriverEmailField.vue";

/**
 * The driver's email on the record page (D-ORC114/115). Synthetic addresses only (public repo).
 *
 * What matters: the office SEES the address and who wrote it, is warned by the shared rule when it looks
 * cut off, and a save sends the email alone — the PATCH is what claims the field.
 */
const save = vi.hoisted(() => ({
  mutateAsync: vi.fn(async () => ({ driver: {}, claimedFromTelematics: false, stampedTerminationDate: false, claimedEmail: true })),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const can = vi.hoisted(() => ({ value: true }));

vi.mock("@/composables/useDrivers", () => ({ useUpdateDriverProfile: () => save }));
vi.mock("@/stores/toast", () => ({ useToastStore: () => toast }));
vi.mock("@/stores/session", () => ({ useSessionStore: () => ({ can: () => can.value }) }));

const at28 = `${"a".repeat(28 - "@example.org".length)}@example.org`;
const mountField = (over: Record<string, unknown>) =>
  mount(DriverEmailField, { props: { driver: { id: "d-1", email: null, email_source: null, ...over } as unknown as DriverDetail } });

describe("DriverEmailField", () => {
  it("shows the address and where it came from", () => {
    const w = mountField({ email: "driver@example.com", email_source: "mcleod" });
    expect(w.get('[data-test="driver-email-value"]').text()).toBe("driver@example.com");
    expect(w.get('[data-test="driver-email-source"]').text()).toBe("From McLeod");
    expect(w.find('[data-test="driver-email-problem"]').exists()).toBe(false);
  });

  it("warns when McLeod's value looks cut off, naming the likely domain", () => {
    const w = mountField({ email: "driver@gmail.co", email_source: "mcleod" });
    expect(w.get('[data-test="driver-email-problem"]').text()).toContain('probably "gmail.com"');
  });

  it("warns about a McLeod value at 28 characters, but not once the office typed it", () => {
    expect(mountField({ email: at28, email_source: "mcleod" }).find('[data-test="driver-email-problem"]').exists()).toBe(true);
    const typed = mountField({ email: at28, email_source: "manual" });
    expect(typed.find('[data-test="driver-email-problem"]').exists()).toBe(false);
    expect(typed.get('[data-test="driver-email-source"]').text()).toBe("Typed in 360");
  });

  it("saves the corrected email alone, and refuses a cut-off domain before the request", async () => {
    const w = mountField({ email: "driver@gmail.co", email_source: "mcleod" });
    await w.get('[data-test="driver-email-edit"]').trigger("click");
    const input = w.get('[data-test="driver-email-input"]');
    await input.setValue("driver@yahoo.co");
    expect(w.get('[data-test="driver-email-save"]').attributes("disabled")).toBeDefined();
    await input.setValue("driver@gmail.com");
    await w.get('[data-test="driver-email-save"]').trigger("click");
    expect(save.mutateAsync).toHaveBeenCalledWith({ id: "d-1", input: { email: "driver@gmail.com" } });
  });

  it("offers no edit to somebody who may not write the roster", () => {
    can.value = false;
    expect(mountField({ email: "driver@example.com" }).find('[data-test="driver-email-edit"]').exists()).toBe(false);
    can.value = true;
  });
});
