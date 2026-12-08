import { computed } from "vue";
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import {
  APPROVE_WORK_ORDERS_PERMISSION,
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
