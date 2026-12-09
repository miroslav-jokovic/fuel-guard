import type { SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "../../../env.js";
import type { BillArrival, OpenRepairBillRun } from "../../broker-mail/index.js";
import { intakeRefusalOfBytes } from "../../document-reading/index.js";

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
 *
 * ── A FILE INTAKE REFUSED (lane B audit B#2, 0755) ───────────────────────────────────────────────────
 * Intake writes no source for a file it refuses (a signature logo under 800 px, a PDF over the page cap, an
 * encrypted PDF), so "wait for the source" alone waited for ever: `intake_pending` on every pass, the inbox row
 * kept, intake re-run every two minutes, twenty of them stopping every bill behind. While no source exists the
 * opener therefore asks intake whether it REFUSED these bytes (`intakeRefusalOfBytes`, since the mail arrived); if
 * so the file is recorded with its refusal and no source (`record_refused_repair_bill_mail`), the mover purges it,
 * and the bills worker hands it to a person as `intake_refused` — through its run, so Shadow writes nothing.
 */

export const REPAIR_BILL_MAIL_FN = "record_repair_bill_mail";
export const REFUSED_BILL_MAIL_FN = "record_refused_repair_bill_mail";

export type RecordedBillMail = { id: string; state: string; duplicateOf: string | null; created: boolean };

/** The org's source holding these bytes, or null while intake has not written it. `unique (org_id, sha256)` (0448). */
export async function sourceIdOfBytes(admin: SupabaseClient, orgId: string, sha256: string): Promise<string | null> {
  const { data, error } = await admin.from("document_sources").select("id").eq("org_id", orgId).eq("sha256", sha256).maybeSingle();
  if (error) throw new Error(`document_sources: ${error.message}`);
  return (data as { id: string } | null)?.id ?? null;
}

const SHA256 = /^[0-9a-f]{64}$/;

async function recordRow(admin: SupabaseClient, fn: string, arrival: BillArrival, last: Record<string, string>): Promise<RecordedBillMail> {
  const { data, error } = await admin.rpc(fn, {
    p_org: arrival.orgId,
    p_mailbox: arrival.mailbox,
    p_internet_message_id: arrival.internetMessageId,
    p_received_at: arrival.receivedAt,
    p_file_name: arrival.fileName,
    p_file_sha256: arrival.sha256,
    ...last,
  });
  if (error) throw new Error(`${fn}: ${(error as { message?: string }).message ?? String(error)}`);
  const row = (Array.isArray(data) ? data[0] : data) as { id: string; state: string; duplicate_of: string | null; created: boolean } | undefined;
  if (!row?.id) throw new Error(`${fn}: returned no row`);
  return { id: row.id, state: row.state, duplicateOf: row.duplicate_of, created: row.created };
}

export const recordBillMail = (admin: SupabaseClient, arrival: BillArrival, sourceId: string): Promise<RecordedBillMail> =>
  recordRow(admin, REPAIR_BILL_MAIL_FN, arrival, { p_document_source_id: sourceId });

/** 0755: a file intake refused — no source, its refusal instead. */
export const recordRefusedBillMail = (admin: SupabaseClient, arrival: BillArrival, refusal: string): Promise<RecordedBillMail> =>
  recordRow(admin, REFUSED_BILL_MAIL_FN, arrival, { p_intake_refusal: refusal });

/** `OpenRepairBillRun` (RW-M2): `{ ok: true }` only once the ledger row is committed. */
export const openRepairBillRun: OpenRepairBillRun = async (admin: SupabaseClient, _env: Env, arrival: BillArrival) => {
  if (!SHA256.test(arrival.sha256)) return { ok: false, error: "the arrival's SHA-256 is not 64 lower-case hex digits" };
  try {
    const sourceId = await sourceIdOfBytes(admin, arrival.orgId, arrival.sha256);
    if (!sourceId) {
      const refusal = await intakeRefusalOfBytes(admin, arrival.orgId, arrival.sha256, arrival.receivedAt);
      if (!refusal) return { ok: false, error: "intake_pending: document intake has not written the source yet" };
      await recordRefusedBillMail(admin, arrival, refusal);
      return { ok: true };
    }
    await recordBillMail(admin, arrival, sourceId);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};
