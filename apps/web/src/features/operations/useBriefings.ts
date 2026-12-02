import { computed, type Ref } from "vue";
import { useQuery } from "@tanstack/vue-query";
import type { BriefingDetail, BriefingList } from "@silvicom/shared";
import { apiFetch } from "@/lib/api";
import { toneClass } from "@/lib/badges";

/**
 * The Briefings page's reads (OPERATIONS-ORCHESTRATOR-PLAN ORC-R1): the caller's own past briefing emails,
 * as sent. The server decides whose they are — these send no user id, only ask.
 */

async function getJson<T>(path: string): Promise<T> {
  const res = await apiFetch<T>(path);
  if (!res.ok || !res.data) throw new Error(res.error?.message ?? "Could not load briefings");
  return res.data;
}

export function useBriefingList() {
  return useQuery({ queryKey: ["briefings"], queryFn: () => getJson<BriefingList>("/api/briefings") });
}

export function useBriefing(id: Ref<string | null>) {
  return useQuery({
    queryKey: computed(() => ["briefings", id.value]),
    queryFn: () => getJson<BriefingDetail>(`/api/briefings/${encodeURIComponent(id.value!)}`),
    enabled: computed(() => id.value !== null),
  });
}

/** The delivery's outcome, in the office's words. */
export const BRIEFING_STATUS_LABELS: Record<BriefingList["briefings"][number]["status"], string> = {
  sent: "Sent",
  queued: "Sending",
  failed: "Not delivered",
  skipped: "Not sent",
};

export const briefingStatusClass = (status: string): string =>
  toneClass(status === "sent" ? "success" : status === "failed" ? "danger" : "neutral");
