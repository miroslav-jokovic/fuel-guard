import { describe, expect, it, vi } from "vitest";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery } from "../../../testing/supabaseRecorder.js";

/**
 * Unit papers to check (UNIT-RECORDS-PLAN UR1/UR2): papers on file handed to the reader, a finished read
 * turned into a proposal once, the groups the page draws, and what accepting writes — on the recorder, so
 * every query is also checked for its org filter.
 */
const ORG = "org-1";
const TRUCK = "3f2b9c1e-8d4a-4b6f-9e21-5c7a0d1e2f34";
const SOLD = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const ROW_NEW = "11111111-2222-4333-8444-555555555555";
const ROW_OLD = "22222222-2222-4333-8444-555555555555";
const ROW_READING = "33333333-2222-4333-8444-555555555555";

const reads = new Map<string, { status: string; failureCode: string | null; result: unknown }>();
vi.mock("../../document-reading/index.js", () => ({
  readsOfSources: async () => reads,
}));
vi.mock("../../roster/index.js", () => ({
  listUnitFileFacts: async (_a: unknown, _o: unknown, kind: string) =>
    kind === "tractor"
      ? [
          { id: TRUCK, unitNumber: "512", status: "active", ownership: "owned", registrationExpiresAt: "2027-01-31", annualInspectionExpiresAt: "2026-10-01" },
          { id: SOLD, unitNumber: "401", status: "sold", ownership: "owned", registrationExpiresAt: null, annualInspectionExpiresAt: null },
        ]
      : [],
}));
const { acceptUnitPapers, discardUnitPaper, listUnitPaperReview } = await import("./unitPaperReview.js");
const { proposeOnFilePapers } = await import("./unitPaperQueue.js");

const selected = (q: RecordedQuery) => String(q.ops.find((o) => o.method === "select")?.args[0] ?? "");

const reviewRow = (id: string, source: string, over: Record<string, unknown> = {}) => ({
  id, source_id: source, status: "pending", scope_subject_type: "tractor", scope_subject_id: TRUCK,
  proposed_kind: "annual_inspection", proposed_issued_on: null, proposed_expires_on: null, read_identifiers: {},
  on_file_document_id: `doc-${id.slice(0, 2)}`, ...over,
});

function recorder(opts: { rows?: unknown[]; docs?: unknown[]; certs?: unknown[]; cited?: unknown[] } = {}) {
  return createSupabaseRecorder({
    tables: {
      file_intake_items: (q) => (selected(q) === "on_file_document_id" ? (opts.rows ?? []).map((r) => ({ on_file_document_id: (r as { on_file_document_id: string }).on_file_document_id })) : (opts.rows ?? [])),
      documents: opts.docs ?? [],
      certifications: (q) => (selected(q) === "document_id" ? (opts.cited ?? []) : (opts.certs ?? [])),
    },
    rpc: { insert_certification: (_fn: string, args: { p_id: string }) => [{ id: args.p_id, superseded_id: null }] },
  });
}
const writes = (rec: ReturnType<typeof recorder>, method: string) =>
  rec.forTable("file_intake_items").filter((q) => q.write?.method === method).map((q) => q.write!.payload as Record<string, unknown>);

