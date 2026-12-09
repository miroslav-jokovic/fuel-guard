import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "./app.js";
import { loadEnv } from "./env.js";
import { closeTestServer } from "./testing/httpServer.js";

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const env = loadEnv({
    NODE_ENV: "test",
    VITE_API_URL: "https://api.example.test",
  } as NodeJS.ProcessEnv);
  const app = createApp(env);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const { port } = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  await closeTestServer(server);
});

type HealthBody = { status: string; service: string; env: string; schema: string; commit: string | null };

describe("GET /healthz", () => {
  // Always 200, even when the schema cannot be read: failing the healthcheck would make Railway roll
  // back a deploy that is merely waiting on a migration. `status` carries the nuance instead.
  it("stays 200 and names the service", async () => {
    const res = await fetch(`${baseUrl}/healthz`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as HealthBody;
    expect(body.service).toContain("Silvicom 360");
    expect(body.env).toBe("test");
    expect(["ok", "degraded"]).toContain(body.status);
  });

  // No Supabase in the test env, so the migration ledger is unreadable. "I could not check" must
  // report as unknown/degraded — never as healthy (ship-pipeline D0.4).
  it("reports degraded when the schema version cannot be read", async () => {
    const res = await fetch(`${baseUrl}/healthz`);
    const body = (await res.json()) as HealthBody;
    expect(body.schema).toBe("unknown");
    expect(body.status).toBe("degraded");
  });
});

describe("GET /api/version", () => {
  it("allows the split-service API origin in the CSP connect-src", async () => {
    const res = await fetch(`${baseUrl}/api/version`);
    expect(res.headers.get("content-security-policy")).toContain("connect-src 'self' https://api.example.test");
  });

  it("is public and reports the expected schema version from this checkout", async () => {
    const res = await fetch(`${baseUrl}/api/version`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      commit: string | null;
      schema: { expected: string | null; applied: string | null; state: string; drift: boolean };
    };
    // Read from supabase/migrations on disk — a four-digit version, not a guess.
    expect(body.schema.expected).toMatch(/^\d{4}$/);
    expect(body.schema.state).toBe("unknown");
    expect(body.ok).toBe(false);
  });

  it("names the deployment in `environment`, because `env` is NODE_ENV and says production on staging", async () => {
    const saved = { deploy: process.env.DEPLOY_ENVIRONMENT };
    try {
        process.env.DEPLOY_ENVIRONMENT = "staging";
      const named = (await (await fetch(`${baseUrl}/api/version`)).json()) as { env: string; environment: string | null };
      expect(named.environment).toBe("staging");
      expect(named.env).toBe("test");
      delete process.env.DEPLOY_ENVIRONMENT;
      const unnamed = (await (await fetch(`${baseUrl}/api/version`)).json()) as { environment: string | null };
      expect(unnamed.environment).toBeNull();
    } finally {
      if (saved.deploy === undefined) delete process.env.DEPLOY_ENVIRONMENT;
      else process.env.DEPLOY_ENVIRONMENT = saved.deploy;
    }
  });

  // No Supabase here either, so the maintenance function cannot be called. Same rule as the schema:
  // "I could not check" is `unknown`, never a healthy state.
  it("reports partition maintenance as unknown when it cannot be read", async () => {
    const res = await fetch(`${baseUrl}/api/version`);
    const body = (await res.json()) as { maintenance: { state: string; partitionedTables: number | null } };
    expect(body.maintenance.state).toBe("unknown");
    expect(body.maintenance.partitionedTables).toBeNull();
  });

  it("never leaks anything tenant-scoped", async () => {
    const res = await fetch(`${baseUrl}/api/version`);
    const body = (await res.json()) as Record<string, unknown>;
    // A state and one timestamp — never which org, how many files or which bucket (storageBackupHealth.ts).
    expect(Object.keys(body.storageBackup as object).sort()).toEqual(["lastSucceededAt", "state"]);
    // The same two for the database's nightly copy (dbBackupHealth.ts, PH-02) — no bucket, key, size or error.
    expect(Object.keys(body.dbBackup as object).sort()).toEqual(["lastSucceededAt", "state"]);
    // A state, one timestamp, one latency and one platform-wide count (realtimeHealth.ts) — no org, no topic.
    expect(Object.keys(body.realtime as object).sort()).toEqual(["lastProbeAt", "latencyMs", "sendFailures24h", "state"]);
    // A state and three platform-wide device counts (pushHealth.ts) — no org, no person, no endpoint.
    expect(Object.keys(body.webPush as object).sort()).toEqual(["delivered24h", "failing24h", "rejected24h", "state"]);
    // A state, the gateway's commit and one timestamp (gatewayHealth.ts) — no org, no mailbox, no count.
    expect(Object.keys(body.mailGateway as object).sort()).toEqual(["commit", "lastCycleAt", "state"]);
    // A state and, per table that must keep up, its name and state (retentionHealth.ts, DSW-F0) — no org, no count, no time.
    expect(Object.keys(body.retention as object).sort()).toEqual(["state", "tables"]);
    const keys = Object.keys(body).sort();
    expect(keys).toEqual([
      "branch",
      "commit",
      "commitShort",
      // The nightly database copy outside Supabase (PH-02): a state and one timestamp.
      "dbBackup",
      "deploymentId",
      "env",
      // The deployment's own name ("production", "uat", "staging") — the same word for every tenant.
      "environment",
      // The broker-mail gateway's heartbeat (BROKER-MAIL-READER-PLAN §6): running, and which commit.
      "mailGateway",
      "maintenance",
      "ok",
      // The Realtime probe's state (CHA4): is the database's broadcast reaching a subscriber.
      "realtime",
      // Whether a table whose rows must not outlive their window holds one that has (D-DSW75): a state, never whose rows.
      "retention",
      // Lane names and their states (D-RLY3) — what is running, never whose data; the holder is not published.
      "schedulers",
      "schema",
      "service",
      "startedAt",
      // Whether "Confirm it's you" can work (Q-AD41 (b)): "ready", or setting NAMES — never a value.
      "stepUp",
      "storageBackup",
      "version",
      // Whether chat notifications reach phones (CHAT-WEB-PUSH-PLAN D-WP12): a state, never whose devices.
      "webPush",
    ]);
  });

  // That it alone turns `ok` false is `lib/maintenanceHealth.test.ts`'s: here the schema is unknown, so `ok` is false anyway.
  it("says step-up cannot work here by setting name only", async () => {
    const body = (await (await fetch(`${baseUrl}/api/version`)).json()) as { stepUp: string };
    // This app's env has none of the three, so all three are named, in `stepUpMissing`'s order.
    expect(body.stepUp).toBe("missing:SUPABASE_URL,SUPABASE_ANON_KEY,SECRETS_ENCRYPTION_KEY");
    const ready = (await (await fetch(`${baseUrl}/api/version/ready`)).json()) as { stepUp: string };
    expect(ready.stepUp).toBe(body.stepUp);
  });
});

describe("env validation", () => {
  it("rejects an invalid PORT", () => {
    expect(() => loadEnv({ PORT: "-1" } as unknown as NodeJS.ProcessEnv)).toThrow();
  });
});
