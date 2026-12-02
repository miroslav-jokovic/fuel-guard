<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import { equipmentItemInputSchema, type EquipmentItemDto } from "@silvicom/shared";
import {
  AppButton as BaseButton,
  AppCheckbox as BaseCheckbox,
  AppCombobox as ComboSelect,
  AppFormField as FormField,
  AppInput as BaseInput,
  AppTextarea as BaseTextarea,
  QueryState,
} from "@silvicom/ui";
import SlideOver from "@/components/SlideOver.vue";
import { useAssetTypesQuery } from "./useAssets";
import { useCreateItem, useDeleteItem, useItemsQuery, useUpdateItem } from "./useItems";
import { useToastStore } from "@/stores/toast";

/**
 * Items — the saved "what we buy" (EQUIPMENT-ITEMS-PLAN.md EI2, D-EI1; owner 2026-12-01: "the same
 * model should be in a list we can select").
 *
 * One drawer for the list and its form, `AssetTypesDrawer.vue`'s shape. Opened two ways: from the
 * Equipment page's header (manage the list), and from Add equipment's "Create new item" with what
 * that form already holds (`seed`), in which case it opens straight on the form and hands the new
 * item back (`created`) so the person never retypes it.
 *
 * ── WHAT IS NOT HERE ──────────────────────────────────────────────────────────────────────────
 * "Track each one separately" and "who holds one": those are the TYPE's (D-EI2) and live on Types of
 * equipment. An item names its type and is tracked the way its type says.
 *
 * ── ARCHIVE, AND DELETE ONLY WHEN NOTHING IS IT (D-EI7) ───────────────────────────────────────
 * An item equipment points at is archived: hidden from the picker, kept on the pieces. One with no
 * pieces can be deleted — a typo fixed. The database refuses the other case anyway (0688).
 */

export type ItemSeed = Partial<Record<"assetTypeId" | "name" | "manufacturer" | "model" | "defaultCost" | "tac", string>>;

const props = defineProps<{ open: boolean; seed?: ItemSeed | null }>();
const emit = defineEmits<{ close: []; created: [item: EquipmentItemDto] }>();

const FORM_ID = "equipment-item-form";
const toast = useToastStore();
const showArchived = ref(false);
const { data: items, isLoading, isError, isFetching, refetch } = useItemsQuery(showArchived);
const { data: types } = useAssetTypesQuery();
const create = useCreateItem();
const update = useUpdateItem();
const remove = useDeleteItem();
const busy = computed(() => create.isPending.value || update.isPending.value || remove.isPending.value);
const typeOptions = computed(() => (types.value ?? []).map((t) => ({ value: t.id, label: t.name })));

const blank = () => ({ assetTypeId: "", name: "", manufacturer: "", model: "", defaultCost: "", warrantyMonths: "", vendor: "", tac: "", notes: "" });
const form = reactive(blank());
const editing = ref<EquipmentItemDto | null>(null);
// Opened from Add equipment: straight onto the form, filled with what that form holds.
const adding = ref(Boolean(props.seed));
if (props.seed) Object.assign(form, { ...blank(), ...props.seed });
const errors = ref<Record<string, string>>({});

function startAdd() {
  editing.value = null;
  Object.assign(form, blank());
  errors.value = {};
  adding.value = true;
}
function startEdit(item: EquipmentItemDto) {
  editing.value = item;
  Object.assign(form, {
    assetTypeId: item.assetTypeId,
    name: item.name,
    manufacturer: item.manufacturer ?? "",
    model: item.model ?? "",
    defaultCost: item.defaultCost === null ? "" : String(item.defaultCost),
    warrantyMonths: item.warrantyMonths === null ? "" : String(item.warrantyMonths),
    vendor: item.vendor ?? "",
    tac: item.tac ?? "",
    notes: item.notes ?? "",
  });
  errors.value = {};
  adding.value = true;
}

