import { describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { computed, ref } from "vue";
import { driverPerformanceToQuery } from "@silvicom/shared";

/**
 * F27 (US6b batch 3) — the week reads in the product's date. The browser pass found the report's
 * line and its Week choice printing `2026-10-12 → 2026-10-18`, the raw ISO the reads hand over.
 */
const live = vi.hoisted(() => ({ rows: [] as unknown[] }));
const row = (driverId: string, driverName: string) => ({
  driverId, driverName, rank: 1, trailingFinal: 80, weekFinal: 80, isWinner: false, safetyScore: 80, efficiencyScore: 80, idleScore: 80,
  safetyPct: 80, efficiencyPct: 80, idlePct: 80, miles: 1000, driveHours: 20, eligible: true, ineligibleReason: null,
});
vi.mock("@/features/drivers/useDriverPerformance", () => ({
  useDriverPerformance: () => ({
    data: ref({ weekStart: "2026-10-12", weekEnd: "2026-10-18", rows: live.rows, methodUsed: "percentile", trailingWeeks: 4 }),
    isLoading: ref(false),
    isError: ref(false),
    isFetching: ref(false),
    refetch: vi.fn(),
  }),
}));
vi.mock("@/features/drivers/useDriverPerformanceWeeks", () => ({
  useDriverPerformanceWeeksList: () => ({ data: ref([{ weekStart: "2026-10-05", weekEnd: "2026-10-11" }]) }),
  useDriverPerformanceWeek: () => ({ data: ref([]), isLoading: ref(false), isError: ref(false), refetch: vi.fn() }),
}));

// The Drivers filter's menu.
vi.mock("@/composables/useRosterOptions", () => ({
  useDriverOptions: () => computed(() => [{ value: "d1", label: "Ana Petrovic" }, { value: "d2", label: "Anabel Ruiz" }]),
}));

import DriverPerformancePage from "./DriverPerformancePage.vue";

async function mountAt(path: string) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/driver-performance", component: { template: "<div/>" }, meta: { title: "Driver Performance" } }],
  });
  await router.push(path);
  await router.isReady();
  const w = mount(DriverPerformancePage, {
    global: { plugins: [router, createPinia()], stubs: { SamsaraFeedLine: true, RouterLink: true } },
  });
  await flushPromises();
  return w;
}

describe("DriverPerformancePage — the week in the product's date (F27)", () => {
  it("says the live week as MM/DD/YYYY, never the ISO it was handed", async () => {
    const t = (await mountAt("/driver-performance")).text();
    expect(t).toContain("10/12/2026 → 10/18/2026 · live");
    expect(t).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  it("says a settled week the same way, in the line and in the Week choice", async () => {
    const w = await mountAt("/driver-performance?week=2026-10-05");
    expect(w.text()).toContain("10/05/2026 → 10/11/2026 · final");
    expect(w.html()).toContain("10/05/2026 → 10/11/2026");
    expect(w.text()).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });
});

describe("DriverPerformancePage — one driver by id (Q-SB5)", () => {
  it("lists only the driver a link names by id, not every name the search box would match", async () => {
    live.rows = [row("d1", "Ana Petrovic"), row("d2", "Anabel Ruiz")];
    const w = await mountAt(`/driver-performance?${new URLSearchParams(driverPerformanceToQuery({ driverIds: ["d1"] }))}`);
    expect(w.text()).toContain("Ana Petrovic");
    expect(w.text()).not.toContain("Anabel Ruiz");
    live.rows = [];
  });
});
