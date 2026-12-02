import { computed, type Ref } from "vue";
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import type { EquipmentItemDto, EquipmentItemInput, EquipmentItemPatch } from "@silvicom/shared";
import { apiFetch } from "@/lib/api";

/**
 * Saved equipment items (EQUIPMENT-ITEMS-PLAN.md EI2, 0688) — what the shop buys again and again.
 *
 * Every write invalidates `["inventory"]`, the module's one key root: an item's piece count lives on
 * the item list, and a piece added from an item lands in the asset lists, so a narrower key would
 * leave one of them stale.
 */

const BASE = "/api/maintenance/inventory/items";

export function useItemsQuery(includeArchived: Ref<boolean> = computed(() => false)) {
  return useQuery({
    queryKey: ["inventory", "items", includeArchived] as const,
    queryFn: async (): Promise<EquipmentItemDto[]> => {
      const r = await apiFetch<{ items: EquipmentItemDto[] }>(`${BASE}${includeArchived.value ? "?includeArchived=true" : ""}`);
      if (!r.ok || !r.data) throw new Error(r.error?.message ?? "Could not load the items");
      return r.data.items;
    },
  });
}

/** The API's `code` travels with the Error (SP9's pattern) so a refusal is shown beside its field. */
const fail = (fallback: string, error?: { message?: string; code?: string }) =>
  Object.assign(new Error(error?.message ?? fallback), { code: error?.code });

export function useCreateItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: EquipmentItemInput): Promise<EquipmentItemDto> => {
      const r = await apiFetch<{ item: EquipmentItemDto }>(BASE, { method: "POST", body: input });
      if (!r.ok || !r.data) throw fail("Could not save the item", r.error);
      return r.data.item;
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["inventory"] }),
  });
}

export function useUpdateItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { id: string; patch: EquipmentItemPatch }): Promise<EquipmentItemDto> => {
      const r = await apiFetch<{ item: EquipmentItemDto }>(`${BASE}/${input.id}`, { method: "PATCH", body: input.patch });
      if (!r.ok || !r.data) throw fail("Could not save the item", r.error);
      return r.data.item;
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["inventory"] }),
  });
}

export function useDeleteItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string): Promise<void> => {
      const r = await apiFetch<{ ok: true }>(`${BASE}/${id}`, { method: "DELETE" });
      if (!r.ok) throw fail("Could not delete the item", r.error);
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["inventory"] }),
  });
}