const orNull = (v: string) => (v.trim() === "" ? null : v.trim());
const numOrNull = (v: string) => (v.trim() === "" ? null : Number(v));

async function submit() {
  const parsed = equipmentItemInputSchema.safeParse({
    assetTypeId: form.assetTypeId,
    name: form.name,
    manufacturer: orNull(form.manufacturer),
    model: orNull(form.model),
    defaultCost: numOrNull(form.defaultCost),
    warrantyMonths: numOrNull(form.warrantyMonths),
    vendor: orNull(form.vendor),
    tac: orNull(form.tac.replace(/\s/g, "")),
    notes: orNull(form.notes),
  });
  if (!parsed.success) {
    const map: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0];
      if (typeof key === "string" && !map[key]) map[key] = key === "assetTypeId" ? "Pick the type." : issue.message;
    }
    errors.value = map;
    return;
  }
  errors.value = {};
  try {
    if (editing.value) {
      await update.mutateAsync({ id: editing.value.id, patch: parsed.data });
      toast.success("Item saved");
      adding.value = false;
      return;
    }
    const item = await create.mutateAsync(parsed.data);
    toast.success(`${item.name} saved`);
    emit("created", item);
    adding.value = false;
  } catch (e) {
    const code = (e as { code?: string }).code;
    const message = e instanceof Error ? e.message : "Could not save the item";
    // Beside the field the person can fix, not in a passing toast.
    if (code === "duplicate_item") errors.value = { name: message };
    else if (code === "duplicate_item_tac") errors.value = { tac: message };
    else if (code === "item_type_in_use") errors.value = { assetTypeId: message };
    else toast.error("Could not save the item", message);
  }
}

async function setArchived(item: EquipmentItemDto, archived: boolean) {
  try {
    await update.mutateAsync({ id: item.id, patch: { archived } });
    toast.success(archived ? `${item.name} archived` : `${item.name} is back in the list`);
  } catch (e) {
    toast.error("Could not change the item", e instanceof Error ? e.message : undefined);
  }
}

async function onDelete(item: EquipmentItemDto) {
  try {
    await remove.mutateAsync(item.id);
    toast.success(`${item.name} deleted`);
  } catch (e) {
    toast.error("Could not delete the item", e instanceof Error ? e.message : undefined);
  }
}

const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
function facts(item: EquipmentItemDto): string {
  const parts = [item.assetTypeName];
  const make = [item.manufacturer, item.model].filter(Boolean).join(" ");
  if (make) parts.push(make);
  if (item.defaultCost !== null) parts.push(money(item.defaultCost));
  if (item.warrantyMonths !== null) parts.push(`${item.warrantyMonths}-month warranty`);
  parts.push(item.pieces === 1 ? "1 on file" : `${item.pieces} on file`);
  return parts.join(" · ");
}
</script>

