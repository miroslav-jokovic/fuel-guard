import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "./app.js";
import { loadEnv } from "./env.js";
import { closeTestServer } from "./testing/httpServer.js";

/**
 * Fitness function — tenant safety by construction.
 * Every mounted /api router must reject an unauthenticated request with 401 (its first middleware is
 * `router.use(requireAuth)`). Provider-signed webhooks are the one intentional exception. Router mounts
 * are DISCOVERED from app.ts source, so a new router added without auth fails this test automatically.
 */
// /api/auth is the driver-login exchange — public BY DEFINITION (it is how a session is obtained);
// it carries its own throttles + uniform errors (routes/auth.ts) instead of requireAuth.
// /api/version reports the deployed commit and migration version. Public deliberately: a version
// endpoint that needs a token is one nobody checks, and it publishes nothing tenant-scoped.
// /api/public/invites redeems an emailed invitation for somebody who has no account yet; the
// token in the POST body is the credential (routes/publicInvites.ts), rate-limited in app.ts.
// ⚠ /api/public/application is the SAME shape — the applicant has no account and the 256-bit token
// in the path is the credential — and it was invisible to this file until 2026-09-17. Not because
// anybody argued it should be: its mount in app.ts was broken across four lines, and the detector
// below cannot see a call that spans a newline. The mount two lines above it carries a comment
// warning about exactly that, which the mount underneath then did. It is one line again, so the most
// sensitive unauthenticated surface in the product is now declared public rather than merely
// unseen — found while diagnosing A0, HIRING-MODULE-PLAN.md §10.
const PUBLIC_PREFIXES = new Set([
  "/api/webhooks",
  "/api/auth",
  "/api/public/hazmat",
  "/api/public/invites",
  // "Forgot password?" — the person cannot sign in, which is why they are here. The token in the
  // POST body is the credential (routes/publicPasswordReset.ts), rate-limited in app.ts (0363).
  "/api/public/password-reset",
  "/api/public/application",
  // The careers page and its apply form (APPLY-PAGE-PLAN AP2): a stranger looking for a job has no account BY
  // DEFINITION; `/api/public`'s 60-a-minute bucket meters it, and its checks flag rather than refuse (D-AP5).
  "/api/public/careers",
  "/api/public/training",
  "/api/public/driver-consent", // ORC-CN1: a driver's signed consent form; the token in the path is the credential
  "/api/version",
]);

/**
 * Discover every mounted /api router from app.ts source.
 *
 * The pattern deliberately allows middleware BETWEEN the path and the router factory
 * (`app.use("/api/x", requireAuth, xRouter())`). The original form required the factory to follow
 * the path immediately, so a mount with any middleware in between was invisible to this fitness
 * function — which is exactly how `/api/me/notifications` escaped it when it was wired up. A router
 * that hides from the auth check is the one failure this file exists to make impossible, so the
 * detector must not have a shape it cannot see.
 *
 * ⚠ It also allows a factory that TAKES ARGUMENTS (`xRouter({ … })`). Until 2026-11-20 it matched only `xRouter()`,
 * so `/api/ads` and `/api/drug-alcohol` — each handed its dependencies at the composition root — were never
 * discovered. Found while mounting the careers page (APPLY-PAGE-PLAN AP2), which takes its own; both older mounts
 * pass every check now that they are seen.
 */
function mountedApiRouters(): string[] {
  const src = readFileSync(new URL("./app.ts", import.meta.url), "utf8");
  // `/v1` too (API-4a): the partner tier must answer 401 and carry its gates like every /api mount.
  const re = /app\.use\("(\/(?:api\/[^"]+|v1))"\s*,[^\n]*?\w+Router\([^\n]*\)/g;
  return [...src.matchAll(re)].map((m) => m[1]!);
}

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const env = loadEnv({ NODE_ENV: "test" } as NodeJS.ProcessEnv);
  const app = createApp(env);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  await closeTestServer(server);
});

describe("route auth coverage", () => {
  const protectedPrefixes = mountedApiRouters().filter((p) => !PUBLIC_PREFIXES.has(p));

  it("discovers the mounted /api routers", () => {
    expect(protectedPrefixes.length).toBeGreaterThan(20);
  });

  it.each(protectedPrefixes)("rejects unauthenticated %s with 401", async (prefix) => {
    const res = await fetch(`${baseUrl}${prefix}`);
    expect(res.status).toBe(401);
  });
});
