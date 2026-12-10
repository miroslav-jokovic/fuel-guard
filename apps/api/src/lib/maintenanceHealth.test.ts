import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * L6 (0360) — the partition maintenance job's state on `GET /api/version`, and its fold into `ok`.
 * The job runs inside Postgres where no gate can see it; if it stops after L7, inserts run off the
 * end of the last partition. These cases pin that a non-healthy state turns `ok` false even when the
 * schema is current, and that the first hour's `pending` does not.
 */
const mocks = vi.hoisted(() => ({
  schema: vi.fn(),
  maintenance: vi.fn(),
  schedulers: vi.fn(),
  storageBackup: vi.fn(),
  dbBackup: vi.fn(),
  realtime: vi.fn(),
  mailGateway: vi.fn(),
  retention: vi.fn(),
}));
vi.mock("./schemaVersion.js", () => ({ getSchemaStatus: mocks.schema }));
vi.mock("./maintenanceHealth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./maintenanceHealth.js")>()),
  getMaintenanceHealth: mocks.maintenance,
}));
// The third input to `ok` (D-RLY3): who holds each scheduler lane. Held, unless a case says otherwise.
vi.mock("./schedulerHealth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./schedulerHealth.js")>()),
  getSchedulerHealth: mocks.schedulers,
}));
// The fourth (storageBackupHealth.ts): the off-provider copy of Storage. `off` unless a case says otherwise.
vi.mock("../modules/org/storageBackupHealth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../modules/org/storageBackupHealth.js")>()),
  getStorageBackupHealth: mocks.storageBackup,
}));
// Beside it (dbBackupHealth.ts, PH-02): the off-provider copy of the DATABASE. `off` unless a case says otherwise.
vi.mock("../modules/org/dbBackupHealth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../modules/org/dbBackupHealth.js")>()),
  getDbBackupHealth: mocks.dbBackup,
}));
// The fifth (modules/messaging/realtimeHealth.ts): the Realtime probe. `pending` unless a case says otherwise.
vi.mock("../modules/messaging/realtimeHealth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../modules/messaging/realtimeHealth.js")>()),
  getRealtimeHealth: mocks.realtime,
}));
// The seventh (modules/broker-mail/gatewayHealth.ts, BROKER-MAIL-READER-PLAN §6): the mail gateway's
// heartbeat. `off` — nobody switched it on — unless a case says otherwise.
vi.mock("../modules/broker-mail/gatewayHealth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../modules/broker-mail/gatewayHealth.js")>()),
  getGatewayHealth: mocks.mailGateway,
}));
// The eighth (modules/org/retentionHealth.ts, DSW-F0): a table whose rows must not outlive their window. `none` —
// no table carries the flag — unless a case says otherwise.
vi.mock("../modules/org/retentionHealth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../modules/org/retentionHealth.js")>()),
  getRetentionHealth: mocks.retention,
}));
const GATEWAY_OFF = { state: "off", commit: null, lastCycleAt: null };
const RETENTION_NONE = { state: "none", tables: [] };
const BACKUP_OFF = { state: "off", lastSucceededAt: null };
const REALTIME_PENDING = { state: "pending", lastProbeAt: null, latencyMs: null, sendFailures24h: null };
const LANES_HELD = [
  { lane: "egress", state: "held", secondsSinceRenewal: 4 },
  { lane: "general", state: "held", secondsSinceRenewal: 9 },
];

const { toMaintenanceHealth, maintenanceHealthy } = await import("./maintenanceHealth.js");
const { createApp } = await import("../app.js");
const { loadEnv } = await import("../env.js");
const { closeTestServer } = await import("../testing/httpServer.js");

const CURRENT = { expected: "0360", applied: "0360", state: "current", drift: false };
/**
 * A deploy whose "Confirm it's you" can work: the sixth input to `ok` (Q-AD41 (b), 2026-11-06, `stepUpMissing` in
 * envAuth.ts). Every healthy case needs it, as a real healthy deploy does; the last describe drops one.
 */
