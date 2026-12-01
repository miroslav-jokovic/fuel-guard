import { useMutation, useQueryClient } from "@tanstack/vue-query";
import { apiFetch } from "@/lib/api";
import { uploadScanThrough } from "@/features/recruitment/useHiringEvidence";
import { applicantChecklistKey } from "@/features/recruitment/useApplicantChecklist";
import { inviteKey } from "@/features/recruitment/useApplicationInvites";

/**
 * Papers the applicant signed in ink, uploaded in the office (ADD-AND-SEND-PLAN.md AS-5, D-AS3, D-AS6): the
 * §391.21 application (`/paper-application`) and the driver handbook (`/paper-handbook`). Both doors take the
 * same two calls and the same body — the scan, then the date written on the paper.
 *
 * The recruitment section's doors, because a recruiter is `roster: view` and every `/api/compliance` write
 * refuses them (`useHiringEvidence.ts`' reason).
 */
export type SignedPaper = "application" | "handbook";

export interface SignedPaperInput {
  driverId: string;
  /** The date the applicant signed, as written on the paper. */
  signedOn: string;
  file: File;
}
export interface SignedPaperResult {
  recordId: string;
  documentId: string;
  /** Application only: the invitation the scan now stands for, and the copy it replaced. */
  invitationId?: string;
  replacedDocumentId?: string | null;
}

export const signedPaperBase = (paper: SignedPaper, driverId: string) =>
  `/api/recruitment/applicants/${encodeURIComponent(driverId)}/paper-${paper}`;

export function useRecordSignedPaper(paper: SignedPaper) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: SignedPaperInput): Promise<SignedPaperResult> => {
      const base = signedPaperBase(paper, input.driverId);
      const documentId = await uploadScanThrough(base, input.file);
      const filed = await apiFetch<SignedPaperResult>(base, {
        method: "POST",
        body: { document_id: documentId, signed_on: input.signedOn },
      });
      if (!filed.ok || !filed.data) throw new Error(filed.error?.message ?? "Could not record the paper.");
      return filed.data;
    },
    onSuccess: (_r, input) => {
      // The scan moves checklist steps, the DQ file and (for the application) the invitation row (D-AS14).
      void qc.invalidateQueries({ queryKey: inviteKey(input.driverId) });
      void qc.invalidateQueries({ queryKey: applicantChecklistKey(input.driverId) });
      void qc.invalidateQueries({ queryKey: ["compliance"] });
    },
  });
}
