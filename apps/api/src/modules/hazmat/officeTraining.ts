import type { SupabaseClient } from "@supabase/supabase-js";
import { hazmatTrainingGaps } from "@silvicom/shared";
import { CERT_SNAPSHOT_COLS, toSnapshot, type CertRow } from "./qualification.js";

/**
 * The §172.704(a) training types an office person lacks today (LOAD-WIZARD-PLAN Q-LW6 (b), owner 2026-12-03:
 * "record office training in 360 and refuse an approval without a current one"). Their training is filed like a
 * driver's — `certifications` with `subject_type = 'user'` (0710) — and judged by the same rule the driver
 * qualification gate uses (`hazmatTrainingGaps`), including in-depth security when the carrier holds a security
 * plan. Empty = trained. Org-scoped on both reads: the service role bypasses RLS.
 */
export async function officeTrainingGaps(admin: SupabaseClient, orgId: string, userId: string, now: Date = new Date()): Promise<string[]> {
  const [own, org] = await Promise.all([
    admin.from("certifications").select(CERT_SNAPSHOT_COLS)
      .eq("org_id", orgId).eq("subject_type", "user").eq("subject_id", userId).eq("kind", "hazmat_training").is("superseded_by", null),
    admin.from("certifications").select("kind")
      .eq("org_id", orgId).eq("subject_type", "organization").eq("kind", "security_plan").is("superseded_by", null),
  ]);
  if (own.error) throw new Error(`certifications: ${own.error.message}`);
  if (org.error) throw new Error(`certifications: ${org.error.message}`);
  const certs = ((own.data ?? []) as CertRow[]).map(toSnapshot);
  return hazmatTrainingGaps(certs, now.toISOString().slice(0, 10), (org.data ?? []).length > 0);
}
