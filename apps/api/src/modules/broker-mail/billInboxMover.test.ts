import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { bytesOfHex, moveBillInbox, type OpenRepairBillRun } from "./billInboxMover.js";

/**
 * The bill inbox's mover (RW-M2). What it can get wrong: purge a bill before intake or the opener succeeded (the
 * bill is lost), read or delete another org's row, hand intake damaged bytes, or stop the run on one bad row.
 * Fixtures are invented — no real mailbox, file or id.
 */

const ORG = "00000000-0000-0000-0000-0000000000aa";
const ENV = {} as never;
const PDF = Buffer.from("%PDF-1.7\n%%EOF\n");
const SHA = createHash("sha256").update(PDF).digest("hex");
const row = (id: string, o: Record<string, unknown> = {}) => ({
  id, mailbox: "bills@carrier.com", internet_message_id: `<${id}@shop.com>`, received_at: "2026-12-07T15:00:00Z",
  file_name: "invoice.pdf", content_type: "application/pdf", size_bytes: PDF.length, sha256: SHA, ...o,
});
const hex = (b: Buffer) => `\\x${b.toString("hex")}`;

function recorder(rows: Record<string, unknown>[], bytes: Record<string, string> = {}, givenUpOn: string[] = []) {
  return createSupabaseRecorder({ rpc: (_fn, args) => ({ attempts: 1, given_up: givenUpOn.includes((args as { p_id: string }).p_id) }), tables: {
    mail_attachment_inbox: (q) => {
      const id = q.filters().find((f) => f.col === "id")?.val as string | undefined;
      if (q.write) return [];
      return id ? [{ bytes: bytes[id] ?? hex(PDF) }] : rows;
    },
  } });
}
const intakeOk = vi.fn(async (_a: unknown, _e: unknown, _o: string, input: { bytes: Buffer }) =>
  ({ ok: true as const, sourceId: "src-1", sha256: createHash("sha256").update(input.bytes).digest("hex") }));
const openOk: OpenRepairBillRun = vi.fn(async () => ({ ok: true as const }));

