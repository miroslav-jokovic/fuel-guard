import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import type { UnitPaperAcceptRequest, UnitPaperAcceptResponse, UnitPaperReviewResponse } from "@silvicom/shared";
import { apiFetch } from "@/lib/api";

/**
 * Truck and trailer papers waiting for their dates (UNIT-RECORDS-PLAN UR2), client side.
 *
 * Polled every five seconds only while the reader still has papers in hand; settled, not at all. An accept
 * invalidates the unit files too, so the truck's file shows the new record without a reload (D-UR6).
 */
const KEY = ["compliance", "unit-papers"] as const;
/** The accept route takes at most 500 items; smaller requests keep each one well inside a request timeout. */
const ACCEPT_CHUNK = 100;

export function useUnitPapersQuery() {
  return useQuery({
    queryKey: KEY,
    queryFn: async (): Promise<UnitPaperReviewResponse> => {
      const res = await apiFetch<UnitPaperReviewResponse>("/api/compliance/unit-papers");
      if (!res.ok || !res.data) throw new Error(res.error?.message ?? "Could not load the papers to check.");
      return res.data;
    },
    refetchInterval: (query) => ((query.state.data as UnitPaperReviewResponse | undefined)?.counts.reading ? 5_000 : false),
  });
}

function useInvalidate() {
  const qc = useQueryClient();
  // The whole `compliance` prefix, as every compliance write here does: the unit files, a unit's
  // documents and its record history all hang off it.
  return () => void qc.invalidateQueries({ queryKey: ["compliance"] });
}

export function useReadUnitPapers() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async (): Promise<{ queued: boolean }> => {
      const res = await apiFetch<{ queued: boolean }>("/api/compliance/unit-papers/read", { method: "POST" });
      if (!res.ok || !res.data) throw new Error(res.error?.message ?? "Could not start reading the papers.");
      return res.data;
    },
    onSuccess: invalidate,
  });
}

export function useAcceptUnitPapers() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async (req: UnitPaperAcceptRequest): Promise<UnitPaperAcceptResponse> => {
      const out: UnitPaperAcceptResponse = { accepted: [], refused: [] };
      for (let i = 0; i < req.items.length; i += ACCEPT_CHUNK) {
        const res = await apiFetch<UnitPaperAcceptResponse>("/api/compliance/unit-papers/accept", {
          method: "POST",
          body: { ...req, items: req.items.slice(i, i + ACCEPT_CHUNK) },
        });
        if (!res.ok || !res.data) throw new Error(res.error?.message ?? "Could not accept those papers.");
        out.accepted.push(...res.data.accepted);
        out.refused.push(...res.data.refused);
      }
      return out;
    },
    onSettled: invalidate,
  });
}

export function useDiscardUnitPaper() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async ({ id, reason }: { id: string; reason: string }) => {
      const res = await apiFetch(`/api/compliance/unit-papers/items/${id}/discard`, { method: "POST", body: { reason } });
      if (!res.ok) throw new Error(res.error?.message ?? "Could not set that paper aside.");
    },
    onSuccess: invalidate,
  });
}

/** A signed download of the paper on file — the same route every file's "View" uses (audited there). */
export async function fetchPaperUrl(documentId: string): Promise<string> {
  const res = await apiFetch<{ url: string }>(`/api/compliance/documents/${documentId}/download`);
  if (!res.ok || !res.data) throw new Error(res.error?.message ?? "Could not open the paper.");
  return res.data.url;
}
