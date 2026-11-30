import { useMutation, useQueryClient } from "@tanstack/vue-query";
import { apiFetch } from "@/lib/api";
import { uploadScanThrough } from "@/features/recruitment/useHiringEvidence";
import { applicantChecklistKey } from "@/features/recruitment/useApplicantChecklist";
import { inviteKey } from "@/features/recruitment/useApplicationInvites";

/**
 * The applicant's application signed in ink, uploaded in the office (ADD-AND-SEND-PLAN.md AS-5, D-AS6).
 *
 * `/api/recruitment/applicants/:id/paper-application` — the recruitment section's door, because a recruiter
 * is `roster: view` and every `/api/compliance` write refuses them (`useHiringEvidence.ts`' reason).
 */
export interface PaperApplicationInput {
  driverId: string;
  /** The date the applicant signed, as written on the paper. */
  signedOn: string;
  file: File;
}
export interface PaperApplicationResult {
  recordId: string;
  documentId: string;
  invitationId: string;
  replacedDocumentId: string | null;
}

export const paperApplicationBase = (driverId: string) =>
  `/api/recruitment/applicants/${encodeURIComponent(driverId)}/paper-application`;

export function useRecordPaperApplication() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: PaperApplicationInput): Promise<PaperApplicationResult> => {
      const base = paperApplicationBase(input.driverId);
      const documentId = await uploadScanThrough(base, input.file);
      const filed = await apiFetch<PaperApplicationResult>(base, {
        method: "POST",
        body: { document_id: documentId, signed_on: input.signedOn },
      });
      if (!filed.ok || !filed.data) throw new Error(filed.error?.message ?? "Could not record the application.");
      return filed.data;
    },
    onSuccess: (_r, input) => {
      // The scan moves four checklist steps, the invitation row and the DQ file at once (D-AS14).
      void qc.invalidateQueries({ queryKey: inviteKey(input.driverId) });
      void qc.invalidateQueries({ queryKey: applicantChecklistKey(input.driverId) });
      void qc.invalidateQueries({ queryKey: ["compliance"] });
    },
  });
}