const HEALTHY_ENV = {
  NODE_ENV: "test", VITE_API_URL: "https://api.example.test",
  SUPABASE_URL: "https://p.supabase.co", SUPABASE_ANON_KEY: "anon", SECRETS_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64"),
};
const health = (state: string) => ({ state, lastSucceededAt: null, partitionedTables: 0 });

describe("toMaintenanceHealth", () => {
  it("maps the function's jsonb onto the published shape", () => {
    expect(
      toMaintenanceHealth({ state: "ok", last_succeeded_at: "2026-09-23T00:07:01Z", partitioned_tables: 0 }),
    ).toEqual({ state: "ok", lastSucceededAt: "2026-09-23T00:07:01Z", partitionedTables: 0 });
  });

  it("keeps a null partitioned_tables null rather than a vacuous 0", () => {
    expect(toMaintenanceHealth({ state: "missing", partitioned_tables: null }).partitionedTables).toBeNull();
  });

  it("reads a numeric string as a number", () => {
    expect(toMaintenanceHealth({ state: "ok", partitioned_tables: "2" }).partitionedTables).toBe(2);
  });

  it("reports an unreadable or unrecognised reading as unknown", () => {
    expect(toMaintenanceHealth(null).state).toBe("unknown");
    expect(toMaintenanceHealth({ state: "fine" }).state).toBe("unknown");
  });
});

describe("maintenanceHealthy", () => {
  it("accepts ok and the first hour's pending, and nothing else", () => {
    const verdicts = ["ok", "pending", "stale", "failing", "inactive", "missing", "unknown"].map((s) => [
      s,
      maintenanceHealthy(s as never),
    ]);
    expect(Object.fromEntries(verdicts)).toEqual({
      ok: true,
      pending: true,
      stale: false,
      failing: false,
      inactive: false,
      missing: false,
      unknown: false,
    });
  });
});

