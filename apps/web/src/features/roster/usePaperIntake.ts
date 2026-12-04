import { computed, type Ref } from "vue";
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import type { DriverSentPapersResponse, PaperBatchResponse, PaperDiscardRequest, PaperFileRequest, PaperStackRegisterResponse } from "@silvicom/shared";
import { apiFetch } from "@/lib/api";
import { supabase } from "@/lib/supabase";
import { sha256Hex } from "@/composables/useCompliance";

/**
 * Scanned stacks of paper driver files, client side (DRIVER-PAPER-INTAKE-PLAN PI4).
 *
 * Upload is the reader intake's three steps: register (the API answers a signed upload, or that these
 * exact bytes are already on file), PUT the bytes straight to Storage (a 50 MB scan never passes
 * through the API), then tell the API the upload finished so the split is queued. The hash is taken
 * here, before the upload, so the worker can refuse bytes that are not the ones registered.
 *
 * The batch is polled every four seconds only while something is still moving — a stack uploading,
 * waiting or splitting, or a piece still being read — and not at all once everything has settled.
 */
const BUCKET = "paper-intake";
const KEY = ["compliance", "paper-intake"] as const;

export function usePaperBatch(batchId: Ref<string | null>) {
  return useQuery({
    queryKey: [...KEY, batchId] as const,
    enabled: computed(() => !!batchId.value),
    queryFn: async (): Promise<PaperBatchResponse> => {
      const res = await apiFetch<PaperBatchResponse>(`/api/compliance/paper-intake/batches/${batchId.value}`);
      if (!res.ok || !res.data) throw new Error(res.error?.message ?? "Could not load the uploads.");
      return res.data;
    },
    refetchInterval: (query) => {
      const data = query.state.data as PaperBatchResponse | undefined;
      const moving = (data?.stacks ?? []).some(
        (s) => (s.status !== "split" && s.status !== "failed") || (s.reading?.pending ?? 0) > 0,
      );
      return moving ? 4_000 : false;
    },
  });
}

export function useUploadStack() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ file, batchId }: { file: File; batchId: string }): Promise<{ stackId: string; duplicate: boolean }> => {
      const sha256 = await sha256Hex(await file.arrayBuffer());
      const reg = await apiFetch<PaperStackRegisterResponse>("/api/compliance/paper-intake/stacks", {
        method: "POST",
        body: { batchId, fileName: file.name, sha256, bytes: file.size },
      });
      if (!reg.ok || !reg.data) throw new Error(reg.error?.message ?? "Could not start the upload.");
      if (reg.data.duplicate || !reg.data.storagePath || !reg.data.token) return { stackId: reg.data.stackId, duplicate: true };
      const { error } = await supabase.storage
        .from(BUCKET)
        .uploadToSignedUrl(reg.data.storagePath, reg.data.token, file, { contentType: "application/pdf" });
      // A 409 means the object is already there — a retry of an upload that in fact succeeded.
      if (error && !/already exists|duplicate/i.test(error.message)) throw new Error(error.message);
      const done = await apiFetch(`/api/compliance/paper-intake/stacks/${reg.data.stackId}/complete`, { method: "POST" });
      if (!done.ok) throw new Error(done.error?.message ?? "The upload finished but could not be queued.");
      return { stackId: reg.data.stackId, duplicate: false };
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: KEY }),
  });
}

/**
 * The med card and CDL photos drivers sent, waiting for a person (DOC2, Q-DA4). Polled every ten seconds while a
 * photo is still being read — its dates arrive with the read — and not at all once every row has its answer.
 * Filing or setting one aside refreshes it through the shared key prefix.
 */
export function useDriverSentPapers() {
  return useQuery({
    queryKey: [...KEY, "from-drivers"] as const,
    queryFn: async (): Promise<DriverSentPapersResponse> => {
      const res = await apiFetch<DriverSentPapersResponse>("/api/compliance/paper-intake/from-drivers");
      if (!res.ok || !res.data) throw new Error(res.error?.message ?? "Could not load the papers drivers sent.");
      return res.data;
    },
    refetchInterval: (query) => ((query.state.data as DriverSentPapersResponse | undefined)?.items.some((i) => i.reading) ? 10_000 : false),
  });
}

/** A five-minute signed URL to the photo a driver sent. */
export async function fetchDriverPhotoUrl(itemId: string): Promise<string> {
  const res = await apiFetch<{ url: string }>(`/api/compliance/paper-intake/items/${itemId}/photo`);
  if (!res.ok || !res.data) throw new Error(res.error?.message ?? "Could not open that photo.");
  return res.data.url;
}

/** A five-minute signed URL to one piece's PDF. */
export async function fetchPieceUrl(stackId: string, partIndex: number): Promise<string> {
  const res = await apiFetch<{ url: string }>(`/api/compliance/paper-intake/stacks/${stackId}/parts/${partIndex}`);
  if (!res.ok || !res.data) throw new Error(res.error?.message ?? "Could not open those pages.");
  return res.data.url;
}

/**
 * File a reviewed paper, or set it aside (PI5). Both refresh the batch, and filing refreshes every driver
 * file read (`["compliance"]`): the paper is now evidence, and the Drivers File column counts it.
 */
export function useFilePaper() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ itemId, body }: { itemId: string; body: PaperFileRequest }) => {
      const res = await apiFetch<{ status: "filed" | "duplicate" }>(`/api/compliance/paper-intake/items/${itemId}/file`, { method: "POST", body });
      if (!res.ok || !res.data) throw new Error(res.error?.message ?? "Could not file that paper.");
      return res.data;
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["compliance"] }),
  });
}

export function useDiscardPaper() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ itemId, reason }: { itemId: string; reason: PaperDiscardRequest["reason"] }) => {
      const res = await apiFetch(`/api/compliance/paper-intake/items/${itemId}/discard`, { method: "POST", body: { reason } });
      if (!res.ok) throw new Error(res.error?.message ?? "Could not set that paper aside.");
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: KEY }),
  });
}

/** "Pages 4–5" from the stack's own numbers, which may skip a blank page left out ("Pages 3, 5–6"). */
export function pagesLabel(pages: number[]): string {
  const runs: Array<[number, number]> = [];
  for (const p of pages) {
    const last = runs[runs.length - 1];
    if (last && last[1] === p - 1) last[1] = p;
    else runs.push([p, p]);
  }
  const text = runs.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join(", ");
  return `${pages.length === 1 ? "Page" : "Pages"} ${text}`;
}
