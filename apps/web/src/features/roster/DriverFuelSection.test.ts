import { describe, expect, it, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { VueQueryPlugin, QueryClient } from "@tanstack/vue-query";
import { FactList } from "@silvicom/ui";
import DriverFuelSection from "./DriverFuelSection.vue";

/**
 * The driver page's Fuel tab (DRIVER-PAGE-REDESIGN-PLAN D-DP8). Both claims moved here from
 * `DriverDetailPage.test.ts` with the panels they pin, unchanged in substance:
 *
 *   • D-US6: each fuel figure is paired with its label, and a figure whose list has not answered is a
 *     dash, never a "0" — a count of an unread list is not zero.
 *   • F10 (US6b): a failed fills read is not a driver with no fills — it says it could not load, with a
 *     Retry, where it drew "Not enough valid data to chart MPG yet" and "No anomalies" before.
 *
 * The fills read here never answers (`order` resolves nothing usable) or throws (no `range`), which is
 * the fixture each claim needs.
 */
const reads = vi.hoisted(() => ({ fails: false }));
vi.mock("@/lib/supabase", () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            order: () => ({
              order: () => ({
                range: () => (reads.fails ? Promise.reject(new Error("refused")) : new Promise(() => {})),
              }),
            }),
          }),
        }),
        in: () => ({ neq: () => ({ order: async () => ({ data: [], error: null }) }) }),
      }),
    }),
  },
}));
vi.mock("@/features/anomalies/useDetectionEpoch", async () => {
  const { ref } = await import("vue");
  return {
    useDetectionEpoch: () => ({ epoch: ref(null), ready: ref(true), isError: ref(false), isFetching: ref(false), refetch: vi.fn() }),
    afterReset: (q: unknown) => q,
    epochGated: (q: { isError: unknown; isFetching: unknown; refetch: unknown; isPending: unknown }) => q,
  };
});

const STUBS = { BaseChart: { template: "<div />" }, DataTable: { template: "<table />" } };
async function mountFuel() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const w = mount(DriverFuelSection, {
    props: { driverId: "d-1" },
    global: { plugins: [[VueQueryPlugin, { queryClient }]], stubs: STUBS },
  });
  await flushPromises();
  return w;
}

describe("DriverFuelSection — the fuel facts (D-US6)", () => {
  it("pairs each fuel figure with its label, and a dash for an MPG no fill can give", async () => {
    reads.fails = false;
    const w = await mountFuel();
    const facts = w.findComponent(FactList);
    expect(facts.findAll("dt").map((d) => d.text())).toEqual(["Fills", "Gallons", "MPG on this driver's fills", "Open anomalies"]);
    const [fills, gallons, mpg, open] = facts.findAll("dd").map((d) => d.text());
    expect([fills, gallons, open]).toEqual(["—", "—", "—"]);
    expect(mpg!.startsWith("—")).toBe(true);
  });
});

describe("DriverFuelSection — a failed fills read is not a driver with no fills (F10)", () => {
  it("says the fills and the anomalies could not be loaded, each with a Retry", async () => {
    reads.fails = true;
    const w = await mountFuel();
    expect(w.text()).toContain("Could not load the fills.");
    expect(w.text()).toContain("Could not load the anomalies.");
    expect(w.text()).not.toContain("Not enough valid data to chart MPG yet");
    expect(w.text()).not.toContain("No anomalies.");
    expect(w.findAll("button").filter((b) => b.text() === "Retry").length).toBeGreaterThanOrEqual(2);
  });
});
