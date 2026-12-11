import type { SupabaseClient } from "@supabase/supabase-js";
import { repairBillHandOffText, repairBillSchema, type FollowUpCaseBill } from "@silvicom/shared";
import { readOfBytes } from "../../document-reading/index.js";
import { readBillBytes, type BillBytes } from "./billBytes.js";

/**
 * The bills on one Follow-ups case (REPAIR-WORKER-PLAN; lane B audit B#3, MAIN ruling 2026-12-10 Q1, migration 0770).
 *
 * The worker names the case each bill went to (`repair_bill_mails.follow_up_id`, written with the `handed_off`
 * settle), so the drawer lists every bill on the case — a second bill on the same truck joins the first one's case
 * (D-ORC8) and gets its own line, never overwriting the first. Each line carries why the bill is a person's (the
 * ledger's reason, in words) and, from the bill's own read, the invoice number, total and shop AS READ — the same read
 * the worker decided on (`readOfBytes`, newest `repair_bill` read of those bytes).
 *
 * Every query filters by org AND case: the service role bypasses RLS, so the filter is the tenant boundary.
 */

/** A case holds a day's bills on one truck (D-ORC8's window); a hundred is a loop, not a desk, and is cut there. */
export const CASE_BILLS_LIMIT = 100;

interface CaseBillRow {
  id: string;
  file_name: string | null;
  mailbox: string;
  received_at: string;
  hand_off_reason: string | null;
  file_sha256: string;
  document_source_id: string | null;
}

async function readFields(admin: SupabaseClient, orgId: string, row: CaseBillRow): Promise<Pick<FollowUpCaseBill, "invoiceNumber" | "total" | "vendorName">> {
  const none = { invoiceNumber: null, total: null, vendorName: null };
  if (!row.document_source_id) return none;
  const read = await readOfBytes(admin, orgId, row.file_sha256, "repair_bill");
  if (read.status !== "done") return none;
  const bill = repairBillSchema.safeParse(read.result);
  if (!bill.success) return none;
  return { invoiceNumber: bill.data.invoiceNumber ?? null, total: bill.data.total ?? null, vendorName: bill.data.vendor?.name ?? null };
}

export async function readCaseBills(admin: SupabaseClient, orgId: string, caseId: string): Promise<FollowUpCaseBill[]> {
  const { data, error } = await admin
    .from("repair_bill_mails")
    .select("id, file_name, mailbox, received_at, hand_off_reason, file_sha256, document_source_id")
    .eq("org_id", orgId)
    .eq("follow_up_id", caseId)
    .order("received_at", { ascending: true })
    .limit(CASE_BILLS_LIMIT);
  if (error) throw new Error(`repair_bill_mails case bills: ${error.message}`);
  const rows = (data ?? []) as CaseBillRow[];
  return Promise.all(
    rows.map(async (r) => ({
      id: r.id,
      fileName: r.file_name,
      mailbox: r.mailbox,
      receivedAt: r.received_at,
      reason: repairBillHandOffText(r.hand_off_reason),
      ...(await readFields(admin, orgId, r)),
      hasFile: r.document_source_id !== null,
    })),
  );
}

/**
 * One bill's file, for the drawer's link — only a bill on THIS case of THIS org (so a case id the caller may see never
 * opens another case's bill), read back from intake's stored file and checked against its SHA-256 (`readBillBytes`).
 */
export async function readCaseBillFile(admin: SupabaseClient, orgId: string, caseId: string, billId: string): Promise<BillBytes & { fileName?: string | null }> {
  const { data, error } = await admin
    .from("repair_bill_mails")
    .select("document_source_id, file_name")
    .eq("org_id", orgId)
    .eq("follow_up_id", caseId)
    .eq("id", billId)
    .maybeSingle();
  if (error) return { ok: false, code: "storage_failed", error: `repair_bill_mails: ${error.message}` };
  const row = data as { document_source_id: string | null; file_name: string | null } | null;
  if (!row?.document_source_id) return { ok: false, code: "not_found", error: "no stored file for this bill on this case" };
  const bytes = await readBillBytes(admin, orgId, row.document_source_id);
  return bytes.ok ? { ...bytes, fileName: row.file_name } : bytes;
}
