import { computed, type Ref } from "vue";
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import type { DriverConsentBulkPlan, DriverConsentBulkResult, DriverConsentFormState, DriverConsentLinkView, DriverContactConsentView, RecordOfficeStopRequest, RecordVerbalConsentRequest } from "@silvicom/shared";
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

/** ORC-CN1: a private link to the signed form, for the office to hand over. Replaces the driver's open link. */
export function useMakeConsentLink() {
  return useMutation({
    mutationFn: async (driverId: string): Promise<DriverConsentLinkView> => {
      const res = await apiFetch<DriverConsentLinkView>(`/api/driver-consent/${driverId}/link`, { method: "POST" });
      if (!res.ok || !res.data) throw new Error(res.error?.message ?? "Could not make the link.");
      return res.data;
    },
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

/** ORC-CN1b: email the driver a new link to the signed form; the panel's form status updates from the answer. */
export function useSendConsentForm() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (driverId: string): Promise<DriverConsentFormState> => {
      const res = await apiFetch<DriverConsentFormState>(`/api/driver-consent/${driverId}/send`, { method: "POST" });
      if (!res.ok || !res.data) throw new Error(res.error?.message ?? "The form was not sent.");
      return res.data;
    },
    onSuccess: (form, driverId) =>
      qc.setQueryData(key(driverId), (v: DriverContactConsentView | undefined) => (v ? { ...v, form } : v)),
  });
}

/** ORC-CN1b: who "Send consent forms" would email and who it would skip, read when the dialog opens. */
export function useConsentFormPlan(enabled: Ref<boolean>) {
  return useQuery({
    queryKey: ["driver-consent", "forms", "plan"],
    enabled,
    staleTime: 0,
    queryFn: async (): Promise<DriverConsentBulkPlan> => {
      const res = await apiFetch<DriverConsentBulkPlan>("/api/driver-consent/forms/plan");
      if (!res.ok || !res.data) throw new Error(res.error?.message ?? "Could not count the drivers.");
      return res.data;
    },
  });
}

export function useSendConsentFormsToAll() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (): Promise<DriverConsentBulkResult> => {
      const res = await apiFetch<DriverConsentBulkResult>("/api/driver-consent/forms/send-all", { method: "POST" });
      if (!res.ok || !res.data) throw new Error(res.error?.message ?? "The forms were not sent.");
      return res.data;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["driver-consent"] }),
  });
}

