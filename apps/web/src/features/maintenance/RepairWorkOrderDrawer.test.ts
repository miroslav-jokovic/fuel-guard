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
const acts = vi.hoisted(() => ({ submit: [] as unknown[], cancel: [] as unknown[], note: [] as unknown[] }));
vi.mock("@/features/maintenance/useRepairWorkOrders", () => {
  const write = (sink?: unknown[]) => ({ mutateAsync: vi.fn(async (v: unknown) => { sink?.push(v); return {}; }) });
  return {
    useCanApproveWorkOrders: () => computed(() => true),
    useApproveRepairWorkOrder: () => write(),
    useRejectRepairWorkOrder: () => write(),
    useEditRepairWorkOrder: () => write(edits),
    useSubmitRepairWorkOrder: () => write(acts.submit),
    useCancelRepairWorkOrder: () => write(acts.cancel),
    useNoteRepairWorkOrder: () => write(acts.note),
  };
});
// The picker's search is its own (`RepairStorePicker.vue`); here it only hands back the store a person chose.
vi.mock("@/features/maintenance/RepairStorePicker.vue", () => ({
  default: defineComponent({
    props: { modelValue: Object, id: String },
    emits: ["update:modelValue"],
    setup: (_p, { emit }) => () =>
      h("button", { "data-test": "pick-store", type: "button", onClick: () => emit("update:modelValue", { fleetpalId: "fp-loc-1", name: "Interstate Tire 14", vendorName: "Interstate Tire", city: "Joliet", state: "IL" }) }, "pick"),
  }),
}));
vi.mock("@/features/maintenance/RepairComponentPicker.vue", () => ({
  default: defineComponent({
    props: { modelValue: String, id: String },
    emits: ["update:modelValue"],
    setup: (_p, { emit }) => () => h("button", { "data-test": "pick-component", type: "button", onClick: () => emit("update:modelValue", "cmp-9") }, "pick part"),
  }),
}));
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
  fleetpalRun: null,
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

describe("RepairWorkOrderDrawer — a draft that needs details (audit W#7)", () => {
  const unfinished = () =>
    order({
      status: "draft",
      workPlace: null,
      jobLines: [
        { componentFleetpalId: null, description: "Brake chamber", amount: null },
        { componentFleetpalId: "cmp-2", description: "Air line", amount: null },
      ],
      estimate: null,
    });

  it("names what is missing and holds Send for approval until nothing is", () => {
    const w = mountWith(unfinished());
    expect(w.text()).toContain("To send it for approval, it still needs where the work is done, the part for 1 repair and an estimate.");
    expect(button(w, "Send for approval").attributes("disabled")).toBeDefined();
    expect(w.findAll("button").some((b) => b.text() === "Approve"), "a draft is not approved from here").toBe(false);
  });

  it("when only a part is missing, points at Edit, and Edit's picker fills it in the line it saves (W#6)", async () => {
    const w = mountWith(order({ status: "draft", jobLines: [{ componentFleetpalId: null, description: "Brake chamber", amount: 90 }] }));
    expect(w.text()).toContain("Pick each repair's part in Edit.");
    await button(w, "Edit").trigger("click");
    await w.find("[data-test=pick-component]").trigger("click");
    await w.find("form#rwo-edit").trigger("submit");
    await flushPromises();
    expect(edits.at(-1)).toMatchObject({ edit: { jobLines: [{ componentFleetpalId: "cmp-9", description: "Brake chamber", amount: 90 }] } });
  });

  it("sends a whole draft for approval at the version it showed", async () => {
    const w = mountWith(order({ status: "draft", version: 7 }));
    await button(w, "Send for approval").trigger("click");
    await flushPromises();
    expect(acts.submit.at(-1)).toEqual({ id: "50000000-0000-4000-8000-00000000000a", version: 7 });
  });

  it("cancels without a reason, and keeps one when given; a note needs words", async () => {
    const w = mountWith(unfinished());
    await button(w, "Cancel order").trigger("click");
    await button(w, "Cancel work order").trigger("click");
    await flushPromises();
    expect(acts.cancel.at(-1)).toEqual({ id: "50000000-0000-4000-8000-00000000000a", version: 3 });

    const v = mountWith(unfinished());
    await button(v, "Leave a note").trigger("click");
    expect(button(v, "Save note").attributes("disabled")).toBeDefined();
    await v.find("textarea").setValue("Shop says the chamber is on back order");
    await button(v, "Save note").trigger("click");
    await flushPromises();
    expect(acts.note.at(-1)).toEqual({ id: "50000000-0000-4000-8000-00000000000a", version: 3, note: "Shop says the chamber is on back order" });
  });

  it("Edit chooses a FleetPal repair shop, and saving sends the place and the store", async () => {
    const w = mountWith(unfinished());
    await button(w, "Edit").trigger("click");
    const place = w.findAll("select").at(0)!;
    await place.setValue("vendor");
    expect(w.find("button[type=submit]").attributes("disabled"), "a FleetPal shop is named before it can be saved").toBeDefined();
    await w.find("[data-test=pick-store]").trigger("click");
    await w.find("form#rwo-edit").trigger("submit");
    await flushPromises();
    expect(edits.at(-1)).toMatchObject({ edit: { version: 3, workPlace: "vendor", fleetpalVendorLocationId: "fp-loc-1" } });
  });
});
