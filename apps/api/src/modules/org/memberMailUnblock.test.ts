import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadEnv } from "../../env.js";
import { createSupabaseRecorder, type SupabaseRecorder } from "../../testing/supabaseRecorder.js";
import type { BlockedAddress } from "../../lib/mailBlocklist.js";

/**
 * The hourly sweep that keeps office members' addresses off Brevo's blocklist (owner, 2026-11-28: "all addresses we
 * have on the list should never have this issue"). Held: only an ACTIVE OFFICE member's address is taken off — a
 * driver's, a suspended member's and a stranger's stay as Brevo has them — and each removal is audited in that
 * member's own company.
 */
const holder = vi.hoisted(() => ({ blocked: null as BlockedAddress[] | null, unblocked: [] as string[], unblockOk: true }));
vi.mock("../../lib/mailBlocklist.js", () => ({
  listBlockedAddresses: async () => holder.blocked,
  unblockAddress: async (_env: unknown, email: string) => {
    holder.unblocked.push(email);
    return holder.unblockOk;
  },
}));
const { unblockMemberAddresses } = await import("./memberMailUnblock.js");

const env = loadEnv({ NODE_ENV: "test", MAIL_PROVIDER: "brevo", BREVO_API_KEY: "k" } as NodeJS.ProcessEnv);
const ORG_A = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const ORG_B = "0b1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const MIKI = "11111111-1111-4111-8111-111111111111";
const bounce = (email: string): BlockedAddress => ({ email, reason: "hardBounce", blockedAt: "2026-10-05T18:08:39.000Z" });

const DIRECTORY: Record<string, unknown[]> = {
  [ORG_A]: [
    { user_id: MIKI, full_name: "Miki", email: "Miki@Silvicominc.com", role: "admin", suspended_at: null },
    { user_id: "22222222-2222-4222-8222-222222222222", full_name: "Gone", email: "gone@silvicominc.com", role: "dispatcher", suspended_at: "2026-11-01T00:00:00Z" },
    { user_id: "33333333-3333-4333-8333-333333333333", full_name: "Truck", email: "driver@silvicominc.com", role: "driver", suspended_at: null },
  ],
  // The same person in a second company: one address, removed once.
  [ORG_B]: [{ user_id: MIKI, full_name: "Miki", email: "miki@silvicominc.com", role: "admin", suspended_at: null }],
};

let rec: SupabaseRecorder;
beforeEach(() => {
  holder.blocked = [bounce("miki@silvicominc.com"), bounce("gone@silvicominc.com"), bounce("driver@silvicominc.com"), bounce("thimas@silvicominc.com")];
  holder.unblocked = [];
  holder.unblockOk = true;
  rec = createSupabaseRecorder({
    tables: { organizations: [{ id: ORG_A }, { id: ORG_B }], audit_logs: [] },
    rpc: (fn, args) => (fn === "org_member_directory" ? DIRECTORY[(args as { p_org_id: string }).p_org_id] ?? [] : undefined),
  });
});

describe("unblockMemberAddresses", () => {
  it("takes an active office member's address off once, and leaves a suspended member's, a driver's and a stranger's", async () => {
    expect(await unblockMemberAddresses(rec.client, env)).toBe(1);
    expect(holder.unblocked).toEqual(["miki@silvicominc.com"]);
  });

  it("audits the removal in the member's company, with Brevo's reason and date", async () => {
    await unblockMemberAddresses(rec.client, env);
    expect(rec.writtenRows("audit_logs")).toEqual([
      {
        org_id: ORG_A,
        actor_id: null,
        action: "mail.address_unblocked",
        entity: "users",
        entity_id: MIKI,
        meta: { via: "hourly_sweep", reason: "hardBounce", blockedAt: "2026-10-05T18:08:39.000Z" },
      },
    ]);
  });

  it("an empty or unreadable list reads nothing from the database", async () => {
    for (const list of [[], null]) {
      holder.blocked = list;
      expect(await unblockMemberAddresses(rec.client, env)).toBe(0);
    }
    expect(rec.queries).toEqual([]);
    expect(rec.rpcs()).toEqual([]);
  });

  it("a removal Brevo refuses is neither counted nor audited", async () => {
    holder.unblockOk = false;
    expect(await unblockMemberAddresses(rec.client, env)).toBe(0);
    expect(rec.writtenRows("audit_logs")).toEqual([]);
  });
});
