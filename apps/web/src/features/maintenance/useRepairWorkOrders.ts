import { computed, type Ref } from "vue";
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import {
  APPROVE_WORK_ORDERS_PERMISSION,
  type FleetpalComponentSearchResponse,
  type RepairCanWaitListResponse,
  type RepairStoreSearchResponse,
  type RepairWorkOrderRunResponse,
  type RepairWorkOrderEdit,
  type RepairWorkOrderListResponse,
  type RepairWorkOrderStatus,
} from "@silvicom/shared";
import { apiFetch, type ApiResult } from "@/lib/api";
import { useSessionStore } from "@/stores/session";

/**
 * The 360 repair work orders' data layer (REPAIR-WORKER-PLAN D-RW24, RW-W2): `/api/maintenance/repair-work-orders`.
 * The Open work orders page lists the ones waiting for approval above FleetPal's open list; an approver approves,
 * edits or rejects one from its drawer. Every write names the version the screen showed, so somebody else's
 * change in between is answered `conflict` and the fresh list is fetched — never a silent overwrite.
 */
export const REPAIR_WORK_ORDERS_KEY = ["maintenance", "repair-work-orders"] as const;
const BASE = "/api/maintenance/repair-work-orders";

/** A failed call as a thrown message; the caller's toast shows it. */
async function read<T>(call: Promise<ApiResult<T>>, fallback: string): Promise<T> {
  const res = await call;
  if (!res.ok || res.data === undefined) throw new Error(res.error?.message ?? fallback);
  return res.data;
}

/** May this person approve, edit and reject (D-RW25)? The API's gate decides; this hides the buttons. */
export function useCanApproveWorkOrders() {
  const session = useSessionStore();
  return computed(() => session.hasPermission(APPROVE_WORK_ORDERS_PERMISSION));
}

export function useRepairWorkOrdersQuery() {
  return useQuery({
    queryKey: [...REPAIR_WORK_ORDERS_KEY, "list"] as const,
    queryFn: async () => (await read(apiFetch<RepairWorkOrderListResponse>(BASE), "Could not load the work orders waiting for approval.")).orders,
  });
}

type Moved = { id: string; status: RepairWorkOrderStatus; version: number };

function useRepairWrite<V>(call: (v: V) => Promise<ApiResult<Moved>>, fallback: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: V): Promise<Moved> => read(call(v), fallback),
    // Settled, not only success: a 409 means somebody else acted first, and the fresh list is the answer.
    onSettled: () => void qc.invalidateQueries({ queryKey: REPAIR_WORK_ORDERS_KEY }),
  });
}

export const useApproveRepairWorkOrder = () =>
  useRepairWrite<{ id: string; version: number }>(
    (v) => apiFetch(`${BASE}/${v.id}/approve`, { method: "POST", body: { version: v.version } }),
    "Could not approve the work order.",
  );

export const useRejectRepairWorkOrder = () =>
  useRepairWrite<{ id: string; version: number; reason: string }>(
    (v) => apiFetch(`${BASE}/${v.id}/reject`, { method: "POST", body: { version: v.version, reason: v.reason } }),
    "Could not reject the work order.",
  );

export const useEditRepairWorkOrder = () =>
  useRepairWrite<{ id: string; edit: RepairWorkOrderEdit }>(
    (v) => apiFetch(`${BASE}/${v.id}`, { method: "PATCH", body: v.edit }),
    "Could not save the work order.",
  );

/** A worker's draft, finished and sent for approval (W#7): 0737 refuses one that is not whole, in words. */
export const useSubmitRepairWorkOrder = () =>
  useRepairWrite<{ id: string; version: number }>(
    (v) => apiFetch(`${BASE}/${v.id}/submit`, { method: "POST", body: { version: v.version } }),
    "Could not send the work order for approval.",
  );

/** A draft nobody will carry on, closed; the reason is kept when one is given. */
export const useCancelRepairWorkOrder = () =>
  useRepairWrite<{ id: string; version: number; reason?: string }>(
    (v) => apiFetch(`${BASE}/${v.id}/cancel`, { method: "POST", body: v.reason ? { version: v.version, reason: v.reason } : { version: v.version } }),
    "Could not cancel the work order.",
  );

export const useNoteRepairWorkOrder = () =>
  useRepairWrite<{ id: string; version: number; note: string }>(
    (v) => apiFetch(`${BASE}/${v.id}/note`, { method: "POST", body: { version: v.version, note: v.note } }),
    "Could not save the note.",
  );

/** The draft's store picker (W#7): the API searches the carrier's live repair stores once two letters are typed. */
export function useRepairStoreSearch(q: Ref<string>) {
  return useQuery({
    queryKey: [...REPAIR_WORK_ORDERS_KEY, "stores", q] as const,
    enabled: computed(() => q.value.trim().length >= 2),
    queryFn: async () =>
      (await read(apiFetch<RepairStoreSearchResponse>(`${BASE}/stores?q=${encodeURIComponent(q.value.trim())}`), "Could not search the repair shops.")).stores,
  });
}

/** What the worker did with one order (D-RW66): its newest run, step by step. Read only while its drawer is open. */
export function useRepairWorkOrderRunQuery(id: Ref<string>) {
  return useQuery({
    queryKey: [...REPAIR_WORK_ORDERS_KEY, "run", id] as const,
    enabled: computed(() => id.value !== ""),
    queryFn: async () => read(apiFetch<RepairWorkOrderRunResponse>(`${BASE}/${id.value}/run`), "Could not load what the worker did."),
  });
}

/** "Can wait — FleetPal issue" (D-RW56): the road worker's proposed FleetPal issues waiting for a person. */
export function useRepairCanWaitQuery() {
  return useQuery({
    queryKey: [...REPAIR_WORK_ORDERS_KEY, "can-wait"] as const,
    queryFn: async () => (await read(apiFetch<RepairCanWaitListResponse>(`${BASE}/can-wait`), "Could not load the FleetPal issues waiting for approval.")).issues,
  });
}

/** Approve one at the case's version the screen showed; a 409 reloads the list like every other write here. */
export function useApproveCanWaitIssue() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { breakdownId: string; version: number }) =>
      read(apiFetch<{ id: string; version: number }>(`${BASE}/can-wait/${v.breakdownId}/approve`, { method: "POST", body: { version: v.version } }), "Could not approve the FleetPal issue."),
    onSettled: () => void qc.invalidateQueries({ queryKey: REPAIR_WORK_ORDERS_KEY }),
  });
}

/**
 * A job line's component picker (W#6): FleetPal's VMRS components by the words typed, through lane F's
 * `GET /api/maintenance/fleetpal/components` (PR 3275). Asked of FleetPal on every search and never stored (D-FP8).
 */
export function useFleetpalComponentSearch(q: Ref<string>) {
  return useQuery({
    queryKey: ["maintenance", "fleetpal-components", q] as const,
    enabled: computed(() => q.value.trim().length >= 2),
    queryFn: async () =>
      read(apiFetch<FleetpalComponentSearchResponse>(`/api/maintenance/fleetpal/components?q=${encodeURIComponent(q.value.trim())}`), "Could not search FleetPal's parts."),
  });
}