describe("GET /api/version folds maintenance into ok", () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    const app = createApp(loadEnv({ ...HEALTHY_ENV } as NodeJS.ProcessEnv));
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        resolve();
      });
    });
  });
  afterAll(async () => closeTestServer(server));
  beforeEach(() => {
    mocks.schema.mockResolvedValue(CURRENT);
    mocks.schedulers.mockResolvedValue(LANES_HELD);
    mocks.storageBackup.mockResolvedValue(BACKUP_OFF);
    mocks.dbBackup.mockResolvedValue(BACKUP_OFF);
    mocks.realtime.mockResolvedValue(REALTIME_PENDING);
    mocks.mailGateway.mockResolvedValue(GATEWAY_OFF);
    mocks.retention.mockResolvedValue(RETENTION_NONE);
  });

  const read = async () => (await (await fetch(`${baseUrl}/api/version`)).json()) as {
    ok: boolean;
    maintenance: { state: string };
  };

  it("is ok when the schema is current and maintenance is ok", async () => {
    mocks.maintenance.mockResolvedValue(health("ok"));
    const body = await read();
    expect(body.ok).toBe(true);
    expect(body.maintenance.state).toBe("ok");
  });

  it("is ok during the first hour's pending", async () => {
    mocks.maintenance.mockResolvedValue(health("pending"));
    expect((await read()).ok).toBe(true);
  });

  it("is NOT ok when maintenance has gone stale, even with a current schema", async () => {
    mocks.maintenance.mockResolvedValue(health("stale"));
    expect((await read()).ok).toBe(false);
  });

  it("is NOT ok when the maintenance job is missing", async () => {
    mocks.maintenance.mockResolvedValue(health("missing"));
    expect((await read()).ok).toBe(false);
  });

  it("is NOT ok when a scheduler lane has had no holder for two minutes — the background work stopped (D-RLY3)", async () => {
    mocks.maintenance.mockResolvedValue(health("ok"));
    mocks.schedulers.mockResolvedValue([LANES_HELD[0], { lane: "general", state: "stale", secondsSinceRenewal: 300 }]);
    const body = (await (await fetch(`${baseUrl}/api/version`)).json()) as { ok: boolean; schedulers: { lane: string; state: string }[] };
    expect(body.ok).toBe(false);
    expect(body.schedulers.find((l) => l.lane === "general")!.state).toBe("stale");
  });

  it("is NOT ok when the nightly copy of uploaded files is failing, and stays ok while it is off", async () => {
    mocks.maintenance.mockResolvedValue(health("ok"));
    expect((await read()).ok).toBe(true);
    mocks.storageBackup.mockResolvedValue({ state: "failing", lastSucceededAt: "2026-10-19T09:00:00Z" });
    const body = (await (await fetch(`${baseUrl}/api/version`)).json()) as { ok: boolean; storageBackup: { state: string } };
    expect(body.ok).toBe(false);
    expect(body.storageBackup.state).toBe("failing");
  });

  it("is NOT ok when the nightly database copy failed or went stale, and stays ok while it is off, pending or ok", async () => {
    mocks.maintenance.mockResolvedValue(health("ok"));
    for (const [state, ok] of [["off", true], ["pending", true], ["ok", true], ["failing", false], ["stale", false], ["unknown", false]] as const) {
      mocks.dbBackup.mockResolvedValue({ state, lastSucceededAt: null });
      const body = (await (await fetch(`${baseUrl}/api/version`)).json()) as { ok: boolean; dbBackup: { state: string } };
      expect([state, body.ok, body.dbBackup.state]).toEqual([state, ok, state]);
      const ready = await (await fetch(`${baseUrl}/api/version/ready`)).json() as { dbBackup: string };
      expect(ready.dbBackup).toBe(state);
    }
  });

  it("is NOT ok when a table that must keep up holds a row past its window, or cannot be read (DSW-F0)", async () => {
    mocks.maintenance.mockResolvedValue(health("ok"));
    for (const [state, ok] of [["none", true], ["ok", true], ["behind", false], ["unknown", false]] as const) {
      mocks.retention.mockResolvedValue({ state, tables: [] });
      const body = (await (await fetch(`${baseUrl}/api/version`)).json()) as { ok: boolean; retention: { state: string } };
      expect([state, body.ok, body.retention.state]).toEqual([state, ok, state]);
      const ready = (await (await fetch(`${baseUrl}/api/version/ready`)).json()) as { retention: string };
      expect(ready.retention).toBe(state);
    }
  });

  it("is NOT ok when the mail gateway's heartbeat stopped or the canary switched it off, and stays ok while it is off or running", async () => {
    mocks.maintenance.mockResolvedValue(health("ok"));
    for (const [state, ok] of [["off", true], ["ok", true], ["stale", false], ["stopped", false], ["unknown", false]] as const) {
      mocks.mailGateway.mockResolvedValue({ state, commit: "abc1234", lastCycleAt: null });
      const body = (await (await fetch(`${baseUrl}/api/version`)).json()) as { ok: boolean; mailGateway: { state: string } };
      expect([state, body.ok]).toEqual([state, ok]);
      expect(body.mailGateway.state).toBe(state);
    }
  });

  it("is NOT ok when the Realtime probe's broadcast did not arrive or the probe stopped, and stays ok while degraded (CHA4)", async () => {
    mocks.maintenance.mockResolvedValue(health("ok"));
    const probe = (state: string) => ({ state, lastProbeAt: "2026-10-24T10:00:00Z", latencyMs: state === "failing" ? null : 120, sendFailures24h: 3 });
    mocks.realtime.mockResolvedValue(probe("degraded"));
    expect((await read()).ok).toBe(true);
    for (const state of ["failing", "stale", "unknown"]) {
      mocks.realtime.mockResolvedValue(probe(state));
      const body = (await (await fetch(`${baseUrl}/api/version`)).json()) as { ok: boolean; realtime: { state: string } };
      expect(body.ok).toBe(false);
      expect(body.realtime.state).toBe(state);
    }
  });

  it("stays ok through a deploy's hand-over", async () => {
    mocks.maintenance.mockResolvedValue(health("ok"));
    mocks.schedulers.mockResolvedValue([LANES_HELD[0], { lane: "general", state: "handover", secondsSinceRenewal: 70 }]);
    expect((await read()).ok).toBe(true);
  });
});

