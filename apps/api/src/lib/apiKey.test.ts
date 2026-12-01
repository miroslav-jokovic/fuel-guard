import { describe, expect, it } from "vitest";
import { apiKeyEnvironmentHere, generateApiKey, hashApiKey, parseApiKey } from "./apiKey.js";

describe("API token format (D-API6)", () => {
  it("a minted token parses, names its environment, and only its hash and prefix are stored", () => {
    const { token, hash, prefix } = generateApiKey("test");
    expect(parseApiKey(token)).toEqual({ environment: "test" });
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(hashApiKey(token));
    expect(prefix).toMatch(/^s360_test_[A-Za-z0-9_-]{4}$/); // 0680's CHECK
    expect(token.length).toBe(53);
  });

  it("two tokens are never the same", () => {
    expect(generateApiKey("live").token).not.toBe(generateApiKey("live").token);
  });

  it("anything that is not a token is refused before any lookup", () => {
    for (const t of ["s360_live_short", "s360_prod_" + "a".repeat(43), "eyJhbGciOi.payload.sig", "s360_live_" + "a".repeat(42) + "!"]) {
      expect(parseApiKey(t)).toBeNull();
    }
  });

  it("only a host that can prove it is not production uses test tokens", () => {
    expect(apiKeyEnvironmentHere({ DEPLOY_ENVIRONMENT: "staging", NODE_ENV: "production" })).toBe("test");
    expect(apiKeyEnvironmentHere({ DEPLOY_ENVIRONMENT: "production", NODE_ENV: "production" })).toBe("live");
    expect(apiKeyEnvironmentHere({ NODE_ENV: "production" })).toBe("live"); // a built server with no name
    expect(apiKeyEnvironmentHere({ DEPLOY_ENVIRONMENT: "prod-typo", NODE_ENV: "production" })).toBe("live");
    expect(apiKeyEnvironmentHere({ NODE_ENV: "test" })).toBe("test");
  });
});
