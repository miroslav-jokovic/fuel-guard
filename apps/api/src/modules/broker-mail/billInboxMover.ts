import type { SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "../../env.js";
import { intakeStoredBytes, type StoredBytesOutcome } from "../document-reading/index.js";

/**
 * The bill inbox's mover (REPAIR-WORKER-PLAN RW-M2, Q-RW14 (a)): each repair bill the mail gateway stored in
 * `mail_attachment_inbox` (0738) becomes a document-reading source under the `repair_bill` profile, the bills
 * worker is told it arrived, and only then is the row deleted.
 *
 * Order, per row: intake → open the bill run → purge. Every failure leaves the row where it is, so the next run
 * takes it again — and every step is safe to repeat: intake finds the same bytes by their SHA-256 (D-DR12) and only
 * re-requests the read, and the opener must be idempotent on (org, internet message id, SHA-256), the bills
 * ledger's key (RW-B3). The SHA-256 intake computes must equal the one the database computed on the way in: a
 * mismatch is a damaged row, kept and counted, never read.
 *
 * Rows are listed WITHOUT their bytes (a 25 MB file is ~50 MB of hex through PostgREST) and each file is fetched on
 * its own, so one run holds one file at a time. Every query names the org (the service role bypasses RLS).
 *
 * Not scheduled here: the opener is lane B's (RW-B3), and a mover without it would purge bills nobody opened. Lane
 * B's `startBillIntakeScheduler` runs it with that opener every two minutes (RW-B4w, schedulers.ts), per org in
 * `repairBillOrgsOn` — the orgs with a bills mailbox or bills still waiting here, whose worker is not off (D-RW18).
 */

/** One bill on its way to the bills worker — the contract lane B's opener takes (orchestrator-log RW-M2 §opener). */
export interface BillArrival {
  orgId: string;
  mailbox: string;
  internetMessageId: string;
  receivedAt: string;
  fileName: string | null;
  contentType: string;
  sizeBytes: number;
  /** The file's SHA-256, hex — the database's on the way in, confirmed by intake's. */
  sha256: string;
  // No source id (audit M#9, 2026-12-09): for new bytes intake's id is a fresh UUID its job may fold into another
  // source, so the opener finds the source by `sha256` (`sourceIdOfBytes`, D-DR12) and an id here would be a lie.
}

export type OpenRepairBillRun = (admin: SupabaseClient, env: Env, arrival: BillArrival) => Promise<{ ok: true } | { ok: false; error: string }>;

export interface MoveCounts { moved: number; kept: number; errors: string[]; givenUp?: number }

export interface MoverDeps {
  open: OpenRepairBillRun;
  /** Injected for tests; the real one is document reading's. */
  intake?: typeof intakeStoredBytes;
  /** Rows per run. */
  limit?: number;
}

type InboxRow = {
  id: string; mailbox: string; internet_message_id: string; received_at: string;
  file_name: string | null; content_type: string; size_bytes: number; sha256: string;
};

const LIST_COLUMNS = "id, mailbox, internet_message_id, received_at, file_name, content_type, size_bytes, sha256";
const DEFAULT_LIMIT = 20;

/** PostgREST hands bytea out as "\x…" hex (the printing station's precedent, maintenance/printing/jobs.ts). */
export function bytesOfHex(value: unknown): Buffer | null {
  if (typeof value !== "string") return null;
  const hex = value.startsWith("\\x") ? value.slice(2) : value;
  return /^(?:[0-9a-f]{2})*$/i.test(hex) ? Buffer.from(hex, "hex") : null;
}

async function moveOne(admin: SupabaseClient, env: Env, orgId: string, row: InboxRow, deps: MoverDeps): Promise<string | null> {
  const { data, error } = await admin.from("mail_attachment_inbox").select("bytes").eq("org_id", orgId).eq("id", row.id).maybeSingle();
  if (error) return `read: ${error.message}`;
  if (!data) return null; // another run moved it first
  const bytes = bytesOfHex((data as { bytes: unknown }).bytes);
  if (!bytes || bytes.length !== row.size_bytes) return "read: the stored bytes do not match their size";

  const out: StoredBytesOutcome = await (deps.intake ?? intakeStoredBytes)(admin, env, orgId, { bytes, profile: "repair_bill", requestedBy: null });
  if (!out.ok) return `intake: ${out.code}`;
  if (out.sha256 !== row.sha256) return "intake: the SHA-256 differs from the one recorded on the way in";

  const opened = await deps.open(admin, env, {
    orgId, mailbox: row.mailbox, internetMessageId: row.internet_message_id, receivedAt: row.received_at,
    fileName: row.file_name, contentType: row.content_type, sizeBytes: row.size_bytes, sha256: out.sha256,
  });
  if (!opened.ok) return `open: ${opened.error}`;

  const del = await admin.from("mail_attachment_inbox").delete().eq("org_id", orgId).eq("id", row.id);
  return del.error ? `purge: ${del.error.message}` : null;
}

/**
 * A wait, not a failure: the opener answers `intake_pending` until document intake has written the source for these
 * bytes (billMails.ts). Counting it would give a bill up after twenty minutes of a slow intake queue, which is
 * exactly the bill that WILL be read (lane M's Q1 recommendation, ruled 2026-12-09).
 */
const isWait = (failure: string) => failure.startsWith("open: intake_pending");

/**
 * 0771 (lane M audit #2, MAIN's Q1): rows not given up, the fewest failures first and then the oldest, so a row that
 * fails every time sinks behind new bills instead of blocking them. Each real failure is counted through the
 * database's own door (`mail_attachment_inbox_note_failure`, where N = 10 is stated once); the tenth sets
 * `given_up_at`, the mover stops taking the row, and Mail reading lists it for a person. The row is kept.
 */
export async function moveBillInbox(admin: SupabaseClient, env: Env, orgId: string, deps: MoverDeps): Promise<MoveCounts> {
  const counts: MoveCounts = { moved: 0, kept: 0, errors: [], givenUp: 0 };
  const { data, error } = await admin
    .from("mail_attachment_inbox")
    .select(LIST_COLUMNS)
    .eq("org_id", orgId)
    .is("given_up_at", null)
    .order("attempts", { ascending: true })
    .order("recorded_at", { ascending: true })
    .limit(deps.limit ?? DEFAULT_LIMIT);
  if (error) { counts.errors.push(`list: ${error.message}`); return counts; }
  for (const row of (data ?? []) as InboxRow[]) {
    let failed: string | null;
    try { failed = await moveOne(admin, env, orgId, row, deps); } catch (e) { failed = e instanceof Error ? e.message : String(e); }
    if (!failed) { counts.moved++; continue; }
    counts.kept++;
    counts.errors.push(failed);
    if (isWait(failed)) continue;
    const noted = await admin.rpc("mail_attachment_inbox_note_failure", { p_org: orgId, p_id: row.id, p_error: failed });
    if (noted.error) counts.errors.push(`note: ${noted.error.message}`);
    else if ((noted.data as { given_up?: boolean } | null)?.given_up) counts.givenUp = (counts.givenUp ?? 0) + 1;
  }
  return counts;
}
