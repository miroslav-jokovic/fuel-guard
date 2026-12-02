import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, type RecordedQuery } from "../../../testing/supabaseRecorder.js";
import { alertExpiringTokens, tokenExpiryNotice, type ExpiringTokenRow } from "./apiKeyExpiry.js";

/**
 * API-3c (INTEGRATION-API-PLAN D-API20): an API token's expiry is never silent — its creator and the
 * admins hear at 30, 7 and 1 day(s) left and once on expiry, once per threshold, and a token someone
 * already stopped says nothing.
 */
const ORG = "00000000-0000-4000-8000-00000000000a";
const ADMIN = "00000000-0000-4000-8000-0000000000a1";
const CREATOR = "00000000-0000-4000-8000-0000000000c1";
const GONE = "00000000-0000-4000-8000-0000000000c2";
const DAY = 86_400_000;
const NOW = Date.parse("2026-12-01T12:00:00Z");
const token = (daysLeft: number, over: Partial<ExpiringTokenRow> = {}): ExpiringTokenRow => ({
  id: "00000000-0000-4000-8000-0000000000e1",
  org_id: ORG,
  name: "Acme TMS",
  kind: "system",
  expires_at: new Date(NOW + daysLeft * DAY).toISOString(),
  revoked_at: null,
  created_by: CREATOR,
  ...over,
});

describe("which notice a token calls for", () => {
  it("none more than 30 days out", () => {
    expect(tokenExpiryNotice(token(31), NOW, "UTC")).toBeNull();
  });

  it("one per threshold: 30, 7, 1 — each its own dedupe key, warning then critical", () => {
    const n30 = tokenExpiryNotice(token(29.5), NOW, "UTC")!;
    const n7 = tokenExpiryNotice(token(6), NOW, "UTC")!;
    const n1 = tokenExpiryNotice(token(0.5), NOW, "UTC")!;
    expect(n30.dedupeKey).toMatch(/:30$/);
    expect(n7.dedupeKey).toMatch(/:7$/);
    expect(n1.dedupeKey).toMatch(/:1$/);
    expect([n30.severity, n7.severity, n1.severity]).toEqual(["warning", "critical", "critical"]);
    expect(n30.body).toContain("Settings › API access");
  });

  it("the same threshold an hour later is the same key, so the hourly tick sends it once", () => {
    const t = token(20);
    expect(tokenExpiryNotice(t, NOW, "UTC")!.dedupeKey).toBe(tokenExpiryNotice(t, NOW + 3_600_000, "UTC")!.dedupeKey);
  });

  it("once on expiry, but never for a token that expired more than a week ago", () => {
    expect(tokenExpiryNotice(token(-1), NOW, "UTC")!.dedupeKey).toMatch(/:expired$/);
    expect(tokenExpiryNotice(token(-8), NOW, "UTC")).toBeNull();
  });

  it("nothing for a token someone already revoked or replaced", () => {
    expect(tokenExpiryNotice(token(5, { revoked_at: new Date(NOW + DAY).toISOString() }), NOW, "UTC")).toBeNull();
  });
});

describe("who hears", () => {
  function world() {
    return createSupabaseRecorder({
      tables: {
        organizations: [{ operating_hours: null }],
        memberships: (q: RecordedQuery) =>
          JSON.stringify(q).includes('"admin"') && !JSON.stringify(q).includes("dispatcher")
            ? [{ user_id: ADMIN }]
            : [{ user_id: ADMIN }, { user_id: CREATOR }],
        driver_app_features: [],
      },
      rpc: (fn) => (fn === "emit_notification" ? "00000000-0000-4000-8000-0000000000ff" : undefined),
    });
  }
  const recipients = (rec: ReturnType<typeof world>) =>
    rec.rpcs().filter((c) => c.fn === "emit_notification").map((c) => c.args as { p_user: string; p_category: string });

  it("the admins and the creator who is still a member, in category api_token_expiring", async () => {
    const rec = world();
    const sent = await alertExpiringTokens(rec.client, ORG, [token(6)], new Date(NOW));
    expect(sent).toBe(2);
    const to = recipients(rec);
    expect(to.map((a) => a.p_user).sort()).toEqual([ADMIN, CREATOR].sort());
    expect(new Set(to.map((a) => a.p_category))).toEqual(new Set(["api_token_expiring"]));
  });

  it("not a creator who has left the org", async () => {
    const rec = world();
    await alertExpiringTokens(rec.client, ORG, [token(6, { created_by: GONE })], new Date(NOW));
    expect(recipients(rec).map((a) => a.p_user)).toEqual([ADMIN]);
  });

  it("nothing at all when no token is due", async () => {
    const rec = world();
    expect(await alertExpiringTokens(rec.client, ORG, [token(45)], new Date(NOW))).toBe(0);
    expect(recipients(rec)).toEqual([]);
  });
});
