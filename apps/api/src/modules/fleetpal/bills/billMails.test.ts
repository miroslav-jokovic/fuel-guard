import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { testEnv } from "../../../testing/testEnv.js";
import type { BillArrival } from "../../broker-mail/index.js";
import { openRepairBillRun, REFUSED_BILL_MAIL_FN, REPAIR_BILL_MAIL_FN } from "./billMails.js";
import { readBillBytes } from "./billBytes.js";
import { runBillIntake } from "./billIntakeScheduler.js";
import { createHash } from "node:crypto";

// Invented ids, addresses and bytes throughout (the repository is public).
const ORG = "org-1";
const SHA = "a".repeat(64);
const env = testEnv();
const arrival = (over: Partial<BillArrival> = {}): BillArrival => ({
  orgId: ORG, mailbox: "shop@example.test", internetMessageId: "<m1@example.test>", receivedAt: "2026-12-01T15:00:00Z",
  fileName: "bill.pdf", contentType: "application/pdf", sizeBytes: 5, sha256: SHA, sourceId: "src-dispatched", ...over,
});

describe("openRepairBillRun (RW-B3)", () => {
  it("records the bill in the ledger against the source that holds its bytes, every read on the one org", async () => {
    const rec = createSupabaseRecorder({
      tables: { document_sources: [{ id: "src-1", org_id: ORG, sha256: SHA }] },
      rpc: { [REPAIR_BILL_MAIL_FN]: [{ id: "bm-1", state: "received", duplicate_of: null, created: true }] },
    });
    expect(await openRepairBillRun(rec.client, env, arrival())).toEqual({ ok: true });
    expect(rec.rpcs()).toEqual([{
      fn: REPAIR_BILL_MAIL_FN,
      args: {
        p_org: ORG, p_mailbox: "shop@example.test", p_internet_message_id: "<m1@example.test>", p_received_at: "2026-12-01T15:00:00Z",
        p_file_name: "bill.pdf", p_file_sha256: SHA, p_document_source_id: "src-1",
      },
    }]);
    expectOrgScoped(rec, ORG);
  });

  it("the same delivery twice is ok both times — the ledger answers the existing row", async () => {
    const rec = createSupabaseRecorder({
      tables: { document_sources: [{ id: "src-1", org_id: ORG, sha256: SHA }] },
      rpc: { [REPAIR_BILL_MAIL_FN]: [{ id: "bm-1", state: "received", duplicate_of: null, created: false }] },
    });
    expect(await openRepairBillRun(rec.client, env, arrival())).toEqual({ ok: true });
    expect(await openRepairBillRun(rec.client, env, arrival())).toEqual({ ok: true });
  });

  it("answers intake_pending, and writes nothing, until intake has written the document source", async () => {
    const rec = createSupabaseRecorder({ tables: { document_sources: [] } });
    const out = await openRepairBillRun(rec.client, env, arrival());
    expect(out.ok).toBe(false);
    expect(!out.ok && out.error).toMatch(/^intake_pending/);
    expect(rec.rpcs()).toEqual([]);
  });

  it("a file intake refused is recorded with its refusal and no source, so the mover purges it and a person gets it (B#2)", async () => {
    const rec = createSupabaseRecorder({
      tables: { document_sources: [], jobs: [{ stats: { outcome: "refused", refusal: "too_small" } }] },
      rpc: { [REFUSED_BILL_MAIL_FN]: [{ id: "bm-9", state: "received", duplicate_of: null, created: true }] },
    });
    expect(await openRepairBillRun(rec.client, env, arrival({ fileName: "logo.png" }))).toEqual({ ok: true });
    expect(rec.rpcs()).toEqual([{
      fn: REFUSED_BILL_MAIL_FN,
      args: {
        p_org: ORG, p_mailbox: "shop@example.test", p_internet_message_id: "<m1@example.test>", p_received_at: "2026-12-01T15:00:00Z",
        p_file_name: "logo.png", p_file_sha256: SHA, p_intake_refusal: "too_small",
      },
    }]);
    // Intake's jobs are read from when the mail arrived, by these bytes, on this org only.
    expect(rec.forTable("jobs")[0]!.filters()).toEqual(expect.arrayContaining([
      { col: "created_at", val: "2026-12-01T15:00:00Z" }, { col: "payload->>sha256", val: SHA },
    ]));
    expectOrgScoped(rec, ORG);
  });

  it("an intake still running is intake_pending, not a refusal", async () => {
    const rec = createSupabaseRecorder({ tables: { document_sources: [], jobs: [] } });
    const out = await openRepairBillRun(rec.client, env, arrival());
    expect(!out.ok && out.error).toMatch(/^intake_pending/);
    expect(rec.rpcs()).toEqual([]);
  });

  it("a ledger refusal or a malformed hash is { ok: false }, so the mover keeps the inbox row", async () => {
    const rec = createSupabaseRecorder({
      tables: { document_sources: [{ id: "src-1", org_id: ORG, sha256: SHA }] },
      rpc: { [REPAIR_BILL_MAIL_FN]: { error: { message: "not_found: document source" } } },
    });
    const refused = await openRepairBillRun(rec.client, env, arrival());
    expect(refused.ok).toBe(false);
    const bad = await openRepairBillRun(rec.client, env, arrival({ sha256: "XYZ" }));
    expect(bad.ok).toBe(false);
  });
});