describe("GET /api/version/ready — the same verdict as a status code, for an external monitor (D-RLY5)", () => {
  let server: Server;
  let baseUrl = "";
  beforeAll(async () => {
    const app = createApp(loadEnv({ ...HEALTHY_ENV } as NodeJS.ProcessEnv));
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        resolve();
      });
    });
  });
  afterAll(async () => closeTestServer(server));
  beforeEach(() => {
    mocks.schema.mockResolvedValue(CURRENT);
    mocks.maintenance.mockResolvedValue(health("ok"));
    mocks.schedulers.mockResolvedValue(LANES_HELD);
    mocks.storageBackup.mockResolvedValue(BACKUP_OFF);
    mocks.realtime.mockResolvedValue(REALTIME_PENDING);
    mocks.mailGateway.mockResolvedValue(GATEWAY_OFF);
    mocks.retention.mockResolvedValue(RETENTION_NONE);
  });

  it("answers 200 and names every input when everything is healthy", async () => {
    const res = await fetch(`${baseUrl}/api/version/ready`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toMatchObject({ ok: true, maintenance: "ok", schedulers: { egress: "held", general: "held" }, stepUp: "ready" });
  });

  it("answers 503 when any input is unhealthy, and says which", async () => {
    mocks.schedulers.mockResolvedValue([LANES_HELD[0], { lane: "general", state: "missing", secondsSinceRenewal: null }]);
    const res = await fetch(`${baseUrl}/api/version/ready`);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ ok: false, schedulers: { general: "missing" } });
    mocks.schedulers.mockResolvedValue(LANES_HELD);
    mocks.maintenance.mockResolvedValue(health("failing"));
    expect((await fetch(`${baseUrl}/api/version/ready`)).status).toBe(503);
    mocks.maintenance.mockResolvedValue(health("ok"));
    mocks.storageBackup.mockResolvedValue({ state: "stale", lastSucceededAt: null });
    const stale = await fetch(`${baseUrl}/api/version/ready`);
    expect(stale.status).toBe(503);
    expect(await stale.json()).toMatchObject({ ok: false, storageBackup: "stale" });
  });
});

describe("GET /api/version folds step-up readiness into ok (Q-AD41 (b))", () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    // Every other input healthy; only the anon key the password grant needs is missing — staging, 2026-11-06.
    const { SUPABASE_ANON_KEY: _missing, ...withoutAnonKey } = HEALTHY_ENV;
    const app = createApp(loadEnv(withoutAnonKey as NodeJS.ProcessEnv));
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        resolve();
      });
    });
  });
  afterAll(async () => closeTestServer(server));
  beforeEach(() => {
    mocks.schema.mockResolvedValue(CURRENT);
    mocks.maintenance.mockResolvedValue(health("ok"));
    mocks.schedulers.mockResolvedValue(LANES_HELD);
    mocks.storageBackup.mockResolvedValue(BACKUP_OFF);
    mocks.realtime.mockResolvedValue(REALTIME_PENDING);
    mocks.mailGateway.mockResolvedValue(GATEWAY_OFF);
    mocks.retention.mockResolvedValue(RETENTION_NONE);
  });

  it("is NOT ok when step-up cannot work, names the setting, and /ready answers 503", async () => {
    const body = (await (await fetch(`${baseUrl}/api/version`)).json()) as { ok: boolean; stepUp: string };
    expect(body).toMatchObject({ ok: false, stepUp: "missing:SUPABASE_ANON_KEY" });
    const ready = await fetch(`${baseUrl}/api/version/ready`);
    expect(ready.status).toBe(503);
    expect(await ready.json()).toMatchObject({ ok: false, stepUp: "missing:SUPABASE_ANON_KEY" });
  });
});
