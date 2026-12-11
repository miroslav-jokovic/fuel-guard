import { describe, expect, it } from "vitest";
import { BILL_NOT_READ_LABELS, mailReadingBillsSchema } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { readBillInboxStatus, reasonOfFailure } from "./billInboxStatus.js";

/**
 * Mail reading's repair-bill lines (lane M step (4)). What it can get wrong: count a given-up bill as waiting, miss a
 * bill nobody will read (a given-up row, a skipped file), name a reason in the wrong words, or read another org's
 * rows. Fixtures are invented — no real mailbox or file.
 */
const ORG = "00000000-0000-0000-0000-0000000000aa";

describe("reasonOfFailure — the mover's failure text in the page's words", () => {
  it("maps each of the mover's prefixes, and an unknown text to 'other'", () => {
    expect(reasonOfFailure("read: the stored bytes do not match their size")).toBe("damaged");
    expect(reasonOfFailure("intake: the SHA-256 differs from the one recorded on the way in")).toBe("damaged");
    expect(reasonOfFailure("intake: too_large")).toBe("too_large");
    expect(reasonOfFailure("intake: upload_failed")).toBe("reader_refused");
    expect(reasonOfFailure("open: ledger busy")).toBe("worker_refused");
    expect(reasonOfFailure("boom")).toBe("other");
    expect(reasonOfFailure(null)).toBe("other");
    for (const r of ["damaged", "too_large", "reader_refused", "worker_refused", "store_timed_out", "other"] as const) expect(BILL_NOT_READ_LABELS[r]).toBeTruthy();
  });
});

describe("readBillInboxStatus", () => {
  it("counts waiting bills apart from given-up ones, and lists given-up and skipped bills newest first, on the org", async () => {
    const rec = createSupabaseRecorder({ tables: {
      mail_attachment_inbox: (q) => {
        if (q.ops.some((o) => o.method === "is")) return { data: [], count: 3 };
        return [{ mailbox: "bills@carrier.test", received_at: "2026-12-08T15:00:00Z", file_name: "inv-1.pdf", last_error: "intake: too_large" }];
      },
      mail_attachment_timeouts: [{ mailbox: "bills@carrier.test", received_at: "2026-12-09T15:00:00Z", file_name: "big.pdf" }],
    } });
    const out = await readBillInboxStatus(rec.client, ORG);
    expect(mailReadingBillsSchema.parse(out)).toEqual({
      waiting: 3,
      notRead: [
        { mailbox: "bills@carrier.test", receivedAt: "2026-12-09T15:00:00Z", fileName: "big.pdf", reason: "store_timed_out" },
        { mailbox: "bills@carrier.test", receivedAt: "2026-12-08T15:00:00Z", fileName: "inv-1.pdf", reason: "too_large" },
      ],
    });
    const inbox = rec.forTable("mail_attachment_inbox");
    expect(inbox.find((q) => q.ops.some((o) => o.method === "is"))!.ops).toContainEqual({ method: "is", args: ["given_up_at", null] });
    expect(inbox.find((q) => q.ops.some((o) => o.method === "not"))!.ops).toContainEqual({ method: "not", args: ["given_up_at", "is", null] });
    expect(rec.forTable("mail_attachment_timeouts")[0]!.ops).toContainEqual({ method: "not", args: ["skipped_at", "is", null] });
    expectOrgScoped(rec, ORG);
  });

  it("a failed read throws instead of showing 'nothing waiting'", async () => {
    const rec = createSupabaseRecorder({ tables: { mail_attachment_inbox: [], mail_attachment_timeouts: { data: null, error: { message: "boom" } } } });
    await expect(readBillInboxStatus(rec.client, ORG)).rejects.toThrow("boom");
  });
});
