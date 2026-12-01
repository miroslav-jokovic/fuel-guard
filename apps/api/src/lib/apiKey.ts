import { createHash, randomBytes } from "node:crypto";
import { isPositivelyNonProduction, type ProcessEnv } from "./deployEnvironment.js";

/**
 * API tokens (INTEGRATION-API-PLAN D-API6, migration 0680). The same show-once, hash-only shape as
 * `ingestToken.ts`: the plaintext is a 256-bit bearer secret handed over once; only its SHA-256 is
 * stored (`api_keys.key_hash`), with a 14-character visible prefix the Tokens tab shows.
 *
 * The environment is part of the text — `s360_live_…` on production, `s360_test_…` everywhere else —
 * so a staging token is never mistaken for a production one, and one presented to the wrong
 * deployment is refused before any database read. "Everywhere else" is decided by
 * `isPositivelyNonProduction`, which fails closed: a host that cannot prove it is not production
 * mints and accepts LIVE tokens only.
 */
export type ApiKeyEnvironment = "live" | "test";

/** `s360_` + env + `_` + 43 base64url characters (32 bytes). */
const TOKEN = /^s360_(live|test)_[A-Za-z0-9_-]{43}$/;

/** Every token starts with this; `requireAuth` uses it to choose the token branch over the JWT one. */
export const API_KEY_MARKER = "s360_";

export function apiKeyEnvironmentHere(env: ProcessEnv = process.env): ApiKeyEnvironment {
  return isPositivelyNonProduction(env) ? "test" : "live";
}

export function hashApiKey(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** The environment a well-formed token names, or null for anything that is not one. */
export function parseApiKey(token: string): { environment: ApiKeyEnvironment } | null {
  const m = TOKEN.exec(token);
  return m ? { environment: m[1] as ApiKeyEnvironment } : null;
}

/** Mint a token: the one-time plaintext, and what is stored. Used by issuance (API-2b). */
export function generateApiKey(environment: ApiKeyEnvironment): { token: string; hash: string; prefix: string } {
  const token = `s360_${environment}_${randomBytes(32).toString("base64url")}`;
  return { token, hash: hashApiKey(token), prefix: token.slice(0, 14) };
}
