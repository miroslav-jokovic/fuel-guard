import { describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { defineComponent, h, nextTick, ref } from "vue";
import type { FleetpalComponentSearchResponse } from "@silvicom/shared";

/**
 * A job line's part picker (W#6): FleetPal's components by the words typed, the line keeping the id alone (D-FP8). The
 * combobox is the shared one and is stubbed here to show what it is handed; the search hook is stubbed — lane F's
 * `fleetpalComponents.test.ts` pins the wire.
 */
const data = ref<FleetpalComponentSearchResponse | undefined>(undefined);
vi.mock("@/features/maintenance/useRepairWorkOrders", async () => {
  const { ref: r } = await import("vue");
  return { useFleetpalComponentSearch: () => ({ data, isError: r(false), isFetching: r(false) }) };
});
vi.mock("@silvicom/ui", () => ({
  AppCombobox: defineComponent({
    props: { modelValue: String, options: Array, emptyText: String },
    emits: ["update:modelValue", "update:query"],
    setup: (p, { emit }) => () =>
      h("div", [
        h("ul", (p.options as { value: string; label: string }[]).map((o) => h("li", { onClick: () => emit("update:modelValue", o.value) }, o.label))),
        h("p", { "data-test": "empty" }, p.emptyText),
        h("input", { "data-test": "query", onInput: (e: Event) => emit("update:query", (e.target as HTMLInputElement).value) }),
      ]),
  }),
}));

const Picker = (await import("./RepairComponentPicker.vue")).default;
const CHAMBER = { id: "cmp-9", code: "013-001-005", description: "Brake chamber", level: 3 };

describe("RepairComponentPicker", () => {
  it("offers FleetPal's components as code and words, and hands back the id; the choice keeps its words after the search moves on", async () => {
    data.value = { connected: true, components: [CHAMBER] };
    const w = mount(Picker, { props: { modelValue: null } });
    expect(w.findAll("li").map((l) => l.text())).toEqual(["013-001-005 · Brake chamber"]);
    await w.find("li").trigger("click");
    expect(w.emitted("update:modelValue")).toEqual([["cmp-9"]]);
    await w.setProps({ modelValue: "cmp-9" });
    data.value = { connected: true, components: [] };
    await nextTick();
    expect(w.findAll("li").map((l) => l.text())).toEqual(["013-001-005 · Brake chamber"]);
  });

  it("a part chosen earlier shows its id, since no words are kept (D-FP8)", () => {
    data.value = undefined;
    const w = mount(Picker, { props: { modelValue: "cmp-1" } });
    expect(w.findAll("li").map((l) => l.text())).toEqual(["Chosen part (FleetPal id cmp-1)"]);
  });

  it("says when FleetPal is not connected, rather than that no part exists", async () => {
    vi.useFakeTimers();
    data.value = { connected: false, components: [] };
    const w = mount(Picker, { props: { modelValue: null } });
    expect(w.find("[data-test=empty]").text()).toBe("Type at least two letters of the part's name.");
    await w.find("[data-test=query]").setValue("brake");
    vi.advanceTimersByTime(300);
    await nextTick();
    expect(w.find("[data-test=empty]").text()).toBe("FleetPal is not connected for this company.");
    vi.useRealTimers();
  });
});
