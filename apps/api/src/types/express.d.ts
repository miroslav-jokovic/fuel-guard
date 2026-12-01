import type { AuthContext } from "@silvicom/shared";

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
      /** Minted per request by `middleware/requestId.ts` (AIN-0); also the `X-Request-Id` header. */
      requestId?: string;
      /** Set by the TMS ingest router after authenticating the agent's bearer ingest token. */
      tms?: { orgId: string; provider: string };
      /** Set by `middleware/apiKeyAuth.ts` when the caller is an API token (INTEGRATION-API-PLAN D-API1). */
      apiKey?: { id: string; kind: "personal" | "system"; mayStepUp: boolean; rateLimitPerMinute: number; narrowed: boolean };
    }
  }
}

export {};