describe("moveBillInbox", () => {
  it("intake → opener → purge, per row, every query on the one org", async () => {
    const rec = recorder([row("r1")]);
    const open = vi.fn(openOk);
    const out = await moveBillInbox(rec.client, ENV, ORG, { open, intake: intakeOk });
    expect(out).toEqual({ moved: 1, kept: 0, givenUp: 0, errors: [] });
    expect(intakeOk).toHaveBeenCalledWith(rec.client, ENV, ORG, expect.objectContaining({ profile: "repair_bill", requestedBy: null }));
    expect(open).toHaveBeenCalledWith(rec.client, ENV, {
      orgId: ORG, mailbox: "bills@carrier.com", internetMessageId: "<r1@shop.com>", receivedAt: "2026-12-07T15:00:00Z",
      fileName: "invoice.pdf", contentType: "application/pdf", sizeBytes: PDF.length, sha256: SHA,
    });
    const deletes = rec.writes().filter((q) => q.write?.method === "delete");
    expect(deletes).toHaveLength(1);
    expect(deletes[0]!.filters()).toEqual(expect.arrayContaining([{ col: "org_id", val: ORG }, { col: "id", val: "r1" }]));
    expectOrgScoped(rec, ORG);
  });

  it("lists rows without their bytes, and fetches each file on its own", async () => {
    const rec = recorder([row("r1"), row("r2")]);
    await moveBillInbox(rec.client, ENV, ORG, { open: openOk, intake: intakeOk });
    const selects = rec.forTable("mail_attachment_inbox").filter((q) => !q.write).map((q) => q.ops.find((o) => o.method === "select")?.args[0]);
    expect(String(selects[0]).split(", ")).not.toContain("bytes");
    expect(selects.slice(1)).toEqual(["bytes", "bytes"]);
  });

  it("keeps the row when intake fails, when the opener fails, and when the bytes are damaged — and goes on to the next", async () => {
    const failIntake = vi.fn(async () => ({ ok: false as const, code: "upload_failed" as const, error: "storage down" }));
    let rec = recorder([row("r1"), row("r2")]);
    expect(await moveBillInbox(rec.client, ENV, ORG, { open: openOk, intake: failIntake })).toEqual({ moved: 0, kept: 2, givenUp: 0, errors: ["intake: upload_failed", "intake: upload_failed"] });
    expect(rec.writes()).toEqual([]);

    rec = recorder([row("r1"), row("r2")]);
    const open = vi.fn<OpenRepairBillRun>().mockResolvedValueOnce({ ok: false, error: "ledger busy" }).mockResolvedValueOnce({ ok: true });
    expect(await moveBillInbox(rec.client, ENV, ORG, { open, intake: intakeOk })).toEqual({ moved: 1, kept: 1, givenUp: 0, errors: ["open: ledger busy"] });
    expect(rec.writes().map((q) => q.filters().find((f) => f.col === "id")?.val)).toEqual(["r2"]);

    rec = recorder([row("r1", { size_bytes: PDF.length + 1 }), row("r2", { sha256: "0".repeat(64) })]);
    const out = await moveBillInbox(rec.client, ENV, ORG, { open: openOk, intake: intakeOk });
    expect(out.kept).toBe(2);
    expect(out.errors).toEqual(["read: the stored bytes do not match their size", "intake: the SHA-256 differs from the one recorded on the way in"]);
    expect(rec.writes()).toEqual([]);
  });

  it("an opener that throws keeps the row too", async () => {
    const rec = recorder([row("r1")]);
    const out = await moveBillInbox(rec.client, ENV, ORG, { open: async () => { throw new Error("boom"); }, intake: intakeOk });
    expect(out).toEqual({ moved: 0, kept: 1, givenUp: 0, errors: ["boom"] });
    expect(rec.writes()).toEqual([]);
  });

  // 0771 (lane M audit #2, MAIN Q1): a row that fails every time must not stand in front of new bills, must be
  // counted through the database's door (N = 10 lives there), and is never deleted for failing.
  it("takes rows not given up, fewest failures first, then oldest", async () => {
    const rec = recorder([]);
    await moveBillInbox(rec.client, ENV, ORG, { open: openOk, intake: intakeOk });
    const list = rec.forTable("mail_attachment_inbox")[0]!;
    expect(list.ops).toContainEqual({ method: "is", args: ["given_up_at", null] });
    expect(list.ops.filter((o) => o.method === "order").map((o) => o.args[0])).toEqual(["attempts", "recorded_at"]);
    expect(list.filters()).toContainEqual({ col: "org_id", val: ORG });
  });

  it("counts each real failure through the door, on this org, with its reason; the tenth is reported given up", async () => {
    const rec = recorder([row("r1"), row("r2")], {}, ["r2"]);
    const failIntake = vi.fn(async () => ({ ok: false as const, code: "upload_failed" as const, error: "storage down" }));
    const out = await moveBillInbox(rec.client, ENV, ORG, { open: openOk, intake: failIntake });
    expect(rec.rpcs()).toEqual([
      { fn: "mail_attachment_inbox_note_failure", args: { p_org: ORG, p_id: "r1", p_error: "intake: upload_failed" } },
      { fn: "mail_attachment_inbox_note_failure", args: { p_org: ORG, p_id: "r2", p_error: "intake: upload_failed" } },
    ]);
    expect(out.givenUp).toBe(1);
    expect(rec.writes()).toEqual([]); // nothing deleted: a bill given up on is kept for a person
  });

  it("does not count intake_pending — a slow intake queue is a wait, not a failure", async () => {
    const rec = recorder([row("r1")]);
    const open = vi.fn<OpenRepairBillRun>().mockResolvedValue({ ok: false, error: "intake_pending: document intake has not written the source yet" });
    const out = await moveBillInbox(rec.client, ENV, ORG, { open, intake: intakeOk });
    expect(out.kept).toBe(1);
    expect(rec.rpcs()).toEqual([]);
  });

  it("a failed count is reported, and the run goes on", async () => {
    const rec = createSupabaseRecorder({ rpc: () => ({ error: { message: "door down" } }), tables: {
      mail_attachment_inbox: (q) => (q.write ? [] : q.filters().some((f) => f.col === "id") ? [{ bytes: hex(PDF) }] : [row("r1"), row("r2")]),
    } });
    const out = await moveBillInbox(rec.client, ENV, ORG, { open: async () => ({ ok: false, error: "ledger busy" }), intake: intakeOk });
    expect(out.errors).toEqual(["open: ledger busy", "note: door down", "open: ledger busy", "note: door down"]);
    expect(out.kept).toBe(2);
  });

  it("reads PostgREST's bytea hex, and refuses what is not hex", () => {
    expect(bytesOfHex(hex(PDF))?.equals(PDF)).toBe(true);
    expect(bytesOfHex("\\xzz")).toBeNull();
    expect(bytesOfHex(null)).toBeNull();
  });
});
