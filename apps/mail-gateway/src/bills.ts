import { FORMAT_MIMES, INTAKE_LIMITS, SNIFF_BYTES, sniffFormat } from "@silvicom/shared";
import { AttachmentRefused, AttachmentTimedOut, type Door } from "./door.js";
import { graphUrl } from "./graphCalls.js";
import type { GraphGet } from "./graphClient.js";

/**
 * One Inbox message of a `repair_bills` mailbox (RW-M2, REPAIR-WORKER-PLAN Q-RW14 (a), D-RW23): its PDF and
 * image attachments go to `mail_attachment_inbox`, and the API's mover hands each to document intake.
 *
 * Shape 9 twice: the attachment list, metadata only, then each kept file's raw bytes ONE AT A TIME — so the
 * 512 MB Lambda (infra/mail-gateway/setup.sh `--memory-size 512`) holds at most one 25 MB file, never a
 * message's every attachment base64-encoded in one JSON answer.
 *
 * A file is kept when Graph calls it a `fileAttachment` (an attached email or a OneDrive link is not a file),
 * it is not inline (a signature logo), Graph's `size` — "the size in bytes of the attachment" (fileAttachment
 * resource, Graph v1.0) — is within intake's 25 MB (`INTAKE_LIMITS.maxBytes`), and its BYTES are a PDF or an
 * image intake reads (`sniffFormat`, the same sniff intake runs). The type stored is the sniffed format's
 * canonical mime, never the sender's declaration: mail clients send PDFs as `application/octet-stream`.
 *
 * Every refusal is counted, never logged with a name: the log carries counts only (§6 Logs).
 */

export interface BillCounts { bill_messages_read: number; bill_files_stored: number; bill_files_skipped: number; bill_files_timed_out: number }

export interface BillDeps {
  door: Door;
  graph: GraphGet;
  cycle: string;
  allowed: ReadonlySet<string>;
  billMailboxes: ReadonlySet<string>;
}

// Graph's docs show both spellings: "microsoft.graph.fileAttachment" in the list example (message-list-attachments)
// and "#microsoft.graph.fileAttachment" in the get example (attachment-get).
const FILE_ATTACHMENT = /^#?microsoft\.graph\.fileAttachment$/;
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

export async function readBillMessage(mailbox: string, msg: Record<string, unknown>, d: BillDeps, counts: BillCounts): Promise<void> {
  const messageId = str(msg.id);
  const internetMessageId = str(msg.internetMessageId);
  const receivedAt = str(msg.receivedDateTime);
  if (!messageId || !internetMessageId || !receivedAt) return;
  counts.bill_messages_read++;
  const opts = { billMailboxes: d.billMailboxes };
  const list = await d.graph.page(graphUrl({ shape: "bill_attachments", mailbox, messageId }, d.allowed, opts));
  for (const a of list.value) {
    const attachmentId = str(a.id);
    const size = typeof a.size === "number" ? a.size : Number.POSITIVE_INFINITY;
    if (!FILE_ATTACHMENT.test(String(a["@odata.type"] ?? "")) || a.isInline === true || !attachmentId || size > INTAKE_LIMITS.maxBytes) {
      counts.bill_files_skipped++;
      continue;
    }
    const bytes = await d.graph.bytes(graphUrl({ shape: "bill_attachments", mailbox, messageId, attachmentId }, d.allowed, opts), INTAKE_LIMITS.maxBytes);
    const format = bytes === "too_large" || bytes.byteLength === 0 ? null : sniffFormat(bytes.subarray(0, SNIFF_BYTES));
    if (bytes === "too_large" || !format) { counts.bill_files_skipped++; continue; }
    try {
      const r = await d.door.recordAttachment(d.cycle, {
        mailbox, internetMessageId, receivedAt, fileName: str(a.name), contentType: FORMAT_MIMES[format][0], bytes,
      });
      if (r.stored) counts.bill_files_stored++;
    } catch (e) {
      if (e instanceof AttachmentTimedOut) { counts.bill_files_timed_out++; continue; }
      if (!(e instanceof AttachmentRefused)) throw e;
      counts.bill_files_skipped++;
    }
  }
}
