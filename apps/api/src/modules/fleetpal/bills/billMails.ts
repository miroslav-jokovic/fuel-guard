import type { SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "../../../env.js";
import type { BillArrival, OpenRepairBillRun } from "../../broker-mail/index.js";

/**
 * The bill-run opener lane M's mover calls (REPAIR-WORKER-PLAN RW-B3, D-RW23; the contract is RW-M2's log
 * §"The opener contract"): it records the arrived file in `repair_bill_mails` (0743), and that row IS the bill
 * being durably the bills worker's — the worker (RW-B4) sweeps the ledger's open rows and opens its run from
 * there. Recording before any run exists keeps the mover's promise even while the `repair_bills` playbook is
 * not loaded: an action runs only as a planned step of a loaded playbook (D-RW31, `runner.ts` `no_playbook`), so
 * a run started from here before RW-B4 would fail, and the bill with it.
 *
 * ── IDEMPOTENT ON (org, internet message id, SHA-256) ────────────────────────────────────────────────
 * The mover moves a row again when its purge failed (its rule 1). `record_repair_bill_mail` answers the same row
 * for the same three (`created = false`), under the table's unique key, so a second delivery records nothing.
 * The same bytes from ANOTHER mail become a `duplicate` of the first row, decided inside the function under a
 * lock on (org, SHA-256) — two forwards of one bill never become two bills.
 *
 * ── WHICH DOCUMENT SOURCE ────────────────────────────────────────────────────────────────────────────
 * Measured on origin/main (2026-12-08): `intakeStoredBytes` returns a source id BEFORE its `document_sources`
 * row exists — the row is written by the queued `document_intake` job (`runIntake`, intake.ts:153) once the file
 * is rendered — and when two intakes of the same bytes race, `runIntake` folds the second into the first, so
 * the id the mover holds may never become a row ("a source is found again by its bytes, never by the id
 * dispatched here", storedBytes.ts). The opener therefore finds the source by the org's unique (org_id, sha256)
 * key and, until intake has written it, answers `intake_pending`: the mover keeps the inbox row, and its next
 * pass re-runs intake, which now finds the source and only re-requests the read (`reuseDone`). 0743's foreign
 * key to `document_sources` stays strict.
 */

export const REPAIR_BILL_MAIL_FN = "record_repair_bill_mail";

export type RecordedBillMail = { id: string; state: string; duplicateOf: string | null; created: boolean };

/** The org's source holding these bytes, or null while intake has not written it. `unique (org_id, sha256)` (0448). */
export async function sourceIdOfBytes(admin: SupabaseClient, orgId: string, sha256: string): Promise<string | null> {
  const { data, error } = await admin.from("document_sources").select("id").eq("org_id", orgId).eq("sha256", sha256).maybeSingle();
  if (error) throw new Error(`document_sources: ${error.message}`);
  return (data as { id: string } | null)?.id ?? null;
}

const SHA256 = /^[0-9a-f]{64}$/;

export async function recordBillMail(admin: SupabaseClient, arrival: BillArrival, sourceId: string): Promise<RecordedBillMail> {
  const { data, error } = await admin.rpc(REPAIR_BILL_MAIL_FN, {
    p_org: arrival.orgId,
    p_mailbox: arrival.mailbox,
    p_internet_message_id: arrival.internetMessageId,
    p_received_at: arrival.receivedAt,
    p_file_name: arrival.fileName,
    p_file_sha256: arrival.sha256,
    p_document_source_id: sourceId,
  });
  if (error) throw new Error(`${REPAIR_BILL_MAIL_FN}: ${(error as { message?: string }).message ?? String(error)}`);
  const row = (Array.isArray(data) ? data[0] : data) as { id: string; state: string; duplicate_of: string | null; created: boolean } | undefined;
  if (!row?.id) throw new Error(`${REPAIR_BILL_MAIL_FN}: returned no row`);
  return { id: row.id, state: row.state, duplicateOf: row.duplicate_of, created: row.created };
}

/** `OpenRepairBillRun` (RW-M2): `{ ok: true }` only once the ledger row is committed. */
export const openRepairBillRun: OpenRepairBillRun = async (admin: SupabaseClient, _env: Env, arrival: BillArrival) => {
  if (!SHA256.test(arrival.sha256)) return { ok: false, error: "the arrival's SHA-256 is not 64 lower-case hex digits" };
  try {
    const sourceId = await sourceIdOfBytes(admin, arrival.orgId, arrival.sha256);
    if (!sourceId) return { ok: false, error: "intake_pending: document intake has not written the source yet" };
    await recordBillMail(admin, arrival, sourceId);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};
