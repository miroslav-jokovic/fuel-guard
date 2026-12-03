import { computed, type Ref } from "vue";
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { opsReviewResultSchema, opsReviewSampleSchema, type OpsReviewRequest, type OpsReviewResult, type OpsReviewSample } from "@silvicom/shared";
import { apiFetch } from "@/lib/api";
import { apiRefusal } from "@/composables/useStepUpRetry";

/**
 * `/operations/review`'s reads and writes (OPERATIONS-ORCHESTRATOR-PLAN D-ORC31, ORC-R2b; ORC-K5's
 * `/api/ops/reviews`). The sample is the server's seeded draw of one carrier day, the same for every reviewer
 * (`opsReviewSample`), so this asks for a day and never chooses decisions. Parsed with lane K's schemas.
 *
 * Who may review is the API's, derived from the playbook's case category (Q-ORC13): a caller outside that
 * section is refused `forbidden`, and a category no section owns `no_reviewer`. The page says which.
 */

export const opsReviewKey = (playbook: string, day: string) => ["ops", "reviews", playbook, day] as const;

export function useOpsReviewSample(playbook: Ref<string>, day: Ref<string>) {
  return useQuery({
    queryKey: computed(() => opsReviewKey(playbook.value, day.value)),
    queryFn: async (): Promise<OpsReviewSample> => {
      const q = new URLSearchParams({ playbook: playbook.value, ...(day.value ? { day: day.value } : {}) });
      const r = await apiFetch<unknown>(`/api/ops/reviews/sample?${q.toString()}`);
      if (!r.ok) throw apiRefusal(r.error, "Could not load the decisions to review");
      return opsReviewSampleSchema.parse(r.data);
    },
    enabled: computed(() => playbook.value !== ""),
  });
}

/** One verdict. A correction is a new review (D-ORC31), so the sample is read again to show the newest. */
export function useRecordOpsReview() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (review: OpsReviewRequest): Promise<OpsReviewResult> => {
      const r = await apiFetch<unknown>("/api/ops/reviews", { method: "POST", body: review });
      if (!r.ok) throw apiRefusal(r.error, "Could not record the review");
      return opsReviewResultSchema.parse(r.data);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["ops"] }),
  });
}
