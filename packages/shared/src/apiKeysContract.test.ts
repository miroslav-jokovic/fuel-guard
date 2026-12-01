import { describe, expect, it } from "vitest";
import { APP_SECTIONS } from "./auth.js";
import { TOKEN_ROLES, TOKEN_SCOPE_SECTIONS, createTokenSchema, tokenStatus, updateTokenSchema } from "./apiKeysContract.js";

describe("API token contract (API-2b)", () => {
  it("the scope grid is every section but admin, derived — a new section appears by itself", () => {
    expect(TOKEN_SCOPE_SECTIONS).toEqual(APP_SECTIONS.filter((s) => s !== "admin"));
  });

  it("a token may act as any role but driver", () => {
    expect(TOKEN_ROLES).not.toContain("driver");
    expect(TOKEN_ROLES).toContain("admin");
  });

  it("an edit that does not mention a field leaves it alone — never an empty IP list or an emptied grid", () => {
    expect(updateTokenSchema.parse({ rateLimitPerMinute: 60 })).toEqual({ rateLimitPerMinute: 60 });
  });

  it("an edit with nothing in it is refused", () => {
    expect(updateTokenSchema.safeParse({}).success).toBe(false);
  });

  it("the admin section cannot be scoped", () => {
    expect(createTokenSchema.safeParse({ for: { kind: "system", partnerName: "A", role: "admin" }, settings: { name: "x", ceiling: { admin: "none" } } }).success).toBe(false);
  });

  it("addresses and networks are accepted; anything else is refused", () => {
    const ok = (ip: string) => createTokenSchema.safeParse({ for: { kind: "system", partnerName: "A", role: "auditor" }, settings: { name: "x", ipAllowlist: [ip] } }).success;
    for (const ip of ["203.0.113.7", "203.0.113.0/24", "2001:db8::/32", "::1"]) expect(ok(ip)).toBe(true);
    for (const ip of ["example.com", "999.1.1.1", "10.0.0.0/33", ""]) expect(ok(ip)).toBe(false);
  });

  it("a token's state comes from its own columns", () => {
    const base = { revoked_at: null, expires_at: "2099-01-01T00:00:00Z", kind: "system", membership_id: null, system_user_id: "u" };
    expect(tokenStatus(base)).toBe("active");
    expect(tokenStatus({ ...base, revoked_at: "2099-01-01T00:00:00Z" })).toBe("ending");
    expect(tokenStatus({ ...base, revoked_at: "2020-01-01T00:00:00Z" })).toBe("revoked");
    expect(tokenStatus({ ...base, expires_at: "2020-01-01T00:00:00Z" })).toBe("expired");
    expect(tokenStatus({ ...base, system_user_id: null })).toBe("orphaned");
    expect(tokenStatus({ ...base, kind: "personal", system_user_id: null, membership_id: null })).toBe("orphaned");
  });
});
