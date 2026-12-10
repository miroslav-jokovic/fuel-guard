import { describe, expect, it } from "vitest";
import { loadEnv } from "../../../env.js";
import type { OpsRunRow, OpsStore } from "../../../modules/ops/index.js";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { repairsRuntimeFor, startRepairsRunsForOrg } from "./readers.js";

// R#11 (audit 2026-12-09): the real wiring MAIN adds to the runner — `repairsRuntimeFor` and `startRepairsRunsForOrg`
// — on the recorder, so every query it makes is the org's own (the API reads with the service role, which bypasses
// RLS). `repairsGatherReaders` has its own recorder test in gather.test.ts.
// `orgModuleSet` caches per org, so each test names its own org.
const CASE = "33333333-4444-4555-8666-777777777777";
const TRUCK = "22222222-3333-4444-8555-666666666666";
const env = loadEnv({ NODE_ENV: "test" } as NodeJS.ProcessEnv);

const breakdown = (orgId: string, over: Record<string, unknown> = {}) => ({
  id: CASE, org_id: orgId, unit_kind: "truck", vehicle_id: TRUCK, trailer_id: null, status: "open", opened_from: "stop_lamp",
  opened_by_policy: "policy:repairs", problem_chips: [], problem_note: null, can_move: null, loaded: null, hazmat: null,
  reefer_running: null, origin_lat: null, origin_lng: null, origin_source: null, origin_at: null, chosen_shop_id: null,
  fleetpal_work_order_id: null, close_reason: null, closed_at: null, version: 2, created_at: "2026-12-10T10:00:00Z",
  updated_at: "2026-12-10T10:05:00Z", ...over,
});

function store(started: unknown[]): OpsStore {
  return {
    readSwitches: async () => ({ globalDisabled: false, playbookMode: null, orgCap: null, pilotVehicleIds: [], holdoutVehicleIds: [], pilotAll: false, limits: null }),
    runsForSources: async () => [],
    startRun: async (r: unknown) => { started.push(r); return { runId: "run-1", created: true }; },
  } as unknown as OpsStore;
}

describe("repairs wiring on the real readers (R#11)", () => {
  it("the runtime's gather reads the case and its unit's Samsara id, every query the org's", async () => {
    const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-000000000001";
    const rec = createSupabaseRecorder({
      tables: {
        breakdowns: [breakdown(ORG)],
        breakdown_events: [],
        vehicles: [{ id: TRUCK, samsara_vehicle_id: "sam-1", unit_number: "101" }],
      },
    });
    const rt = repairsRuntimeFor(rec.client, env);
    expect(rt.worker).toBeUndefined(); // D-RW13: no worker until the labelled replay's recordings exist
    const read = await rt.gather(ORG, { id: "run-1", subject_id: CASE } as OpsRunRow, new Date("2026-12-10T11:00:00Z"));
    expect(read.facts.case).toMatchObject({ found: true, status: "open", unitKind: "truck" });
    expect(read.facts.desk).toEqual({ kind: "truck", samsaraId: "sam-1", name: "Truck 101" });
    expectOrgScoped(rec, ORG);
  });

  it("⚠ the run starter reads nothing past the module switch while roadrepair is off", async () => {
    const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-000000000002";
    const rec = createSupabaseRecorder({ tables: { breakdowns: [breakdown(ORG)] }, rpc: { org_module_enabled: false } });
    const started: unknown[] = [];
    expect(await startRepairsRunsForOrg(rec.client, store(started), ORG)).toEqual({ started: 0 });
    expect(rec.forTable("breakdowns")).toHaveLength(0);
    expect(started).toEqual([]);
  });

  it("with roadrepair on, it starts one run per open case version, from an org-scoped read", async () => {
    const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-000000000003";
    const rec = createSupabaseRecorder({ tables: { breakdowns: [breakdown(ORG)] }, rpc: { org_module_enabled: true } });
    const started: Array<Record<string, unknown>> = [];
    expect(await startRepairsRunsForOrg(rec.client, store(started), ORG)).toEqual({ started: 1 });
    expect(started[0]).toMatchObject({ orgId: ORG, playbookKey: "repairs", subjectId: CASE, vehicleId: TRUCK });
    expectOrgScoped(rec, ORG);
  });
});