describe("proposeOnFilePapers (UR1)", () => {
  it("hands each owed paper of an in-service unit to the reader, then opens its row; a sold unit's and a cited paper are skipped", async () => {
    const rec = recorder({
      docs: [
        { id: "doc-a", subject_type: "tractor", subject_id: TRUCK, kind: "annual_inspection", created_at: "2026-10-20" },
        { id: "doc-cited", subject_type: "tractor", subject_id: TRUCK, kind: "registration", created_at: "2026-10-20" },
        { id: "doc-sold", subject_type: "tractor", subject_id: SOLD, kind: "irp", created_at: "2026-10-20" },
      ],
      cited: [{ document_id: "doc-cited" }],
    });
    const handed: string[] = [];
    const tally = await proposeOnFilePapers(rec.client, ORG, Number.MAX_SAFE_INTEGER, {
      download: async (_a, _o, id) => ({ ok: true, bytes: Buffer.from(id), sha256: "x" }),
      queueRead: async (bytes) => { handed.push(bytes.toString()); return { ok: true, sourceId: `src-${bytes}` }; },
    });
    expect(handed).toEqual(["doc-a"]);
    expect(tally).toMatchObject({ queued: 1, remaining: 0 });
    expect(writes(rec, "insert")).toEqual([expect.objectContaining({
      source_id: "src-doc-a", scope_subject_type: "tractor", scope_subject_id: TRUCK, proposed_kind: "annual_inspection", match_basis: "scope", on_file_document_id: "doc-a",
    })]);
    expectOrgScoped(rec, ORG);
  });

  it("a paper whose file never arrived is counted and left owed; the row is written only after the reader has the bytes", async () => {
    const rec = recorder({ docs: [{ id: "doc-a", subject_type: "tractor", subject_id: TRUCK, kind: "irp", created_at: "2026-10-20" }] });
    const tally = await proposeOnFilePapers(rec.client, ORG, Number.MAX_SAFE_INTEGER, {
      download: async () => ({ ok: false, code: "not_uploaded", error: "x" }),
      queueRead: async () => { throw new Error("must not be called"); },
    });
    expect(tally).toEqual({ queued: 0, remaining: 1, skipped: { not_uploaded: 1 } });
    expect(writes(rec, "insert")).toEqual([]);
  });

  it("stops at the deadline", async () => {
    const rec = recorder({ docs: [{ id: "doc-a", subject_type: "tractor", subject_id: TRUCK, kind: "irp", created_at: "2026-10-20" }] });
    const tally = await proposeOnFilePapers(rec.client, ORG, 0, { queueRead: async () => ({ ok: true, sourceId: "s" }), now: () => 1 });
    expect(tally).toMatchObject({ queued: 0, remaining: 1 });
  });
});

describe("listUnitPaperReview (UR2)", () => {
  it("writes a finished read's proposal once, and groups: newest agreeing with McLeod, older as history, unfinished as reading", async () => {
    reads.clear();
    reads.set("src-new", { status: "done", failureCode: null, result: { papers: [{ kind: "annual_inspection", issuedOn: "10/01/2025" }] } });
    reads.set("src-old", { status: "done", failureCode: null, result: { papers: [{ kind: "annual_inspection", issuedOn: "09/15/2024" }] } });
    const rows = [reviewRow(ROW_NEW, "src-new"), reviewRow(ROW_OLD, "src-old"), reviewRow(ROW_READING, "src-reading")];
    const rec = recorder({ rows });
    const out = await listUnitPaperReview(rec.client, ORG);

    const updates = writes(rec, "update");
    expect(updates).toHaveLength(2);
    expect(updates[0]).toMatchObject({ proposed_kind: "annual_inspection", proposed_issued_on: "2025-10-01", proposed_expires_on: "2026-10-01", read_identifiers: { read: "done" } });
    const group = Object.fromEntries(out.rows.map((r) => [r.id, r.group]));
    expect(group).toEqual({ [ROW_NEW]: "agree", [ROW_OLD]: "history", [ROW_READING]: "reading" });
    expect(out.counts).toMatchObject({ agree: 1, history: 1, reading: 1, disagree: 0, unread: 0 });
    expect(out.rows.find((r) => r.id === ROW_NEW)).toMatchObject({ unitNumber: "512", mcleodExpiresOn: "2026-10-01", expiresOn: "2026-10-01" });
    expectOrgScoped(rec, ORG);
  });

  it("a failed read becomes an undated row for a person", async () => {
    reads.clear();
    reads.set("src-new", { status: "failed", failureCode: "unreadable", result: null });
    const rec = recorder({ rows: [reviewRow(ROW_NEW, "src-new")] });
    const out = await listUnitPaperReview(rec.client, ORG);
    expect(writes(rec, "update")[0]).toMatchObject({ proposed_issued_on: null, read_identifiers: { read: "failed" } });
    expect(out.rows[0]!.group).toBe("unread");
  });
});

