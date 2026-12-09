import { describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia } from "pinia";
import { computed, defineComponent, h } from "vue";
import type { RepairWorkOrderDto } from "@silvicom/shared";
import { AppDateTimeField } from "@silvicom/ui";

/**
 * The 360 repair work order drawer and FleetPal's three fields (REPAIR-WORKER-PLAN D-RW33, migration 0742):
 *
 *   1. While priority, repair class or start time is empty, Approve is disabled and the callout names what is
 *      missing — 0742 would refuse it anyway; the screen says so before the click.
 *   2. With all three set, Approve is offered.
 *   3. Edit sends the three, the start time as the instant it names on the carrier's clock (D-PREC5).
 *
 * The data hooks are stubbed: the API's own tests (`workOrders/routes.test.ts`) pin the wire.
 */
const edits = vi.hoisted(() => [] as unknown[]);
vi.mock("@/features/maintenance/useRepairWorkOrders", () => {
  const write = (sink?: unknown[]) => ({ mutateAsync: vi.fn(async (v: unknown) => { sink?.push(v); return {}; }) });
  return {
    useCanApproveWorkOrders: () => computed(() => true),
    useApproveRepairWorkOrder: () => write(),
    useRejectRepairWorkOrder: () => write(),
    useEditRepairWorkOrder: () => write(edits),
  };
});
vi.mock("@/composables/useOrgTimezone", () => ({ useOrgTimezone: () => ({ zone: computed(() => "America/Chicago") }) }));
vi.mock("@/components/SlideOver.vue", () => ({
  default: defineComponent({
    props: { open: Boolean, title: String },
    setup: (_p, { slots }) => () => h("div", [slots.default?.(), h("footer", slots.footer?.())]),
  }),
}));

const Drawer = (await import("./RepairWorkOrderDrawer.vue")).default;

const order = (o: Partial<RepairWorkOrderDto> = {}): RepairWorkOrderDto => ({
  id: "50000000-0000-4000-8000-00000000000a",
  status: "awaiting_approval",
  version: 3,
  unit: { kind: "truck", id: "t", number: "702" },
  workPlace: "own_shop",
  vendorPlace: null,
  fleetpalVendorLocationId: null,
  jobLines: [{ componentFleetpalId: "cmp-1", description: "Replace left steer tire", amount: 412.5 }],
  estimate: 412.5,
  approvedAmount: null,
  bill: null,
  priority: null,
  repairPriorityClass: "EMERGENCY",
  started: null,
  source: "case",
  breakdownId: null,
  draftedBy: { kind: "run", name: null },
  approvedAt: null,
  approvedBy: null,
  fleetpalWorkOrderId: null,
  createdAt: "2026-12-08T15:00:00.000Z",
  updatedAt: "2026-12-08T15:00:00.000Z",
  ...o,
});

const mountWith = (o: RepairWorkOrderDto) => mount(Drawer, { props: { order: o }, global: { plugins: [createPinia()] } });
const button = (w: ReturnType<typeof mountWith>, text: string) => w.findAll("button").find((b) => b.text() === text)!;

describe("RepairWorkOrderDrawer — FleetPal's three fields (D-RW33)", () => {
  it("disables Approve and names what is missing while any of the three is empty", () => {
    const w = mountWith(order());
    expect(button(w, "Approve").attributes("disabled")).toBeDefined();
    expect(w.text()).toContain("Before approving, set the priority and when the work began in Edit");
    expect(w.text()).toContain("Emergency — roadside or breakdown");
  });

  it("offers Approve once all three are set", () => {
    const w = mountWith(order({ priority: "HIGH", started: "2026-12-08T20:30:00.000Z" }));
    expect(button(w, "Approve").attributes("disabled")).toBeUndefined();
    expect(w.text()).not.toContain("Before approving");
  });

  it("Edit sends the three, the start time typed on the carrier's clock as the instant it names", async () => {
    const w = mountWith(order({ priority: "HIGH", started: "2026-12-08T20:30:00.000Z" }));
    await button(w, "Edit").trigger("click");
    // 20:30Z is 14:30 in Chicago in December (CST, UTC-6).
    expect(w.findComponent(AppDateTimeField).props("modelValue"), "shown on Chicago's clock, not the browser's or UTC").toBe("2026-12-08T14:30");
    await w.find("form#rwo-edit").trigger("submit");
    await flushPromises();
    expect(edits.at(-1)).toMatchObject({ edit: { version: 3, priority: "HIGH", repairPriorityClass: "EMERGENCY", started: "2026-12-08T20:30:00.000Z" } });
  });
});
