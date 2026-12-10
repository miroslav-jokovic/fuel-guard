import { describe, expect, it } from "vitest";
import { createSupabaseRecorder } from "../../testing/supabaseRecorder.js";
import { billMoverOrgs, orgsWithRepairBillMailbox } from "./index.js";
import { orgsWithBillInboxRows } from "./repairBillOrgs.js";

/**
 * D-RW48/D-RW54's org list. What it can get wrong: count an org the gateway reads no bill for (a broker_mail-only
 * org, or one whose only bills mailbox 0741 leaves off the list as not approved), miss an org it does read bills
 * for, or report "no orgs" when a read failed. The SQL that drops a not-approved addition is 0741's
 * `mailgw_mailbox_list`, proven by the mail-gateway-approval matrix; here the stub answers as that function does.
 * Fixtures are invented — no real org, mailbox or id.
 */

const BILLS = "00000000-0000-0000-0000-0000000000a1";
const BROKER_ONLY = "00000000-0000-0000-0000-0000000000a2";
const NOT_APPROVED = "00000000-0000-0000-0000-0000000000a3";

/** What 0741's `mailgw_mailbox_list(p_org)` returns per org. */
const listOf: Record<string, { mailbox: string; purposes: string[] }[]> = {
  [BILLS]: [{ mailbox: "dispatch1@carrier-a.com", purposes: ["broker_mail"] }, { mailbox: "bills@carrier-a.com", purposes: ["repair_bills"] }],
  [BROKER_ONLY]: [{ mailbox: "dispatch1@carrier-b.com", purposes: ["broker_mail"] }],
  // its bills mailbox is an addition off the owner's approved list: the function leaves it out
  [NOT_APPROVED]: [{ mailbox: "dispatch1@carrier-c.com", purposes: ["broker_mail"] }],
};

function recorder(candidates: string[], rpc?: (fn: string, args: unknown) => unknown) {
  return createSupabaseRecorder({
    tables: { mail_gateway_list: candidates.map((org_id) => ({ org_id })) },
    rpc: rpc ?? ((_fn, args) => listOf[(args as { p_org: string }).p_org] ?? []),
  });
}

describe("orgsWithRepairBillMailbox", () => {
  it("counts an org the gateway reads a repair_bills mailbox for; not a broker_mail-only org, nor one whose bills mailbox is not approved", async () => {
    const rec = recorder([BILLS, NOT_APPROVED, BILLS, BROKER_ONLY]);
    expect(await orgsWithRepairBillMailbox(rec.client)).toEqual([BILLS]);
    // one candidate read, narrowed to added rows naming the purpose …
    const cand = rec.forTable("mail_gateway_list");
    expect(cand).toHaveLength(1);
    expect(cand[0]!.filters()).toContainEqual({ col: "kind", val: "added" });
    expect(cand[0]!.ops).toContainEqual({ method: "contains", args: ["purposes", ["repair_bills"]] });
    // … then the list's own derivation once per distinct org, each naming that org
    expect(rec.rpcs()).toEqual([BILLS, BROKER_ONLY, NOT_APPROVED].sort().map((p_org) => ({ fn: "mailgw_mailbox_list", args: { p_org } })));
  });

  it("no candidate org asks nothing further and answers none", async () => {
    const rec = recorder([]);
    expect(await orgsWithRepairBillMailbox(rec.client)).toEqual([]);
    expect(rec.rpcs()).toEqual([]);
  });

  it("a failed read throws instead of answering 'no orgs'", async () => {
    const failing = createSupabaseRecorder({ tables: { mail_gateway_list: { data: null, error: { message: "boom" } } } });
    await expect(orgsWithRepairBillMailbox(failing.client)).rejects.toThrow("boom");
    const rpcFails = recorder([BILLS], () => ({ error: { message: "list failed" } }));
    await expect(orgsWithRepairBillMailbox(rpcFails.client)).rejects.toThrow("list failed");
  });
});

/** The inbox as the index answers "first org above X": rows sorted by org, `gt` applied when the query set it. */
function inboxFixture(orgsWithRows: string[]) {
  return (q: { ops: { method: string; args: unknown[] }[] }) => {
    const gt = q.ops.find((o) => o.method === "gt")?.args[1] as string | undefined;
    const next = [...orgsWithRows].sort().find((o) => gt === undefined || o > gt);
    return next ? [{ org_id: next }] : [];
  };
}

describe("orgsWithBillInboxRows (audit M#3)", () => {
  it("finds every org with a waiting bill, one indexed read per org plus one, however many rows one org holds", async () => {
    const rec = createSupabaseRecorder({ tables: { mail_attachment_inbox: inboxFixture([NOT_APPROVED, BILLS]) } });
    expect(await orgsWithBillInboxRows(rec.client)).toEqual([BILLS, NOT_APPROVED]);
    const reads = rec.forTable("mail_attachment_inbox");
    expect(reads).toHaveLength(3);
    for (const r of reads) expect(r.ops).toContainEqual({ method: "limit", args: [1] });
    expect(reads[1]!.ops).toContainEqual({ method: "gt", args: ["org_id", BILLS] });
  });

  it("an empty inbox answers none; a failed read throws", async () => {
    expect(await orgsWithBillInboxRows(createSupabaseRecorder({ tables: { mail_attachment_inbox: [] } }).client)).toEqual([]);
    const failing = createSupabaseRecorder({ tables: { mail_attachment_inbox: { data: null, error: { message: "inbox down" } } } });
    await expect(orgsWithBillInboxRows(failing.client)).rejects.toThrow("inbox down");
  });
});

describe("billMoverOrgs (Q1 ruling 2026-12-09)", () => {
  it("still moves the bills of an org whose only bills mailbox was removed, and counts each org once", async () => {
    // BILLS has a read mailbox AND waiting rows; NOT_APPROVED's mailbox is off the list but bills arrived before.
    const rec = createSupabaseRecorder({
      tables: { mail_gateway_list: [{ org_id: BILLS }, { org_id: NOT_APPROVED }], mail_attachment_inbox: inboxFixture([BILLS, NOT_APPROVED]) },
      rpc: (_fn, args) => listOf[(args as { p_org: string }).p_org] ?? [],
    });
    expect(await billMoverOrgs(rec.client)).toEqual([BILLS, NOT_APPROVED]);
  });

  it("a failed inbox read throws rather than dropping the waiting orgs", async () => {
    const rec = createSupabaseRecorder({
      tables: { mail_gateway_list: [{ org_id: BILLS }], mail_attachment_inbox: { data: null, error: { message: "inbox down" } } },
      rpc: (_fn, args) => listOf[(args as { p_org: string }).p_org] ?? [],
    });
    await expect(billMoverOrgs(rec.client)).rejects.toThrow("inbox down");
  });
});
