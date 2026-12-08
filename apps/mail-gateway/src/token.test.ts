import { describe, expect, it } from "vitest";
import { ENTRA_AUDIENCE, federatedTokens, secretTokens, TokenFailed } from "./token.js";

const now = { t: Date.parse("2026-11-24T16:00:00Z") };
const deps = (status: number, body: unknown, seen: { aws: unknown[]; post: URLSearchParams[] }) => ({
  tenantId: "tenant", clientId: "client", now: () => new Date(now.t),
  awsToken: async (req: unknown) => { seen.aws.push(req); return "aws.jwt.sig"; },
  post: async (_url: string, b: URLSearchParams) => { seen.post.push(b); return { status, json: async () => body }; },
});

describe("federated tokens (no secret, V7)", () => {
  it("asks AWS for RS256, Entra's audience, 300 s — and sends Entra no secret", async () => {
    const seen = { aws: [] as unknown[], post: [] as URLSearchParams[] };
    const t = federatedTokens(deps(200, { access_token: "graph", expires_in: 3600 }, seen));
    expect(await t.get()).toBe("graph");
    expect(seen.aws[0]).toEqual({ audience: ENTRA_AUDIENCE, signingAlgorithm: "RS256", durationSeconds: 300 });
    const form = Object.fromEntries(seen.post[0]!);
    expect(form).toMatchObject({ client_assertion: "aws.jwt.sig", grant_type: "client_credentials", client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer" });
    expect(Object.keys(form)).not.toContain("client_secret");
  });

  it("reuses the token until five minutes before expiry, and renews on demand", async () => {
    const seen = { aws: [] as unknown[], post: [] as URLSearchParams[] };
    const t = federatedTokens(deps(200, { access_token: "graph", expires_in: 3600 }, seen));
    await t.get(); await t.get();
    expect(seen.post.length).toBe(1);
    now.t += 56 * 60_000;
    await t.get();
    expect(seen.post.length).toBe(2);
    await t.get(true);
    expect(seen.post.length).toBe(3);
  });

  it("a refusal says the AADSTS number only", async () => {
    const t = federatedTokens(deps(400, { error: "invalid_client", error_codes: [70021], error_description: "AADSTS70021: … ids …" }, { aws: [], post: [] }));
    await expect(t.get()).rejects.toThrow(TokenFailed);
    await expect(t.get()).rejects.toThrow(/AADSTS70021/);
    await expect(t.get()).rejects.not.toThrow(/ids/);
  });
});

describe("secret tokens (D-BMR16 workaround)", () => {
  const secretDeps = (seen: { secrets: number; post: URLSearchParams[] }, secret: () => Promise<string>) => ({
    tenantId: "tenant", clientId: "efs-app", now: () => new Date(now.t), secret: async () => { seen.secrets++; return secret(); },
    post: async (_url: string, b: URLSearchParams) => { seen.post.push(b); return { status: 200, json: async () => ({ access_token: "graph", expires_in: 3600 }) }; },
  });

  it("sends the secret as client_secret and no assertion, and reads it again only at renewal", async () => {
    const seen = { secrets: 0, post: [] as URLSearchParams[] };
    const t = secretTokens(secretDeps(seen, async () => "s3cret"));
    expect(await t.get()).toBe("graph");
    await t.get();
    expect(seen.secrets).toBe(1);
    const form = Object.fromEntries(seen.post[0]!);
    expect(form).toMatchObject({ client_id: "efs-app", client_secret: "s3cret", grant_type: "client_credentials" });
    expect(Object.keys(form)).not.toContain("client_assertion");
    await t.get(true);
    expect(seen.secrets).toBe(2);
  });

  it("a secret that cannot be read is a TokenFailed naming AWS, never the value or the parameter", async () => {
    const t = secretTokens(secretDeps({ secrets: 0, post: [] }, async () => { throw Object.assign(new Error("/silvicom/production/api/X"), { name: "ParameterNotFound" }); }));
    await expect(t.get()).rejects.toThrow(TokenFailed);
    await expect(t.get()).rejects.not.toThrow(/silvicom/);
  });
});
