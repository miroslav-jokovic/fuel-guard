import { describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { defineComponent, h, ref } from "vue";
import type { RepairWorkOrderDto, RepairWorkOrderRunResponse } from "@silvicom/shared";

/**
 * The run drawer of a "Stuck — not in FleetPal" order (D-RW66 (c)): where the run stands in words, and its steps with
 * repeats folded, read-only. The data hook is stubbed; the API's `routes.test.ts` pins the wire.
 */
const data = ref<RepairWorkOrderRunResponse | undefined>(undefined);
vi.mock("@/features/maintenance/useRepairWorkOrders", async () => {
  const { ref: r } = await import("vue");
  return { useRepairWorkOrderRunQuery: () => ({ data, isLoading: r(false), error: r(null), refetch: vi.fn() }) };
});
vi.mock("@/components/SlideOver.vue", () => ({
  default: defineComponent({ props: { open: Boolean, title: String }, setup: (p, { slots }) => () => h("div", [h("h2", p.title), slots.default?.(), h("footer", slots.footer?.())]) }),
}));

const Drawer = (await import("./RepairRunDrawer.vue")).default;

const order = { id: "o1", status: "approved", unit: { kind: "truck", id: "t", number: "702" } } as unknown as RepairWorkOrderDto;
const step = (at: string, o: Record<string, unknown> = {}) => ({
  id: at, kind: "act", outcome: "error", holdReason: null, stepKey: "act", attempt: 1, mode: "on", principal: null, actionId: null, createdAt: at, detail: {}, worker: null, ...o,
});

describe("RepairRunDrawer", () => {
  it("says where the run stands in words and folds repeated steps into one row with a count", () => {
    data.value = {
      timeline: {
        run: { id: "r1", playbookKey: "repair_work_orders", playbookVersion: 1, state: "held", outcome: null, reason: "attempts_exhausted", dueAt: "2026-12-09T10:00:00.000Z", createdAt: "2026-12-09T10:00:00.000Z", endedAt: "2026-12-09T11:00:00.000Z" },
        steps: [step("2026-12-09T10:00:00.000Z"), step("2026-12-09T10:05:00.000Z"), step("2026-12-09T10:10:00.000Z")],
        truncated: false,
      },
      holdLabels: {},
    } as unknown as RepairWorkOrderRunResponse;
    const w = mount(Drawer, { props: { order } });
    expect(w.text()).toContain("Why Truck 702's work order is not in FleetPal");
    expect(w.text()).toContain("Held — Ran out of attempts");
    expect(w.findAll("ol li")).toHaveLength(1);
    expect(w.find("ol li").text()).toContain("(×3)");
  });
});
