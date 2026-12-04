import { computed, type Ref } from "vue";
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import type { DriverContactConsentView, RecordOfficeStopRequest, RecordVerbalConsentRequest } from "@silvicom/shared";
import { apiFetch } from "@/lib/api";

/**
 * A driver's consent to texts and to automated calls (ORC-CN0, Q-ORC45 (a)): the standing, and the office's
 * "Record verbal consent". The API answers both; nothing here decides who may text whom.
 */
const key = (driverId: string) => ["driver-consent", driverId] as const;

export function useDriverContactConsent(driverId: Ref<string | null>, enabled: Ref<boolean>) {
  return useQuery({
    queryKey: computed(() => key(driverId.value ?? "")),
    enabled: computed(() => !!driverId.value && enabled.value),
    queryFn: async (): Promise<DriverContactConsentView> => {
      const res = await apiFetch<DriverContactConsentView>(`/api/driver-consent/${driverId.value}`);
      if (!res.ok || !res.data) throw new Error(res.error?.message ?? "Could not read the driver's consent.");
      return res.data;
    },
  });
}

export function useRecordVerbalConsent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (p: { driverId: string; input: RecordVerbalConsentRequest }): Promise<DriverContactConsentView> => {
      const res = await apiFetch<DriverContactConsentView>(`/api/driver-consent/${p.driverId}/verbal`, { method: "POST", body: p.input });
      if (!res.ok || !res.data) throw new Error(res.error?.message ?? "Could not record the consent.");
      return res.data;
    },
    onSuccess: (view, p) => qc.setQueryData(key(p.driverId), view),
  });
}

/** B4: the driver told the office to stop texts, calls or both. Recorded as their word; only their START lifts a texts stop. */
export function useRecordOfficeStop() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (p: { driverId: string; input: RecordOfficeStopRequest }): Promise<DriverContactConsentView> => {
      const res = await apiFetch<DriverContactConsentView>(`/api/driver-consent/${p.driverId}/stop`, { method: "POST", body: p.input });
      if (!res.ok || !res.data) throw new Error(res.error?.message ?? "Could not record it.");
      return res.data;
    },
    onSuccess: (view, p) => qc.setQueryData(["driver-consent", p.driverId], view),
  });
}
