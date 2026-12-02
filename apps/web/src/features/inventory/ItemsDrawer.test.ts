import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { ref } from "vue";
import type { EquipmentItemDto, EquipmentItemInput } from "@silvicom/shared";

/**
 * EI2: the Items drawer (EQUIPMENT-ITEMS-PLAN.md D-EI1, D-EI7).
 *   1. Opened from Add equipment with a seed, it is the form, filled — and the saved item goes back.
 *   2. An item equipment points at is archived, never deleted; an unused one can be deleted.
 *   3. A name already taken is said beside the Name field, not in a passing toast.
 */

const TABLET = "11111111-1111-4111-8111-111111111111";
const item = (over: Partial<EquipmentItemDto> = {}): EquipmentItemDto => ({
  id: "i1", assetTypeId: TABLET, assetTypeName: "Tablet", name: "TCL 8189R Tablet", manufacturer: "TCL", model: "TCL8189R",
  defaultCost: 1, warrantyMonths: 12, vendor: null, tac: "01679000", notes: null, archived: false, pieces: 44, ...over,
});
const items = ref<EquipmentItemDto[]>([item(), item({ id: "i2", name: "Spare tablet", tac: null, pieces: 0 })]);
const created: EquipmentItemInput[] = [];
const updates: { id: string; patch: Record<string, unknown> }[] = [];
const deleted: string[] = [];
const createError = { value: null as null | { code: string; message: string } };

vi.mock("./useItems", async () => {
  const { ref: r } = await import("vue");
  return {
    useItemsQuery: () => ({ data: items, isLoading: r(false), isError: r(false), isFetching: r(false), refetch: vi.fn() }),
    useCreateItem: () => ({
      isPending: r(false),
      mutateAsync: async (input: EquipmentItemInput) => {
        if (createError.value) throw Object.assign(new Error(createError.value.message), { code: createError.value.code });
        created.push(input);
        return item({ id: "new", ...input, pieces: 0 } as Partial<EquipmentItemDto>);
      },
    }),
    useUpdateItem: () => ({ isPending: r(false), mutateAsync: async (u: { id: string; patch: Record<string, unknown> }) => (updates.push(u), item()) }),
    useDeleteItem: () => ({ isPending: r(false), mutateAsync: async (id: string) => void deleted.push(id) }),
  };
});
vi.mock("./useAssets", async () => {
  const { ref: r } = await import("vue");
  return { useAssetTypesQuery: () => ({ data: r([{ id: TABLET, name: "Tablet" }]) }) };
});
// The drawer shell is HeadlessUI's dialog; render its body and footer inline.
vi.mock("@/components/SlideOver.vue", () => ({
  default: { props: ["open", "title", "description"], template: "<div><slot /><slot name='footer' /></div>" },
}));
import ItemsDrawer from "./ItemsDrawer.vue";

beforeEach(() => {
  setActivePinia(createPinia());
  created.length = 0;
  updates.length = 0;
  deleted.length = 0;
  createError.value = null;
});

describe("Items drawer", () => {
  it("opened from Add equipment, it is the filled form, and the saved item goes back", async () => {
    const w = mount(ItemsDrawer, {
      props: { open: true, seed: { assetTypeId: TABLET, name: "TCL TCL8189R Tablet", manufacturer: "TCL", model: "TCL8189R", defaultCost: "1", tac: "01679000" } },
    });
    expect(w.find('[data-test="item-list"]').exists()).toBe(false);
    await w.find('[data-test="item-name"]').setValue("TCL 8189R Tablet (AT&T)");
    await w.find("form").trigger("submit");
    await flushPromises();
    expect(created[0]).toMatchObject({ assetTypeId: TABLET, name: "TCL 8189R Tablet (AT&T)", manufacturer: "TCL", defaultCost: 1, tac: "01679000" });
    expect(w.emitted("created")?.[0]?.[0]).toMatchObject({ id: "new" });
  });

  it("archives an item in use and deletes only an unused one", async () => {
    const w = mount(ItemsDrawer, { props: { open: true } });
    const rows = w.findAll("li");
    expect(rows[0]!.text()).toContain("44 on file");
    expect(rows[0]!.find('[data-test="delete-item"]').exists()).toBe(false);
    await rows[0]!.findAll("button").find((b) => b.text() === "Archive")!.trigger("click");
    await flushPromises();
    expect(updates[0]).toEqual({ id: "i1", patch: { archived: true } });

    await rows[1]!.find('[data-test="delete-item"]').trigger("click");
    await flushPromises();
    expect(deleted).toEqual(["i2"]);
  });

  it("says a name already taken beside the Name field", async () => {
    createError.value = { code: "duplicate_item", message: "There is already an item called TCL 8189R Tablet." };
    const w = mount(ItemsDrawer, { props: { open: true, seed: { assetTypeId: TABLET, name: "TCL 8189R Tablet" } } });
    await w.find("form").trigger("submit");
    await flushPromises();
    expect(w.text()).toContain("There is already an item called TCL 8189R Tablet.");
    expect(w.emitted("created")).toBeUndefined();
  });
});
