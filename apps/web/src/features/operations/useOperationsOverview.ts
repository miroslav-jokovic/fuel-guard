import { useQuery } from "@tanstack/vue-query";
import { operationsOverviewSchema, type OperationsOverview } from "@silvicom/shared";
import { apiFetch } from "@/lib/api";

/**
 * The Operations page's one read (OPERATIONS-ORCHESTRATOR-PLAN D-ORC28, ORC-R2): `GET /api/operations/overview`,
 * parsed with the shared contract so the page and the API cannot disagree about its shape (D-ARC2). Refreshed
 * every minute while open: the runner ticks every 30 seconds and a feed's age is in minutes.
 */
export function useOperationsOverview() {
  return useQuery({
    queryKey: ["operations", "overview"],
    queryFn: async (): Promise<OperationsOverview> => {
      const r = await apiFetch<unknown>("/api/operations/overview");
      if (!r.ok) throw Object.assign(new Error(r.error?.message ?? "Could not load the operations overview"), { code: r.error?.code });
      return operationsOverviewSchema.parse(r.data);
    },
    refetchInterval: 60_000,
  });
}
