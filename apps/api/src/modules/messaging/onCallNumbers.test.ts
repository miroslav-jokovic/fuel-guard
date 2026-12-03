import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadEnv } from "../../env.js";
import { createSupabaseRecorder, expectOrgScoped, type SupabaseRecorder } from "../../testing/supabaseRecorder.js";
import { postgrestFixture } from "../../testing/postgrestFixture.js";
import { readOnCallTextGaps, sendOnCallCode, type RosterPhones } from "./onCallNumbers.js";

/**
 * Q-ORC21 (OPERATIONS-ORCHESTRATOR-PLAN, ruled 2026-12-03 (a)): the on-call text stays confirmed numbers only; the
 * people it cannot reach are named, and the office may send each a confirmation code through the existing flow.
 */
const sms = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("../../lib/sms.js", async (orig) => ({ ...(await orig<object>()), sendSms: sms.send, smsConfigured: (_env: unknown, line?: string) => line === "staff_alerts" }));

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const ADA = "90000000-0000-4000-8000-0000000000a1";
const SAM = "90000000-0000-4000-8000-0000000000b1";
const SUE = "90000000-0000-4000-8000-0000000000b2";
const TOM = "90000000-0000-4000-8000-0000000000b3";
const DAN = "90000000-0000-4000-8000-0000000000c1";
const NOW = new Date("2026-12-03T15:00:00Z");
const env = loadEnv({ NODE_ENV: "test" } as NodeJS.ProcessEnv);

let rec: SupabaseRecorder;
const contact = (user_id: string, o: Record<string, unknown> = {}) => ({ org_id: ORG, user_id, phone: "+17085550100", code_hash: null, code_expires_at: null, attempts: 0, verified_at: null, stopped_at: null, ...o });
function seed(contacts: Record<string, unknown>[]): void {
  rec = createSupabaseRecorder({
    tables: { org_section_access: [], user_section_access: [], org_role_surface_access: [], user_surface_access: [], notification_contacts: postgrestFixture(contacts), audit_logs: [] },
    rpc: (fn) =>
      fn === "org_member_directory"
        ? [
            { user_id: ADA, email: "ada@x.test", full_name: "Ada Admin", role: "admin", suspended_at: null },
            { user_id: SAM, email: "sam@x.test", full_name: "Sam Safety", role: "safety_manager", suspended_at: null },
            { user_id: SUE, email: "sue@x.test", full_name: "Sue Safety", role: "safety_manager", suspended_at: null },
            { user_id: TOM, email: "tom@x.test", full_name: "Tom Safety", role: "safety_manager", suspended_at: null },
            { user_id: DAN, email: "dan@x.test", full_name: "Dan Dispatch", role: "dispatcher", suspended_at: null },
          ]
        : null,
  });
}
const roster: RosterPhones = vi.fn(async (_admin, orgId: string, ids: readonly string[]) => new Map(orgId === ORG && ids.includes(TOM) ? [[TOM, "(708) 555-0133"]] : []));

beforeEach(() => {
  sms.send.mockReset();
  sms.send.mockResolvedValue({ ok: true, provider: "telnyx", messageId: "m-1" });
});

describe("readOnCallTextGaps", () => {
  it("names every on-call person without a confirmed, unstopped number, in this carrier only", async () => {
    seed([contact(ADA, { verified_at: "2026-11-01T00:00:00Z" }), contact(SAM, { phone: "+17085550111" }), contact(SUE, { verified_at: "2026-11-01T00:00:00Z", stopped_at: "2026-11-20T00:00:00Z" })]);
    expect(await readOnCallTextGaps(rec.client, ORG, { rosterPhones: roster })).toEqual([
      { userId: SAM, name: "Sam Safety", role: "safety_manager", reason: "not_confirmed", codeTo: "0111" },
      { userId: SUE, name: "Sue Safety", role: "safety_manager", reason: "stopped", codeTo: null },
      { userId: TOM, name: "Tom Safety", role: "safety_manager", reason: "no_number", codeTo: "0133" },
    ]);
    expectOrgScoped(rec, ORG);
  });
});

describe("sendOnCallCode — the existing confirmation flow, sent for the person", () => {
  it("texts a code to the roster phone of an on-call person with no number, through the same row and code as My alerts, and audits the office's act", async () => {
    seed([]);
    const out = await sendOnCallCode(rec.client, env, ORG, ADA, TOM, roster, NOW);
    expect(out).toEqual({ available: true, state: "pending", last4: "0133" });
    expect(sms.send.mock.calls[0]![1]).toMatchObject({ to: "+17085550133", line: "staff_alerts" });
    // The person's own row: unconfirmed until THEY type the code back.
    expect(rec.writtenRows("notification_contacts")).toEqual([expect.objectContaining({ org_id: ORG, user_id: TOM, phone: "+17085550133", verified_at: null })]);
    expect(rec.writtenRows("audit_logs")).toEqual([expect.objectContaining({ org_id: ORG, actor_id: ADA, action: "alerts.code_sent_for_member", entity_id: TOM })]);
    expectOrgScoped(rec, ORG);
  });

  it("prefers the number already on their own unconfirmed row", async () => {
    seed([contact(SAM, { phone: "+17085550111" })]);
    expect(await sendOnCallCode(rec.client, env, ORG, ADA, SAM, roster, NOW)).toMatchObject({ state: "pending", last4: "0111" });
  });

  it("never for a STOP, a confirmed number, somebody not on call, or nobody with a number on file — and texts nothing then", async () => {
    seed([contact(SUE, { verified_at: "2026-11-01T00:00:00Z", stopped_at: "2026-11-20T00:00:00Z" }), contact(ADA, { verified_at: "2026-11-01T00:00:00Z" })]);
    expect(await sendOnCallCode(rec.client, env, ORG, ADA, SUE, roster, NOW)).toMatchObject({ code: "stopped" });
    expect(await sendOnCallCode(rec.client, env, ORG, SAM, ADA, roster, NOW)).toMatchObject({ code: "confirmed" });
    expect(await sendOnCallCode(rec.client, env, ORG, ADA, DAN, roster, NOW)).toMatchObject({ code: "not_on_call" });
    expect(await sendOnCallCode(rec.client, env, ORG, ADA, SAM, roster, NOW)).toMatchObject({ code: "no_number" });
    expect(sms.send).not.toHaveBeenCalled();
    expect(rec.writtenRows("notification_contacts")).toEqual([]);
  });
});
