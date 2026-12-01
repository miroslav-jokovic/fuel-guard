import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { idleTextStatusSchema, type IdleTextModeValue, type IdleTextStatus } from "@silvicom/shared";
import { apiFetch } from "@/lib/api";

/** Idle texts to drivers — the Off / Watch / On switch (IDLE-TEXTS-PLAN IT5, D-IT7). */
const KEY = ["idle-text-settings"] as const;

export function useIdleTextStatus() {
  return useQuery({
    queryKey: KEY,
    queryFn: async (): Promise<IdleTextStatus> => {
      const r = await apiFetch<IdleTextStatus>("/api/idle/text-settings");
      if (!r.ok || r.data === undefined) throw new Error(r.error?.message ?? "Could not load the idle text setting.");
      return idleTextStatusSchema.parse(r.data);
    },
  });
}

export function useSaveIdleTextMode() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (mode: IdleTextModeValue): Promise<void> => {
      const r = await apiFetch("/api/idle/text-settings", { method: "PUT", body: { mode } });
      if (!r.ok) throw new Error(r.error?.message ?? "Could not save the idle text setting.");
    },
    // Follow-ups › Idling says the mode above its list, from its own read.
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: KEY });
      void qc.invalidateQueries({ queryKey: ["follow-ups"] });
    },
  });
}
