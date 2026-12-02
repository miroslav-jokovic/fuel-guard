import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import type { AssetDto, AssetTypeDto, EquipmentItemDto } from "@silvicom/shared";
vi.mock("./tacMatch", () => ({ findSameModel: async () => null }));
import AssetForm from "./AssetForm.vue";

/**
 * EI2 (owner 2026-12-01): Add equipment starts from a saved ITEM, so a tablet bought again is picked,
 * not retyped (EQUIPMENT-ITEMS-PLAN.md D-EI1–D-EI6).
 *
 *   1. Picking an item fills type, maker, model, cost and the warranty date (purchase + months), and the
 *      name when the person has not typed one; the save carries the item.
 *   2. A scanned IMEI whose first 8 digits are an item's model code picks that item.
 *   3. "Create new item" hands over what the form already holds — nothing is typed twice.
 *   4. Choosing another type drops the item (it would no longer be one of them).
 *   5. On an edit, the picker files the piece under the item and changes none of its own values (D-EI5).
 */

const TABLET = "11111111-1111-4111-8111-111111111111";
const STRAP = "22222222-2222-4222-8222-222222222222";
const ITEM = "33333333-3333-4333-8333-333333333333";
const TYPES: AssetTypeDto[] = [
  { id: TABLET, name: "Tablet", category: null, serialized: true, defaultKitQuantity: 0, imagePath: null, heldBy: "driver" },
  { id: STRAP, name: "Ratchet strap", category: null, serialized: false, defaultKitQuantity: 0, imagePath: null, heldBy: "unit" },
];
const ITEMS: EquipmentItemDto[] = [
  {
    id: ITEM, assetTypeId: TABLET, assetTypeName: "Tablet", name: "TCL 8189R Tablet (AT&T)", manufacturer: "TCL", model: "TCL8189R",
    defaultCost: 1, warrantyMonths: 12, vendor: "AT&T Business", tac: "01679000", notes: null, archived: false, pieces: 44,
  },
];
const IMEI = "016790000000016"; // Luhn-valid, TAC 01679000

const mountForm = (props: Record<string, unknown> = {}) =>
  mount(AssetForm, { props: { types: TYPES, locations: [], items: ITEMS, active: true, ...props }, attachTo: document.body });
const inputFor = (w: ReturnType<typeof mountForm>, label: string) =>
  w.findAll("label").find((l) => l.text().startsWith(label))?.element.closest("div")?.querySelector("input") as HTMLInputElement | null;
const value = (w: ReturnType<typeof mountForm>, label: string) => inputFor(w, label)?.value;
const pick = async (w: ReturnType<typeof mountForm>, id: string) => {
  (w.vm as unknown as { pickItem: (id: string) => void }).pickItem(id);
  await flushPromises();
};

beforeEach(() => setActivePinia(createPinia()));

describe("Add equipment from a saved item", () => {
  it("fills type, maker, model, cost, warranty and name, and the save carries the item", async () => {
    const w = mountForm({ initial: { purchasedAt: "2026-12-01" } });
    await pick(w, ITEM);

    expect(value(w, "Manufacturer")).toBe("TCL");
    expect(value(w, "Model")).toBe("TCL8189R");
    expect(value(w, "Cost")).toBe("1");
    expect(value(w, "Name")).toBe("TCL 8189R Tablet (AT&T)");

    await w.find("form").trigger("submit");
    expect(w.emitted("submit")?.[0]?.[0]).toMatchObject({
      itemId: ITEM, assetTypeId: TABLET, manufacturer: "TCL", model: "TCL8189R", purchaseCost: 1, warrantyExpiresAt: "2027-12-01",
    });
    w.unmount();
  });

  it("keeps a name the person typed", async () => {
    const w = mountForm();
    const nameInput = w.findAll("input").find((i) => i.element === inputFor(w, "Name"))!;
    await nameInput.setValue("233133");
    await pick(w, ITEM);
    expect(value(w, "Name")).toBe("233133");
    w.unmount();
  });

  it("picks the item a scanned IMEI's model code names", async () => {
    const w = mountForm();
    const sticker = w.find('[data-test="sticker-scan"]');
    await sticker.setValue(IMEI);
    await sticker.trigger("keydown", { key: "Enter" });
    await flushPromises();

    await w.find("form").trigger("submit");
    expect(w.emitted("submit")?.[0]?.[0]).toMatchObject({ itemId: ITEM, imei: IMEI, manufacturer: "TCL", model: "TCL8189R", purchaseCost: 1 });
    w.unmount();
  });

  it("hands what the form holds to Create new item", async () => {
    const w = mountForm({ items: [], initial: { assetTypeId: TABLET, manufacturer: "TCL", model: "TCL8189R", purchaseCost: "1", imei: IMEI } });
    await flushPromises();
    await w.find('[data-test="new-item"]').trigger("click");
    expect(w.emitted("new-item")?.[0]?.[0]).toEqual({
      assetTypeId: TABLET, name: "TCL TCL8189R Tablet", manufacturer: "TCL", model: "TCL8189R", defaultCost: "1", tac: "01679000",
    });
    w.unmount();
  });

  it("drops the item when the type changes to one it is not", async () => {
    const w = mountForm();
    await pick(w, ITEM);
    (w.vm as unknown as { $: { setupState: { form: { assetTypeId: string } } } }).$.setupState.form.assetTypeId = STRAP;
    await flushPromises();
    await w.find("form").trigger("submit");
    expect(w.emitted("submit")?.[0]?.[0]).toMatchObject({ itemId: null, assetTypeId: STRAP });
    w.unmount();
  });
});

describe("Edit equipment and the item", () => {
  const asset: AssetDto = {
    id: "44444444-4444-4444-8444-444444444444", tagCode: null, displayNo: "A-0412", assetTypeId: TABLET, assetTypeName: "Tablet",
    name: "233133", serialNumber: null, imei: null, model: "8189R", manufacturer: "TCL", status: "in_service", condition: "good",
    holder: { kind: "unassigned", id: null, label: null, inferredDriverName: null, since: null }, purchasedAt: "2026-10-27",
    purchaseCost: 1, warrantyExpiresAt: "2027-11-27", purchaseId: null, itemId: null, imagePath: null, notes: null,
  };

  it("files the piece under the item and leaves its own values alone (D-EI5)", async () => {
    const w = mountForm({ asset });
    await pick(w, ITEM);
    await w.find("form").trigger("submit");
    expect(w.emitted("submit")?.[0]?.[0]).toMatchObject({ itemId: ITEM, model: "8189R", warrantyExpiresAt: "2027-11-27" });
    w.unmount();
  });
});
