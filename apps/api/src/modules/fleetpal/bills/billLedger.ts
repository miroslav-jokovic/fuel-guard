import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * The bills worker's reads and its one write on the bills ledger (`repair_bill_mails`, 0743; REPAIR-WORKER-PLAN
 * RW-B4). The ledger is this module's table: the `repair_bills` playbook's runtime (orchestration/playbooks/
 * repairBills) reaches it only through these, bound to the admin client at the composition root.
 *
 * Every read is org-scoped by hand: the service role bypasses RLS (CLAUDE.md), and the table has no client policy.
 */

/** A row the worker has not settled: `received`, or `failed` and to be tried again (0743's partial index). */
export const OPEN_BILL_MAIL_STATES = ["received", "failed"] as const;
const SETTLED_PLACED = ["drafted", "attached", "handed_off"] as const;

export interface BillMailRow {
  id: string;
  state: string;
  fileSha256: string;
  fileName: string | null;
  receivedAt: string;
  firstSeenAt: string;
  /** The file's document source; null exactly when intake refused it (0761). */
  documentSourceId: string | null;
  /** Intake's refusal code when it would not read the file (0761, `INTAKE_REFUSALS`), else null. */
  intakeRefusal: string | null;
  /** The run carrying it now (0743 `run_id`, stamped by the run itself — B#6); null before its first run. */
  runId: string | null;
}

interface Row {
  id: string; state: string; file_sha256: string; file_name: string | null; received_at: string; first_seen_at: string;
  document_source_id: string | null; intake_refusal: string | null; run_id: string | null;
}
const COLUMNS = "id, state, file_sha256, file_name, received_at, first_seen_at, document_source_id, intake_refusal, run_id";
const rowOf = (r: Row): BillMailRow => ({
  id: r.id, state: r.state, fileSha256: r.file_sha256, fileName: r.file_name, receivedAt: r.received_at, firstSeenAt: r.first_seen_at,
  documentSourceId: r.document_source_id, intakeRefusal: r.intake_refusal, runId: r.run_id,
});

export const isSettledBillMail = (state: string): boolean => !(OPEN_BILL_MAIL_STATES as readonly string[]).includes(state);

export async function readBillMail(admin: SupabaseClient, orgId: string, id: string): Promise<BillMailRow | null> {
  const { data, error } = await admin.from("repair_bill_mails").select(COLUMNS).eq("org_id", orgId).eq("id", id).maybeSingle();
  if (error) throw new Error(`repair_bill_mails: ${error.message}`);
  return data ? rowOf(data as Row) : null;
}

/**
 * The org's open rows, oldest first — the detector's sweep. Bounded: about 140 bills arrive a month (the plan's
 * measure), so 500 open rows is a stuck worker, and the oldest are the ones to carry first.
 */
export const OPEN_BILL_MAILS_LIMIT = 500;

export async function openBillMails(admin: SupabaseClient, orgId: string): Promise<BillMailRow[]> {
  const { data, error } = await admin
    .from("repair_bill_mails").select(COLUMNS).eq("org_id", orgId).in("state", [...OPEN_BILL_MAIL_STATES])
    .order("first_seen_at", { ascending: true }).limit(OPEN_BILL_MAILS_LIMIT);
  if (error) throw new Error(`repair_bill_mails: ${error.message}`);
  return ((data ?? []) as Row[]).map(rowOf);
}

/**
 * Another row of the org already placed these bytes (the matcher's `alreadySettled`, RW-B2). A `duplicate` row is
 * not one: it is settled at insert as a pointer to the first row (0743), which is this one or the one asked about.
 */
export async function fileAlreadySettled(admin: SupabaseClient, orgId: string, sha256: string, exceptId: string): Promise<boolean> {
  const { data, error } = await admin
    .from("repair_bill_mails").select("id").eq("org_id", orgId).eq("file_sha256", sha256).in("state", [...SETTLED_PLACED])
    .neq("id", exceptId).limit(1);
  if (error) throw new Error(`repair_bill_mails: ${error.message}`);
  return (data ?? []).length > 0;
}

/**
 * Settles an open row as handed to a person. Only from `received` / `failed`: a settled outcome is final (0743 RB002),
 * so a second settle — a replayed cycle, two runners — finds the row settled and answers so instead of raising.
 */
export async function settleBillMailHandedOff(
  admin: SupabaseClient, orgId: string, id: string, reason: string, followUpId: string | null, now: Date,
): Promise<"settled" | "already_settled"> {
  const { data, error } = await admin
    .from("repair_bill_mails")
    // 0770 (B#3): the case the hand-off went to, in the same update that settles the row — final after it.
    .update({ state: "handed_off", hand_off_reason: reason, follow_up_id: followUpId, settled_at: now.toISOString(), last_tried_at: now.toISOString() })
    .eq("org_id", orgId).eq("id", id).in("state", [...OPEN_BILL_MAIL_STATES])
    .select("id");
  if (error) throw new Error(`repair_bill_mails settle: ${error.message}`);
  if ((data ?? []).length > 0) return "settled";
  const row = await readBillMail(admin, orgId, id);
  if (row && isSettledBillMail(row.state)) return "already_settled";
  throw new Error(`repair_bill_mails settle: row ${id} is not this org's`);
}

/**
 * The run now carrying an open row (lane B audit B#6): `run_id` names it, so a person or a query can go from the
 * bill to what the worker did. Stamped by the run's own first look; only on an open row (0743: settled is final).
 * Bookkeeping, not an outcome — it changes no state, so Shadow still decides nothing here.
 */
export async function stampBillMailRun(admin: SupabaseClient, orgId: string, id: string, runId: string): Promise<void> {
  const { error } = await admin
    .from("repair_bill_mails").update({ run_id: runId })
    .eq("org_id", orgId).eq("id", id).in("state", [...OPEN_BILL_MAIL_STATES]);
  if (error) throw new Error(`repair_bill_mails run: ${error.message}`);
}

/**
 * A bill whose runs are used up without an outcome (lane B audit B#6): the row says so — `failed`, why, and how many
 * runs it took — instead of sitting `received` with no trace. Only from `received` (a `failed` row already says it);
 * `failed` stays an open state (0743), so a later fix that starts runs again still finds it.
 */
export async function markBillMailFailed(admin: SupabaseClient, orgId: string, id: string, why: string, runs: number, now: Date): Promise<void> {
  const { error } = await admin
    .from("repair_bill_mails").update({ state: "failed", error: why.slice(0, 2000), attempts: runs, last_tried_at: now.toISOString() })
    .eq("org_id", orgId).eq("id", id).eq("state", "received");
  if (error) throw new Error(`repair_bill_mails failed: ${error.message}`);
}