describe("acceptUnitPapers (UR2)", () => {
  const dated = (id: string, issued: string, expires: string) =>
    reviewRow(id, `src-${id}`, { proposed_issued_on: issued, proposed_expires_on: expires, read_identifiers: { read: "done" } });

  it("files the certification citing the paper on file, dated by the person, then the row", async () => {
    const rec = recorder({ rows: [dated(ROW_NEW, "2025-10-01", "2026-10-01")] });
    const out = await acceptUnitPapers(rec.client, ORG, "u-1", { items: [{ id: ROW_NEW, kind: "annual_inspection", issuedOn: "2025-10-02", expiresOn: "2026-10-02" }], bulk: false }, () => new Date("2026-12-01T12:00:00Z"));
    expect(out).toEqual({ accepted: [ROW_NEW], refused: [] });
    expect(rec.rpcs()).toEqual([{ fn: "insert_certification", args: expect.objectContaining({
      p_id: ROW_NEW, p_org_id: ORG, p_subject_type: "tractor", p_subject_id: TRUCK, p_kind: "annual_inspection",
      p_issued_at: "2025-10-02", p_effective_from: "2025-10-02", p_expires_at: "2026-10-02", p_document_id: `doc-${ROW_NEW.slice(0, 2)}`, p_created_by: "u-1",
    }) }]);
    expect(writes(rec, "update").at(-1)).toEqual({
      status: "filed", decided_by: "u-1", decided_at: "2026-12-01T12:00:00.000Z", changed: true,
      filed_document_id: `doc-${ROW_NEW.slice(0, 2)}`, filed_certification_ids: [ROW_NEW],
    });
    expectOrgScoped(rec, ORG);
  });

  it("bulk accepts only what agrees, as proposed — an older paper and an edited date are refused", async () => {
    const rec = recorder({ rows: [dated(ROW_NEW, "2025-10-01", "2026-10-01"), dated(ROW_OLD, "2024-09-15", "2025-09-15")] });
    const out = await acceptUnitPapers(rec.client, ORG, "u-1", {
      bulk: true,
      items: [
        { id: ROW_NEW, kind: "annual_inspection", issuedOn: "2025-10-01", expiresOn: "2026-10-01" },
        { id: ROW_OLD, kind: "annual_inspection", issuedOn: "2024-09-15", expiresOn: "2025-09-15" },
      ],
    });
    expect(out.accepted).toEqual([ROW_NEW]);
    expect(out.refused.map((r) => r.id)).toEqual([ROW_OLD]);

    const rec2 = recorder({ rows: [dated(ROW_NEW, "2025-10-01", "2026-10-01")] });
    const edited = await acceptUnitPapers(rec2.client, ORG, "u-1", { bulk: true, items: [{ id: ROW_NEW, kind: "annual_inspection", issuedOn: "2025-10-01", expiresOn: "2026-11-01" }] });
    expect(edited.accepted).toEqual([]);
    expect(rec2.rpcs()).toEqual([]);
  });

  it("refuses moving a paper to another item, and a row that is not waiting", async () => {
    const rec = recorder({ rows: [dated(ROW_NEW, "2025-10-01", "2026-10-01")] });
    const out = await acceptUnitPapers(rec.client, ORG, "u-1", {
      bulk: false,
      items: [
        { id: ROW_NEW, kind: "registration", issuedOn: "2025-10-01", expiresOn: "2026-10-01" },
        { id: ROW_OLD, kind: "irp", issuedOn: "2025-10-01", expiresOn: "2026-10-01" },
      ],
    });
    expect(out.accepted).toEqual([]);
    expect(out.refused.map((r) => r.id)).toEqual([ROW_NEW, ROW_OLD]);
    expect(rec.rpcs()).toEqual([]);
  });
});

describe("discardUnitPaper", () => {
  it("sets the row aside, scoped to a pending paper on file", async () => {
    const rec = createSupabaseRecorder({ tables: { file_intake_items: [{ id: ROW_NEW }] } });
    expect(await discardUnitPaper(rec.client, ORG, "u-1", ROW_NEW, () => new Date("2026-12-01T12:00:00Z"))).toEqual({ ok: true });
    expect(rec.forTable("file_intake_items")[0]!.write!.payload).toEqual({ status: "discarded", decided_by: "u-1", decided_at: "2026-12-01T12:00:00.000Z", changed: false });
    expect(rec.forTable("file_intake_items")[0]!.filters()).toEqual(expect.arrayContaining([{ col: "status", val: "pending" }, { col: "id", val: ROW_NEW }]));
    expectOrgScoped(rec, ORG);
  });
});