<template>
  <SlideOver
    :open="props.open"
    title="Items"
    description="What you buy again and again. Pick one when adding equipment and its make, model, cost and warranty fill in."
    @close="emit('close')"
  >
    <div class="space-y-4">
      <QueryState
        v-if="!seed"
        :loading="isLoading"
        :error="isError"
        :retrying="isFetching"
        loading-text="Loading the items…"
        error-text="Could not load the items."
        @retry="refetch()"
      >
        <p v-if="items && items.length === 0" class="text-sm text-ink-muted">
          No items yet. Add one here, or from Add equipment with "Create new item".
        </p>
        <ul v-else class="divide-y divide-edge-subtle" data-test="item-list">
          <li v-for="item in items ?? []" :key="item.id" class="flex items-center justify-between gap-3 py-2">
            <div class="min-w-0">
              <p class="truncate text-sm font-medium text-ink">
                {{ item.name }}<span v-if="item.archived" class="ml-1 text-xs font-normal text-ink-tertiary">(archived)</span>
              </p>
              <p class="mt-0.5 text-xs text-ink-tertiary">{{ facts(item) }}</p>
            </div>
            <div class="flex shrink-0 gap-1">
              <BaseButton size="sm" @click="startEdit(item)">Edit</BaseButton>
              <BaseButton v-if="item.archived" size="sm" variant="ghost" :disabled="busy" @click="setArchived(item, false)">Restore</BaseButton>
              <BaseButton v-else-if="item.pieces > 0" size="sm" variant="ghost" :disabled="busy" @click="setArchived(item, true)">Archive</BaseButton>
              <BaseButton v-else size="sm" variant="ghost" :disabled="busy" data-test="delete-item" @click="onDelete(item)">Delete</BaseButton>
            </div>
          </li>
        </ul>
        <BaseCheckbox v-model="showArchived" class="mt-2">
          <span class="text-sm text-ink-muted">Show archived items</span>
        </BaseCheckbox>
      </QueryState>

      <form v-if="adding" :id="FORM_ID" :class="seed ? '' : 'border-t border-edge-subtle pt-5'" @submit.prevent="submit">
        <h3 class="text-sm font-semibold text-ink">{{ editing ? "Edit item" : "New item" }}</h3>
        <div class="mt-4 space-y-4">
          <FormField v-slot="{ id }" label="Type" :error="errors.assetTypeId" hint="Decides whether each one is tracked separately and who holds it.">
            <ComboSelect :id="id" v-model="form.assetTypeId" :options="typeOptions" placeholder="Tablet, load bar, ratchet strap…" />
          </FormField>
          <FormField v-slot="{ id }" label="Name" :error="errors.name" hint="How it shows in the list — include the plan or size if it matters.">
            <BaseInput :id="id" v-model="form.name" :invalid="!!errors.name" placeholder="TCL 8189R Tablet (AT&T)" data-test="item-name" />
          </FormField>
          <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField v-slot="{ id }" label="Manufacturer">
              <BaseInput :id="id" v-model="form.manufacturer" />
            </FormField>
            <FormField v-slot="{ id }" label="Model">
              <BaseInput :id="id" v-model="form.model" />
            </FormField>
          </div>
          <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <FormField v-slot="{ id }" label="Cost each" :error="errors.defaultCost">
              <BaseInput :id="id" v-model="form.defaultCost" inputmode="decimal" />
            </FormField>
            <FormField v-slot="{ id }" label="Warranty (months)" :error="errors.warrantyMonths">
              <BaseInput :id="id" v-model="form.warrantyMonths" inputmode="numeric" />
            </FormField>
            <FormField v-slot="{ id }" label="Vendor">
              <BaseInput :id="id" v-model="form.vendor" placeholder="AT&T Business" />
            </FormField>
          </div>
          <FormField
            v-slot="{ id }"
            label="IMEI model code"
            hint="The first 8 digits of the IMEI. Scanning a sticker that starts with them picks this item. Phones and tablets only."
            :error="errors.tac"
          >
            <BaseInput :id="id" v-model="form.tac" inputmode="numeric" autocomplete="off" />
          </FormField>
          <FormField v-slot="{ id }" label="Notes">
            <BaseTextarea :id="id" v-model="form.notes" :rows="2" />
          </FormField>
        </div>
      </form>
    </div>
    <template #footer>
      <template v-if="adding">
        <BaseButton variant="ghost" :disabled="busy" @click="seed ? emit('close') : (adding = false)">Cancel</BaseButton>
        <BaseButton :form="FORM_ID" type="submit" variant="primary" :disabled="busy" data-test="save-item">
          {{ busy ? "Saving…" : editing ? "Save item" : "Add item" }}
        </BaseButton>
      </template>
      <template v-else>
        <BaseButton variant="ghost" @click="emit('close')">Close</BaseButton>
        <BaseButton variant="primary" :disabled="busy" @click="startAdd">Add an item</BaseButton>
      </template>
    </template>
  </SlideOver>
</template>
