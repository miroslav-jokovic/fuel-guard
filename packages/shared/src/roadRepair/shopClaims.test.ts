import { describe, expect, it } from "vitest";
import { AVAILABLE_NOW_HOURS, shopClaimRows, shopClaimsRequestSchema } from "./shopClaims.js";

const SHOP = "44444444-5555-4666-8777-888888888888";
const NOW = new Date("2026-12-09T15:00:00Z");
const parse = (v: unknown) => shopClaimsRequestSchema.parse(v);

describe("shopClaimRows — what the writer sets (REPAIR-SEARCH-PLAN §7.4)", () => {
  it("stamps the server's clock when the call gives none, and only available_now expires, two hours on", () => {
    const r = shopClaimRows(SHOP, parse({ source: "staff", claims: [{ claim: "available_now", value: true }, { claim: "closed", value: false }] }), NOW);
    expect(AVAILABLE_NOW_HOURS).toBe(2);
    expect(r).toEqual({
      ok: true,
      rows: [
        { shop_id: SHOP, claim: "available_now", chip: null, value: true, source: "staff", note: null, observed_at: "2026-12-09T15:00:00.000Z", expires_at: "2026-12-09T17:00:00.000Z" },
        { shop_id: SHOP, claim: "closed", chip: null, value: false, source: "staff", note: null, observed_at: "2026-12-09T15:00:00.000Z", expires_at: null },
      ],
    });
  });

  it("an earlier call keeps its own time, and its availability expires two hours after it, not after now", () => {
    const r = shopClaimRows(SHOP, parse({ source: "call", observedAt: "2026-12-09T14:30:00-00:00", claims: [{ claim: "available_now", value: true }] }), NOW);
    expect(r.ok && r.rows[0]).toMatchObject({ observed_at: "2026-12-09T14:30:00.000Z", expires_at: "2026-12-09T16:30:00.000Z" });
  });

  it("five minutes of clock skew is a call, more is refused", () => {
    expect(shopClaimRows(SHOP, parse({ source: "call", observedAt: "2026-12-09T15:05:00Z", claims: [{ claim: "exists", value: true }] }), NOW).ok).toBe(true);
    expect(shopClaimRows(SHOP, parse({ source: "call", observedAt: "2026-12-09T15:05:01Z", claims: [{ claim: "exists", value: true }] }), NOW)).toEqual({ ok: false, reason: "observed_in_future" });
  });

  it("can_do carries its chip; the same claim for two chips is two claims, not a repeat", () => {
    const req = parse({ source: "call", claims: [{ claim: "can_do", chip: "brakes", value: true }, { claim: "can_do", chip: "tire", value: false }] });
    const r = shopClaimRows(SHOP, req, NOW);
    expect(r.ok && r.rows.map((x) => [x.chip, x.value])).toEqual([["brakes", true], ["tire", false]]);
  });

  it("the note is trimmed and capped at 500, as 0673 caps it", () => {
    expect(parse({ source: "call", note: "  two bays  ", claims: [{ claim: "exists", value: true }] }).note).toBe("two bays");
    expect(shopClaimsRequestSchema.safeParse({ source: "call", note: "x".repeat(501), claims: [{ claim: "exists", value: true }] }).success).toBe(false);
  });
});