describe("readBillBytes (D-RW35)", () => {
  const bytes = Buffer.from("%PDF-invented");
  const sha = createHash("sha256").update(bytes).digest("hex");
  const blob = (b: Buffer) => ({ arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) });

  it("reads the source's own stored file and returns its bytes and SHA-256, the source looked up on the org", async () => {
    const rec = createSupabaseRecorder({
      tables: { document_sources: [{ id: "src-1", org_id: ORG, storage_path: `${ORG}/src-1/source-${sha}`, sha256: sha, mime: "application/pdf" }] },
      storage: { download: async () => ({ data: blob(bytes), error: null }) },
    });
    const out = await readBillBytes(rec.client, ORG, "src-1");
    expect(out).toEqual({ ok: true, bytes, sha256: sha, mime: "application/pdf" });
    expect(rec.storageCalls()).toEqual([{ bucket: "document-intake", fn: "download", args: [`${ORG}/src-1/source-${sha}`] }]);
    expectOrgScoped(rec, ORG);
  });

  it("refuses a source of another org, a missing file, and bytes whose hash differs", async () => {
    const other = createSupabaseRecorder({ tables: { document_sources: [] } });
    expect(await readBillBytes(other.client, ORG, "src-theirs")).toMatchObject({ ok: false, code: "not_found" });

    const gone = createSupabaseRecorder({
      tables: { document_sources: [{ id: "src-1", org_id: ORG, storage_path: "p", sha256: sha, mime: "application/pdf" }] },
      storage: { download: async () => ({ data: null, error: { message: "Object not found" } }) },
    });
    expect(await readBillBytes(gone.client, ORG, "src-1")).toMatchObject({ ok: false, code: "storage_failed" });

    const changed = createSupabaseRecorder({
      tables: { document_sources: [{ id: "src-1", org_id: ORG, storage_path: "p", sha256: "b".repeat(64), mime: "application/pdf" }] },
      storage: { download: async () => ({ data: blob(bytes), error: null }) },
    });
    expect(await readBillBytes(changed.client, ORG, "src-1")).toMatchObject({ ok: false, code: "hash_mismatch" });
  });
});

describe("runBillIntake (D-RW18)", () => {
  it("moves the inbox only for the orgs whose bills worker is on, each with lane B's opener", async () => {
    const calls: Array<{ orgId: string; open: unknown }> = [];
    const rec = createSupabaseRecorder({});
    const out = await runBillIntake(rec.client, env, {
      orgsOn: async () => ["org-on"],
      move: async (_a, _e, orgId, deps) => {
        calls.push({ orgId, open: deps.open });
        return { moved: 1, kept: 0, errors: [] };
      },
    });
    expect(calls.map((c) => c.orgId)).toEqual(["org-on"]);
    expect(calls[0]!.open).toBe(openRepairBillRun);
    expect(out.get("org-on")).toEqual({ moved: 1, kept: 0, errors: [] });
  });

  it("an org list that is empty moves nothing", async () => {
    let moved = 0;
    await runBillIntake(createSupabaseRecorder({}).client, env, { orgsOn: async () => [], move: async () => { moved++; return { moved: 0, kept: 0, errors: [] }; } });
    expect(moved).toBe(0);
  });
});
