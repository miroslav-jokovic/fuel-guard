import { computed, type Ref } from "vue";
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import type { DriverAttestationPlan, DriverAttestationResult, RecordEmploymentAttestationRequest, DriverConsentRosterResponse, DriverConsentBulkPlan, DriverConsentBulkResult, DriverConsentBulkScope, DriverConsentFormState, DriverConsentLinkView, DriverContactConsentView, RecordOfficeStopRequest, RecordVerbalConsentRequest } from "@silvicom/shared";
import { apiFetch } from "@/lib/api";

/**
 * A driver's consent to texts and to automated calls (ORC-CN0, Q-ORC45 (a)): the standing, and the office's
 * "Record verbal consent". The API answers both; nothing here decides who may text whom.
 */
const key = (driverId: string) => ["driver-consent", driverId] as const;
const ROSTER_KEY = ["driver-consent", "roster"] as const;

/**
 * ORC-CN4: every driver's consent, for the Drivers list's Consent column and filter. Off for a reader outside the
 * consent sections (the API would refuse them). Every write below refreshes it, so a yes recorded on the driver's
 * page shows on the list without a reload.
 */
export function useDriverConsentRoster(enabled: Ref<boolean>) {
  return useQuery({
    queryKey: ROSTER_KEY,
    enabled,
    queryFn: async (): Promise<DriverConsentRosterResponse> => {
      const res = await apiFetch<DriverConsentRosterResponse>("/api/driver-consent/roster");
      if (!res.ok || !res.data) throw new Error(res.error?.message ?? "Could not read the drivers' consent.");
      return res.data;
    },
  });
}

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
    onSuccess: (view, p) => {
      qc.setQueryData(key(p.driverId), view);
      void qc.invalidateQueries({ queryKey: ROSTER_KEY });
    },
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
    onSuccess: (view, p) => {
      qc.setQueryData(["driver-consent", p.driverId], view);
      void qc.invalidateQueries({ queryKey: ROSTER_KEY });
    },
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
    onSuccess: (form, driverId) => {
      qc.setQueryData(key(driverId), (v: DriverContactConsentView | undefined) => (v ? { ...v, form } : v));
      void qc.invalidateQueries({ queryKey: ROSTER_KEY });
    },
  });
}

/**
 * ORC-CN1b/CN1c: who a bulk send would email and who it would skip, for the scope the dialog holds — every unsigned
 * driver, or the ones ticked on the list. Null while the dialog is closed. Read fresh each time it opens.
 */
export function useConsentFormPlan(scope: Ref<DriverConsentBulkScope | null>) {
  return useQuery({
    queryKey: computed(() => ["driver-consent", "forms", "plan", scope.value] as const),
    enabled: computed(() => scope.value !== null),
    staleTime: 0,
    queryFn: async (): Promise<DriverConsentBulkPlan> => {
      const res = await apiFetch<DriverConsentBulkPlan>("/api/driver-consent/forms/plan", { method: "POST", body: scope.value ?? undefined });
      if (!res.ok || !res.data) throw new Error(res.error?.message ?? "Could not count the drivers.");
      return res.data;
    },
  });
}

export function useSendConsentForms() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (scope: DriverConsentBulkScope): Promise<DriverConsentBulkResult> => {
      const res = await apiFetch<DriverConsentBulkResult>("/api/driver-consent/forms/send", { method: "POST", body: scope });
      if (!res.ok || !res.data) throw new Error(res.error?.message ?? "The forms were not sent.");
      return res.data;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["driver-consent"] }),
  });
}

/**
 * D-ORC121: the owner records the consent company drivers already gave. The plan names every active driver and where
 * they fall; read fresh each time the dialog opens (`open`), and the record re-plans on the API anyway.
 */
export function useAttestationPlan(open: Ref<boolean>) {
  return useQuery({
    queryKey: ["driver-consent", "attest", "plan"] as const,
    enabled: open,
    staleTime: 0,
    queryFn: async (): Promise<DriverAttestationPlan> => {
      const res = await apiFetch<DriverAttestationPlan>("/api/driver-consent/attest/plan", { method: "POST" });
      if (!res.ok || !res.data) throw new Error(res.error?.message ?? "Could not count the drivers.");
      return res.data;
    },
  });
}

export function useRecordAttestation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: RecordEmploymentAttestationRequest): Promise<DriverAttestationResult> => {
      const res = await apiFetch<DriverAttestationResult>("/api/driver-consent/attest", { method: "POST", body });
      if (!res.ok || !res.data) throw new Error(res.error?.message ?? "Nothing was recorded.");
      return res.data;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["driver-consent"] }),
  });
}
