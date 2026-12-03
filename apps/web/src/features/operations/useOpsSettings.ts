import { computed, type Ref } from "vue";
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import {
  opsPlaybookSettingsViewSchema,
  type OpsCounselAttestation,
  type OpsMode,
  type OpsPlaybookSettingsView,
  type OpsSettingsPatch,
} from "@silvicom/shared";
import { apiFetch } from "@/lib/api";
import { apiRefusal } from "@/composables/useStepUpRetry";

/**
 * `/settings/operations`' reads and writes (OPERATIONS-ORCHESTRATOR-PLAN ORC-R2b; ORC-K4b/K5's `/api/ops`).
 * Every answer is parsed with lane K's own `opsPlaybookSettingsViewSchema`, so the page and the API cannot
 * disagree about the shape (D-ARC2), and every refusal is thrown as `apiRefusal` so `step_up_required` reaches
 * the page with its code and `useStepUpRetry` can turn it into the password prompt (D-ORC34's fresh sign-in).
 *
 * A refused promotion carries its refusals beside the code (`promotion_refused`); they are kept on the error so
 * the page can say every one of them, as the view does.
 */

export const opsSettingsKey = (key: string) => ["ops", "settings", key] as const;

export type OpsRefusal = Error & { code: string; refusals?: string[] };

async function settingsCall(path: string, method: string, body: object | undefined, fallback: string): Promise<OpsPlaybookSettingsView> {
  const r = await apiFetch<unknown>(path, { method, ...(body ? { body } : {}) });
  if (!r.ok) {
    const e = apiRefusal(r.error, fallback) as OpsRefusal;
    const refusals = r.detail?.refusals;
    if (Array.isArray(refusals)) e.refusals = refusals.map(String);
    throw e;
  }
  return opsPlaybookSettingsViewSchema.parse(r.data);
}

export function useOpsPlaybookSettings(key: Ref<string>) {
  return useQuery({
    queryKey: computed(() => opsSettingsKey(key.value)),
    queryFn: () => settingsCall(`/api/ops/playbooks/${encodeURIComponent(key.value)}/settings`, "GET", undefined, "Could not load this check's settings"),
    enabled: computed(() => key.value !== ""),
  });
}

/** Each write answers the new view, which replaces the cached one: what the page shows is what was saved. */
function useViewWrite<V>(key: Ref<string>, run: (key: string, v: V) => Promise<OpsPlaybookSettingsView>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: V) => run(key.value, v),
    onSuccess: (view) => qc.setQueryData(opsSettingsKey(view.playbook.key), view),
  });
}

/** Pilot, holdout, limits, minutes — and a mode that goes DOWN (the kill switch, D-ORC11). */
export function useSaveOpsSettings(key: Ref<string>) {
  return useViewWrite<OpsSettingsPatch>(key, (k, patch) =>
    settingsCall(`/api/ops/playbooks/${encodeURIComponent(k)}/settings`, "PUT", patch, "Could not save the settings"),
  );
}

export interface OpsPromoteInput {
  from: OpsMode;
  note?: string;
  attestation?: OpsCounselAttestation;
}

/** One rung up, with the evidence the API reads again, a fresh sign-in, and counsel's attestation for `act`. */
export function usePromoteOpsPlaybook(key: Ref<string>) {
  return useViewWrite<OpsPromoteInput>(key, (k, input) =>
    settingsCall(`/api/ops/playbooks/${encodeURIComponent(k)}/promote`, "POST", input, "Could not promote this check"),
  );
}

/** The org's cap over every playbook (row `*`). Its answer is the cap alone, so the view is read again. */
export function useSetOpsCap() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { mode: OpsMode; from: OpsMode }) => {
      const r = await apiFetch<{ orgCap: OpsMode }>("/api/ops/cap", { method: "PUT", body: v });
      if (!r.ok) throw apiRefusal(r.error, "Could not change the cap");
      return r.data!;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["ops", "settings"] }),
  });
}
