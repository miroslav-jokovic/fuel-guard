import { computed, type Ref } from "vue";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/vue-query";
import {
  opsPlaybookListSchema,
  opsPlaybookSettingsViewSchema,
  type OpsPlaybookList,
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
 * the page with its code and `useStepUpRetry` can turn it into the password prompt (D-ORC50's fresh sign-in on a
 * raise of the switch).
 */

export const opsSettingsKey = (key: string) => ["ops", "settings", key] as const;

async function settingsCall(path: string, method: string, body: object | undefined, fallback: string): Promise<OpsPlaybookSettingsView> {
  const r = await apiFetch<unknown>(path, { method, ...(body ? { body } : {}) });
  if (!r.ok) throw apiRefusal(r.error, fallback);
  return opsPlaybookSettingsViewSchema.parse(r.data);
}

export function useOpsPlaybookSettings(key: Ref<string>) {
  return useQuery({
    queryKey: computed(() => opsSettingsKey(key.value)),
    queryFn: () => settingsCall(`/api/ops/playbooks/${encodeURIComponent(key.value)}/settings`, "GET", undefined, "Could not load this check's settings"),
    enabled: computed(() => key.value !== ""),
  });
}

/** `GET /api/ops/playbooks` — the runner's own list (ORC-K6), which the Automations card lists one row each of. */
export function useOpsPlaybookList() {
  return useQuery({
    queryKey: ["ops", "playbooks"] as const,
    queryFn: async (): Promise<OpsPlaybookList> => {
      const r = await apiFetch<unknown>("/api/ops/playbooks", { method: "GET" });
      if (!r.ok) throw apiRefusal(r.error, "Could not list the automations");
      return opsPlaybookListSchema.parse(r.data);
    },
  });
}

/**
 * Each listed playbook's settings view, under the same cache key its own page reads (`opsSettingsKey`), so a switch
 * flipped on a row is the switch the worker's page shows, and the other way round.
 */
export function useOpsSettingsFor(keys: Ref<readonly string[]>) {
  return useQueries({
    queries: computed(() =>
      keys.value.map((key) => ({
        queryKey: opsSettingsKey(key),
        queryFn: () => settingsCall(`/api/ops/playbooks/${encodeURIComponent(key)}/settings`, "GET", undefined, "Could not load this automation's settings"),
      })),
    ),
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

/** Pilot, holdout, limits, minutes and the switch (D-ORC50): down asks nothing, up asks for a fresh sign-in. */
export function useSaveOpsSettings(key: Ref<string>) {
  return useViewWrite<OpsSettingsPatch>(key, (k, patch) =>
    settingsCall(`/api/ops/playbooks/${encodeURIComponent(k)}/settings`, "PUT", patch, "Could not save the settings"),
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

/**
 * A worker's switch for ANY worker (D-ORC50): the Automations table flips a row's, the worker's page its own, through
 * the same PUT `useSaveOpsSettings` sends, so the table needs no hook per row. The answer is that worker's view.
 */
export function useSaveOpsSwitch() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { key: string; mode: OpsMode; from: OpsMode }) =>
      settingsCall(`/api/ops/playbooks/${encodeURIComponent(v.key)}/settings`, "PUT", { mode: v.mode, from: v.from }, "Could not save the settings"),
    onSuccess: (view) => qc.setQueryData(opsSettingsKey(view.playbook.key), view),
  });
}
