import { describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";

/**
 * Settings → Notifications (Q-AW52, ruled (a) by the owner 2026-09-29). Its one checkbox is
 * `organizations.notifications_enabled`, which every carrier alert reads — it used to be labelled as the
 * anomaly emails alone, so turning it off to stop those silenced the office's stalled-application alert
 * and the rest without a word. Pinned: it is named as the carrier's alerts, and the page says what it stops,
 * including the one alert that ignores it.
 */
const saved = vi.hoisted(() => [] as unknown[]);
vi.mock("@/composables/useOrgSettings", () => ({
  useOrgSettingsQuery: () => ({
    // The row as the page reads it — DOT number and address included, which is what the save must
    // leave alone (SP2).
    data: ref({
      name: "Silvicom Inc",
      dot_number: "1234567",
      address_line1: "1 Main St",
      notifications_enabled: true,
      notification_emails: ["ops@silvicominc.com"],
    }),
    isLoading: ref(false),
  }),
  useSaveOrgNotifications: () => ({ mutateAsync: vi.fn(async (v: unknown) => void saved.push(v)), isPending: ref(false) }),
}));

// The routing section below the form has its own suite (`AlertRoutingSection.test.ts`); here the carrier
// has no Dispatch module, so the page is the form alone, as it was.
vi.mock("@/composables/useModules", () => ({ useModulesQuery: () => ({ data: ref(new Set<string>()) }) }));

// Idle texts to drivers (IDLE-TEXTS IT5, D-IT7): the switch's read and save, faked at the composable.
const idle = vi.hoisted(() => ({ mode: "watch", lineReady: false, saved: [] as string[] }));
vi.mock("@/features/settings/useIdleTextSwitch", async () => {
  const { ref: r } = await import("vue");
  return {
    useIdleTextStatus: () => ({
      data: r({ mode: idle.mode, updatedAt: null, updatedByName: null, lineReady: idle.lineReady }),
      isLoading: r(false),
      isError: r(false),
      isFetching: r(false),
      error: r(null),
      refetch: vi.fn(),
    }),
    useSaveIdleTextMode: () => ({ mutateAsync: vi.fn(async (m: string) => void idle.saved.push(m)), isPending: r(false) }),
  };
});

const NotificationsPage = (await import("@/pages/NotificationsPage.vue")).default;

describe("the carrier's alert switch", () => {
  it("is named as all of the carrier's alerts, not the anomaly emails alone", () => {
    setActivePinia(createPinia());
    const w = mount(NotificationsPage, { global: { stubs: { PageHeader: true } } });
    expect(w.text()).toContain("Send the carrier's alerts");
    expect(w.text()).not.toContain("when high/critical anomalies are detected");
  });

  it("says what it stops — the stalled-application alert among them — and the one alert it does not", () => {
    setActivePinia(createPinia());
    const w = mount(NotificationsPage, { global: { stubs: { PageHeader: true } } });
    for (const alert of [
      "high and critical anomalies",
      "drivers who stopped part-way through an application",
      "driver qualification expirations",
      "the weekly digest",
      "fuel and finance data that has stopped arriving",
      "a stalled Samsara feed",
      "an EFS certificate about to expire",
    ]) {
      expect(w.text(), alert).toContain(alert);
    }
    expect(w.text()).toContain("An EFS certificate that has already expired is emailed even when this is off");
  });
});

/**
 * SP2. This page used to send the whole `organizations` row, "passing the rest through" — without
 * the DOT number or the address, which the save then wrote as null. It now sends its two fields to
 * an endpoint that can write only those.
 */
describe("saving", () => {
  it("sends the two notification fields and nothing else", async () => {
    setActivePinia(createPinia());
    const w = mount(NotificationsPage, { global: { stubs: { PageHeader: true } } });
    await w.find("form").trigger("submit");
    await flushPromises();
    expect(saved).toEqual([{ notifications_enabled: true, notification_emails: ["ops@silvicominc.com"] }]);
  });
});

describe("idle texts to drivers (D-IT7)", () => {
  it("offers Off, Watch and On, and keeps On closed while the driver number waits on the carriers", async () => {
    setActivePinia(createPinia());
    idle.lineReady = false;
    const w = mount(NotificationsPage, { global: { stubs: { PageHeader: true } } });
    await flushPromises();
    const card = w.get("[data-testid=idle-texts-switch]");
    expect(card.text()).toContain("Idle texts to drivers");
    expect(card.text()).toContain("waits on the carriers' approval");
    const radios = card.findAll("input[type=radio]");
    expect(radios).toHaveLength(3);
    expect((radios[2]!.element as HTMLInputElement).disabled).toBe(true);
    expect((radios[1]!.element as HTMLInputElement).checked).toBe(true);
  });

  it("saves the mode picked once the number is set up", async () => {
    setActivePinia(createPinia());
    idle.lineReady = true;
    idle.saved.length = 0;
    const w = mount(NotificationsPage, { global: { stubs: { PageHeader: true } } });
    await flushPromises();
    const on = w.get("[data-testid=idle-texts-switch]").findAll("input[type=radio]")[2]!;
    expect((on.element as HTMLInputElement).disabled).toBe(false);
    await on.setValue(true);
    await flushPromises();
    expect(idle.saved).toEqual(["on"]);
  });
});

