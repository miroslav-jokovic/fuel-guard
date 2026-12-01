import type { NextFunction, Request, Response } from "express";
import rateLimit from "express-rate-limit";
import * as Sentry from "@sentry/node";
import { apiError } from "../lib/http.js";
import { getAppLocals } from "../lib/appLocals.js";
import { getSupabaseAdmin } from "../lib/supabaseAdmin.js";
import { apiKeyEnvironmentHere, hashApiKey, parseApiKey } from "../lib/apiKey.js";
import { runWithApiKey } from "../lib/apiKeyContext.js";
import { addressAllowed, recordApiKeyCall, resolveApiKey, type ApiKeyVerdict } from "../modules/org/index.js";

/**
 * The API-token branch of `requireAuth` (INTEGRATION-API-PLAN D-API1/D-API2/D-API7, API-2a).
 *
 * A bearer that starts `s360_` is a token, not a JWT. It resolves to the member it belongs to
 * (`resolveApiKey`), and from here on the request is that member's: `req.auth` is the same
 * `AuthContext` a signed-in person carries, so every section, surface and org-scope check applies
 * unchanged. What a token adds is `req.apiKey` — read by the role gates and the step-up gate — a
 * per-token rate limit, a usage count, and `meta.api_key_id` on every audit row it causes.
 *
 * Refusals, each a distinct code an integrator can act on:
 *   401 unauthorized    not a token, the other environment's token, or no such token
 *   401 token_revoked / token_expired
 *   401 access_changed  the member was removed, suspended or re-roled since approval
 *   403 token_not_allowed  a driver's token, or a route that exists for a person's own devices
 *   403 api_access_off  Silvicom has not switched API access on for this org (D-API4)
 *   403 ip_not_allowed  the caller's address is outside the token's list
 *   429 rate_limited    over the token's requests-per-minute
 *   503 unavailable     the token could not be checked — never guessed (fails closed)
 */

export interface TokenWaive {
  firstStep?: boolean;
  deviceLimit?: boolean;
}

const REFUSALS: Record<Exclude<ApiKeyVerdict, { ok: true }>["reason"], [number, string, string]> = {
  unknown: [401, "unauthorized", "Invalid API token"],
  revoked: [401, "token_revoked", "This API token was revoked. Ask your administrator for a new one."],
  expired: [401, "token_expired", "This API token has expired. Ask your administrator for a new one."],
  access_changed: [401, "access_changed", "The member this API token belongs to was removed, suspended or given another role."],
  not_allowed: [403, "token_not_allowed", "API tokens are not issued for the driver role."],
  api_access_off: [403, "api_access_off", "API access is not switched on for this organization."],
  unavailable: [503, "unavailable", "The API token could not be checked. Try again shortly."],
};

/**
 * Per token, per process. Two API processes each hold their own window, so a token's ceiling is at
 * most twice its number fleet-wide — stated rather than hidden; a shared store is not worth a new
 * dependency at today's volume (D-API7).
 */
const tokenLimiter = rateLimit({
  windowMs: 60_000,
  limit: (req: Request) => req.apiKey?.rateLimitPerMinute ?? 1,
  keyGenerator: (req: Request) => `api-key:${req.apiKey?.id ?? "none"}`,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  validate: false,
  handler: (_req: Request, res: Response) => {
    res.status(429).json(apiError("rate_limited", "Too many requests for this API token. Slow down and retry."));
  },
});

/** For tests: start a token's window empty. */
export function resetApiTokenLimit(keyId: string): Promise<void> | void {
  return tokenLimiter.resetKey(`api-key:${keyId}`);
}

export function authenticateApiKey(req: Request, res: Response, next: NextFunction, token: string, waive: TokenWaive): void {
  // D-API2: the routes that exist for a person's own devices and second factor are never a token's.
  if (waive.firstStep || waive.deviceLimit) {
    res.status(403).json(apiError("token_not_allowed", "API tokens cannot use this route; it is for a person's own devices."));
    return;
  }
  // A prefix mount and its router can both run `requireAuth`: the token is checked, limited and counted once.
  if (req.apiKey) {
    next();
    return;
  }

  const parsed = parseApiKey(token);
  if (!parsed) {
    res.status(401).json(apiError("unauthorized", "Invalid API token"));
    return;
  }
  if (parsed.environment !== apiKeyEnvironmentHere()) {
    const other = parsed.environment === "live" ? "production" : "test (staging)";
    res.status(401).json(apiError("unauthorized", `This is a ${other} API token; it does not work on this server.`));
    return;
  }

  const admin = getSupabaseAdmin(getAppLocals(req).env);
  void resolveApiKey(admin, hashApiKey(token))
    .then((verdict) => {
      if (!verdict.ok) {
        const [status, code, message] = REFUSALS[verdict.reason];
        if (verdict.keyId) recordApiKeyCall(admin, verdict.keyId, "", status, req.ip ?? null); // counted, not "used"
        res.status(status).json(apiError(code, message));
        return;
      }
      const { auth, key } = verdict;
      res.on("finish", () => recordApiKeyCall(admin, key.id, auth.orgId!, res.statusCode, req.ip ?? null));
      if (!addressAllowed(req.ip, verdict.ipAllowlist)) {
        res.status(403).json(apiError("ip_not_allowed", "This API token is not allowed from this address."));
        return;
      }
      req.auth = auth;
      req.apiKey = key;
      Sentry.setUser({ id: auth.userId });
      Sentry.setTag("org_id", auth.orgId);
      Sentry.setTag("role", auth.role);
      Sentry.setTag("api_key_id", key.id);
      runWithApiKey(key.id, () => tokenLimiter(req, res, next));
    })
    .catch((err: unknown) => next(err instanceof Error ? err : new Error("API token check failed")));
}
