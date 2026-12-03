import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FOLLOW_UP_CATEGORIES, operationsOverviewSchema, type AuthContext, type OpsSourceFreshness, type SamsaraFeedPulse } from "@silvicom/shared";
import { createApp } from "../../../app.js";
import { loadEnv } from "../../../env.js";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery } from "../../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../../testing/httpServer.js";
import { readOperationsOverview, type OperationsOverviewDeps } from "./overview.js";

/**
 * `GET /api/operations/overview` (ORC-R2, D-ORC28): each check's mode and day from ops, the open cases' colours from
 * the desk, the feeds the checks read with the engine's breaker — every read org-scoped, behind the Operations screen.
 */
const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const NOW = new Date("2026-12-03T15:00:00Z"); // 09:00 in Chicago
const env = loadEnv({ NODE_ENV: "test", SECRETS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") } as NodeJS.ProcessEnv);

const holder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => holder.client }));

const pulse = (id: SamsaraFeedPulse["id"], state: SamsaraFeedPulse["state"], ageMinutes: number): SamsaraFeedPulse => ({
  id, label: `Feed ${id}`, state, ageMinutes, targetMinutes: 60, targetSource: "ruling", needsAttention: state !== "fresh", lead: `Feed ${id} is ${state}.`,
});
const fresh = (source: string, ageMinutes: number): OpsSourceFreshness => ({
  source: source as OpsSourceFreshness["source"], label: source, lastSuccessAt: new Date(NOW.getTime() - ageMinutes * 60_000).toISOString(), targetMs: 3_600_000,
});

const deps: OperationsOverviewDeps = {
  contracts: () => [
    { key: "idling", version: 2, label: "Idling", caseCategory: "idling", facts: [{ key: "idle", maxAgeMs: 1, source: "samsara_idle" }, { key: "where", maxAgeMs: 1, source: "samsara_positions" }, { key: "w2", maxAgeMs: 1, source: "samsara_positions" }] },
  ] as unknown as ReturnType<OperationsOverviewDeps["contracts"]>,
  connectors: async () => [
    { pulse: pulse("positions", "late", 300), freshness: fresh("samsara_positions", 300) },
    { pulse: pulse("idle", "fresh", 5), freshness: fresh("samsara_idle", 5) },
    { pulse: pulse("ifta", "fresh", 5), freshness: fresh("samsara_ifta", 5) }, // no check reads it
  ],
};

const counts = (q: RecordedQuery) => ({ data: null, count: q.table === "ops_playbook_steps" ? 4 : 1 });
function world() {
  return createSupabaseRecorder({
    tables: {
      organizations: [{ operating_hours: { timezone: "America/Chicago" } }],
      ops_global_switch: [{ disabled: false, reason: null }],
      ops_playbook_settings: [{ playbook_key: "idling", mode: "watch", pilot_vehicle_ids: [], holdout_vehicle_ids: [], pilot_all: false }],
      ops_playbook_runs: counts,
      ops_playbook_steps: counts,
      ops_promotions: [],
      follow_ups: [],
    },
  });
}

describe("readOperationsOverview", () => {
  it("joins each loaded check to its figures, and lists only the feeds a check reads, with the engine's breaker", async () => {
    const rec = world();
    const out = operationsOverviewSchema.parse(await readOperationsOverview(rec.client, deps, ORG, NOW));
    expect(out.day).toBe("2026-12-03");
    expect(out.playbooks).toEqual([
      expect.objectContaining({ key: "idling", label: "Idling", mode: "watch", today: { runs: 1, wouldAct: 4, acted: 4, held: 1 }, awaitingConfirm: 1, sources: ["samsara_idle", "samsara_positions"] }),
    ]);
    expect(out.connectors.map((c) => [c.source, c.state, c.breakerOpen, c.readBy])).toEqual([
      ["samsara_positions", "late", true, ["idling"]], // 5 hours old against a 1-hour bound: runs reading it hold
      ["samsara_idle", "fresh", false, ["idling"]],
    ]);
    expect(out.cases.map((c) => c.category)).toEqual([...FOLLOW_UP_CATEGORIES]);
  });

  it("counts today from the carrier's midnight, not UTC's", async () => {
    const rec = world();
    await readOperationsOverview(rec.client, deps, ORG, NOW);
    const started = rec.forTable("ops_playbook_runs").find((q) => q.ops.some((o) => o.method === "gte" && o.args[0] === "created_at"))!;
    expect(started.ops.find((o) => o.method === "gte")!.args[1]).toBe("2026-12-03T06:00:00.000Z");
  });

  it("every read names the caller's org (the global switch is the platform's, 0700)", async () => {
    const rec = world();
    await readOperationsOverview(rec.client, deps, ORG, NOW);
    expectOrgScoped(rec, ORG, { exempt: ["ops_global_switch"] });
  });
});

describe("GET /api/operations/overview — behind the Operations screen", () => {
  let server: Server;
  let baseUrl = "";
  beforeAll(async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const app = createApp(env);
    app.locals.verifyToken = async (role: string): Promise<AuthContext> => ({ userId: `u-${role}`, email: `${role}@x.test`, orgId: ORG, role: role as AuthContext["role"] });
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        resolve();
      });
    });
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await closeTestServer(server);
  });

  it("refuses a dispatcher, whose role the screen does not start on (Q-ORC7)", async () => {
    holder.client = world().client;
    const res = await fetch(`${baseUrl}/api/operations/overview`, { headers: { Authorization: "Bearer dispatcher" } });
    expect(res.status).toBe(403);
  });
});
