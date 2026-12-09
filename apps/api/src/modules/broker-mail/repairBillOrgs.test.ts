import { describe, expect, it } from "vitest";
import { createSupabaseRecorder } from "../../testing/supabaseRecorder.js";
import { orgsWithRepairBillMailbox } from "./index.js";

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
