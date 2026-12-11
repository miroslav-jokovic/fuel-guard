import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { followUpCaseBillSchema } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { readCaseBillFile, readCaseBills } from "./caseBills.js";

// Lane B audit B#3 (MAIN 2026-12-10 Q1, migration 0770): the bills on one Follow-ups case, for its drawer.
const ORG = "org-1";
const CASE = "case-1";
const PDF = Buffer.from("%PDF-1.7 a shop's bill");
const PDF_SHA = createHash("sha256").update(PDF).digest("hex");

const READ = {
  invoiceNumber: "A-100", total: "1,234.50", vendor: { name: "Example Truck Repair" },
};
const rows = [
  { id: "bm-1", file_name: "inv-a100.pdf", mailbox: "bills@example.test", received_at: "2026-12-10T14:00:00Z",
    hand_off_reason: "nothing_open", file_sha256: PDF_SHA, document_source_id: "src-1" },
  { id: "bm-2", file_name: "logo.png", mailbox: "bills@example.test", received_at: "2026-12-10T15:00:00Z",
    hand_off_reason: "intake_refused", file_sha256: "b".repeat(64), document_source_id: null },
];

function recorder(opts: { bills?: unknown[]; read?: unknown } = {}) {
  return createSupabaseRecorder({
    tables: {
      repair_bill_mails: opts.bills ?? rows,
      document_sources: [{ id: "src-1", storage_path: "org-1/src-1/source-x", sha256: PDF_SHA, mime: "application/pdf" }],
      document_reads: [{ id: "read-1", status: "done", failure_code: null, result: opts.read ?? READ, evidence: null }],
    },
    storage: { download: async () => ({ data: new Blob([PDF]), error: null }) },
  });
}

describe("the bills on one Follow-ups case (0770, B#3)", () => {
  it("lists every bill named to the case, one line each, with why in words and the read's invoice, total and shop", async () => {
    const rec = recorder();
    const bills = await readCaseBills(rec.client, ORG, CASE);
    for (const b of bills) expect(followUpCaseBillSchema.safeParse(b).success).toBe(true);
    expect(bills).toEqual([
      { id: "bm-1", fileName: "inv-a100.pdf", mailbox: "bills@example.test", receivedAt: "2026-12-10T14:00:00Z",
        reason: "No open work order for this truck at this shop", invoiceNumber: "A-100", total: "1,234.50", vendorName: "Example Truck Repair", hasFile: true },
      { id: "bm-2", fileName: "logo.png", mailbox: "bills@example.test", receivedAt: "2026-12-10T15:00:00Z",
        reason: "The file could not be opened as a bill (too small, too many pages, locked, or not a PDF or photo)",
        invoiceNumber: null, total: null, vendorName: null, hasFile: false },
    ]);
    expect(rec.forTable("repair_bill_mails")[0]!.filters()).toEqual(expect.arrayContaining([{ col: "follow_up_id", val: CASE }]));
    expectOrgScoped(rec, ORG);
  });

  it("a read that is not a bill, or a reason this build does not know, shows what is known and never hides the line", async () => {
    const rec = recorder({ bills: [{ ...rows[0], hand_off_reason: "a_new_reason" }], read: { nonsense: true } });
    const [b] = await readCaseBills(rec.client, ORG, CASE);
    expect(b).toMatchObject({ reason: "a_new_reason", invoiceNumber: null, total: null, hasFile: true });
  });

  it("opens a bill's file only when the bill is on this case of this org, checked against its SHA-256", async () => {
    const rec = recorder({ bills: [{ document_source_id: "src-1", file_name: "inv-a100.pdf" }] });
    const file = await readCaseBillFile(rec.client, ORG, CASE, "bm-1");
    expect(file).toMatchObject({ ok: true, mime: "application/pdf", fileName: "inv-a100.pdf" });
    expect(rec.forTable("repair_bill_mails")[0]!.filters()).toEqual(expect.arrayContaining([
      { col: "follow_up_id", val: CASE }, { col: "id", val: "bm-1" },
    ]));
    expectOrgScoped(rec, ORG);
  });

  it("a bill not on the case, or one intake refused (no stored file), opens nothing", async () => {
    expect(await readCaseBillFile(recorder({ bills: [] }).client, ORG, CASE, "bm-9")).toMatchObject({ ok: false, code: "not_found" });
    expect(await readCaseBillFile(recorder({ bills: [{ document_source_id: null, file_name: "logo.png" }] }).client, ORG, CASE, "bm-2"))
      .toMatchObject({ ok: false, code: "not_found" });
  });
});
