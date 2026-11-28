import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import type { DriverDetail } from "@silvicom/shared";
import SharedLoginSwitch from "@/features/roster/SharedLoginSwitch.vue";

/**
 * The driver page's "Shared login, not a person" switch (WARNING-DESK-V2-PLAN Q-WD17): shown to a roster
 * manager only, and a flip sends that one field — never the card's other fields.
 */
const save = vi.hoisted(() => ({ isPending: { value: false }, mutateAsync: vi.fn(async (_v: unknown) => ({ driver: {} })) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const session = vi.hoisted(() => ({ manages: true }));
vi.mock("@/composables/useDrivers", () => ({ useUpdateDriverProfile: () => save }));
vi.mock("@/stores/toast", () => ({ useToastStore: () => toast }));
vi.mock("@/stores/session", () => ({ useSessionStore: () => ({ can: (s: string) => s === "roster" && session.manages }) }));

const driver = { id: "d-1", full_name: "Mechanic On The Road", is_shared_login: false } as unknown as DriverDetail;

beforeEach(() => {
  save.mutateAsync.mockClear();
  session.manages = true;
});

describe("SharedLoginSwitch", () => {
  it("sends only is_shared_login when a roster manager flips it", async () => {
    const w = mount(SharedLoginSwitch, { props: { driver } });
    await w.get("[role='switch']").trigger("click");
    await flushPromises();
    expect(save.mutateAsync).toHaveBeenCalledWith({ id: "d-1", input: { is_shared_login: true } });
    expect(toast.success).toHaveBeenCalled();
  });

  it("is not shown to somebody who cannot manage the roster — the API would refuse them", () => {
    session.manages = false;
    expect(mount(SharedLoginSwitch, { props: { driver } }).find("[data-test='shared-login']").exists()).toBe(false);
  });
});
