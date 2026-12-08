import { describe, expect, it } from "vitest";
import type { RepairsWarning } from "@silvicom/shared";
import type { OpsSwitches } from "../../../modules/ops/index.js";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { detectRepairSignals, type BreakdownSignalInput, type RepairsDetectorDeps } from "./detector.js";
import { repairsDetectorReaders } from "./readers.js";

// RW-R1b (D-RW15): the detectors open or update a unit's ONE breakdown case from the stop lamp and open DVIRs, and
// only when the `repairs` worker is on (`act`) for that truck and the roadrepair module is on. Anything less counts
// what it would have opened and writes nothing.

const ORG = "org-1";
const TRUCK = "veh-1";
const PAIRED_TRUCK = "veh-2";

const switches = (over: Partial<OpsSwitches> = {}): OpsSwitches => ({
  globalDisabled: false, playbookMode: "act", orgCap: null, pilotVehicleIds: [TRUCK, PAIRED_TRUCK], holdoutVehicleIds: [], pilotAll: false, limits: null, ...over,
});
const warning = (over: Partial<RepairsWarning> = {}): RepairsWarning => ({
  id: "w-1", kind: "lamp_stop", subjectKind: "truck", vehicleSamsaraId: "sam-truck-1", trailerSamsaraId: null,
  happenedAt: "2026-12-07T15:00:00.000Z", stillActive: true, detail: { codes: [] }, ...over,
});

function fake(over: { sw?: Partial<OpsSwitches>; roadrepair?: boolean; warnings?: RepairsWarning[]; door?: (i: BreakdownSignalInput) => { created: boolean; recorded: boolean } } = {}) {
  const calls: { reads: string[]; opened: Array<{ orgId: string; policy: string; input: BreakdownSignalInput }> } = { reads: [], opened: [] };
  const deps: RepairsDetectorDeps = {
    readSwitches: async (orgId) => { calls.reads.push(`switches:${orgId}`); return switches(over.sw); },
    roadrepairOn: async (orgId) => { calls.reads.push(`module:${orgId}`); return over.roadrepair ?? true; },
    listActiveWarnings: async (orgId, kinds) => { calls.reads.push(`warnings:${orgId}:${[...kinds].sort().join(",")}`); return over.warnings ?? [warning()]; },
    readUnits: async (orgId) => {
      calls.reads.push(`units:${orgId}`);
      return {
        trucksBySamsaraId: new Map([["sam-truck-1", { id: TRUCK }]]),
        trailersBySamsaraId: new Map([["sam-trailer-1", { id: "trl-1", vehicleId: PAIRED_TRUCK }], ["sam-trailer-lone", { id: "trl-2", vehicleId: null }]]),
      };
    },
    openFromSignal: async (orgId, policy, input) => {
      calls.opened.push({ orgId, policy, input });
      const r = over.door?.(input) ?? { created: true, recorded: true };
      return { id: "bd-1", ...r };
    },
  };
  return { deps, calls };
}

describe("repairs detector (RW-R1b)", () => {
  it("a stop lamp on a truck in the pilot opens its case as policy:repairs, with the warning as the signal", async () => {
    const { deps, calls } = fake({ warnings: [warning({ detail: { codes: [{ module: 0, moduleName: "Engine #1", spn: 520192, fmi: 31, description: null, fmiDescription: null, makerSpecific: true, occurrences: 2 }] } })] });
    const r = await detectRepairSignals(deps, ORG);
    expect(r).toMatchObject({ skipped: null, signals: 1, opened: 1, wouldOpen: 0 });
    expect(calls.opened).toEqual([{
      orgId: ORG,
      policy: "policy:repairs",
      input: {
        unit_kind: "truck", vehicle_id: TRUCK, opened_from: "stop_lamp",
        signal: { source_kind: "samsara_warning", source_id: "w-1", at: "2026-12-07T15:00:00.000Z",
          facts: { codes: [{ module: 0, moduleName: "Engine #1", spn: 520192, fmi: 31, description: null, fmiDescription: null, makerSpecific: true }] } },
      },
    }]);
  });

  it("reads only the stop lamp and open DVIRs, every read for its own org", async () => {
    const { deps, calls } = fake();
    await detectRepairSignals(deps, ORG);
    expect(calls.reads).toEqual([`switches:${ORG}`, `module:${ORG}`, `warnings:${ORG}:dvir_open,lamp_stop`, `units:${ORG}`]);
  });

  it("⚠ a second signal on the unit is counted as an event on its case, a replay as nothing — never a second case", async () => {
    const { deps } = fake({
      warnings: [warning({ id: "w-1" }), warning({ id: "w-2", kind: "dvir_open" }), warning({ id: "w-3", kind: "dvir_open" })],
      door: (i) => (i.signal.source_id === "w-1" ? { created: true, recorded: true } : i.signal.source_id === "w-2" ? { created: false, recorded: true } : { created: false, recorded: false }),
    });
    expect(await detectRepairSignals(deps, ORG)).toMatchObject({ signals: 3, opened: 1, added: 1, unchanged: 1 });
  });

  it("a trailer's DVIR opens the trailer's case, judged on the truck it is paired with", async () => {
    const { deps, calls } = fake({ warnings: [warning({ kind: "dvir_open", subjectKind: "trailer", vehicleSamsaraId: null, trailerSamsaraId: "sam-trailer-1" })] });
    expect(await detectRepairSignals(deps, ORG)).toMatchObject({ opened: 1 });
    expect(calls.opened[0]!.input).toMatchObject({ unit_kind: "trailer", trailer_id: "trl-1", opened_from: "dvir" });
    expect(calls.opened[0]!.input).not.toHaveProperty("vehicle_id");
  });

  it("⚠ a trailer paired with no truck is reached only by the owner's fleet-wide act, never by 'no vehicle'", async () => {
    const lone = [warning({ kind: "dvir_open", subjectKind: "trailer", vehicleSamsaraId: null, trailerSamsaraId: "sam-trailer-lone" })];
    expect(await detectRepairSignals(fake({ warnings: lone }).deps, ORG)).toMatchObject({ opened: 0, wouldOpen: 1 });
    expect(await detectRepairSignals(fake({ warnings: lone, sw: { pilotAll: true } }).deps, ORG)).toMatchObject({ opened: 1 });
  });

  it("⚠ ships off: with no settings row the worker is in Shadow — it counts and writes nothing", async () => {
    const { deps, calls } = fake({ sw: { playbookMode: null } });
    expect(await detectRepairSignals(deps, ORG)).toMatchObject({ skipped: null, signals: 1, opened: 0, wouldOpen: 1 });
    expect(calls.opened).toEqual([]);
  });

  it("⚠ off, the platform kill switch, or the org's cap at off reads no warning at all", async () => {
    for (const sw of [{ playbookMode: "off" as const }, { globalDisabled: true }, { orgCap: "off" as const }]) {
      const { deps, calls } = fake({ sw });
      expect(await detectRepairSignals(deps, ORG)).toMatchObject({ skipped: "off", signals: 0 });
      expect(calls.reads).toEqual([`switches:${ORG}`]);
      expect(calls.opened).toEqual([]);
    }
  });

  it("⚠ the roadrepair module off: nothing is read past the switch and nothing written", async () => {
    const { deps, calls } = fake({ roadrepair: false });
    expect(await detectRepairSignals(deps, ORG)).toMatchObject({ skipped: "roadrepair_off" });
    expect(calls.reads).toEqual([`switches:${ORG}`, `module:${ORG}`]);
    expect(calls.opened).toEqual([]);
  });

  it("a truck outside the pilot, or in the holdout, is watched, not acted on", async () => {
    expect(await detectRepairSignals(fake({ sw: { pilotVehicleIds: [] } }).deps, ORG)).toMatchObject({ opened: 0, wouldOpen: 1 });
    expect(await detectRepairSignals(fake({ sw: { holdoutVehicleIds: [TRUCK], pilotAll: true } }).deps, ORG)).toMatchObject({ opened: 0, wouldOpen: 1 });
  });

  it("a unit the roster does not hold, and an ended or driver warning, open nothing", async () => {
    const { deps, calls } = fake({ warnings: [
      warning({ vehicleSamsaraId: "783-old" }),
      warning({ id: "w-ended", stillActive: false }),
      warning({ id: "w-driver", kind: "dvir_open", subjectKind: "driver" }),
    ] });
    expect(await detectRepairSignals(deps, ORG)).toMatchObject({ signals: 1, unknownUnit: 1, opened: 0 });
    expect(calls.opened).toEqual([]);
  });

  it("no live signal reads no unit", async () => {
    const { deps, calls } = fake({ warnings: [] });
    expect(await detectRepairSignals(deps, ORG)).toMatchObject({ signals: 0 });
    expect(calls.reads).not.toContain(`units:${ORG}`);
  });
});

describe("repairs detector readers (RW-R1b)", () => {
  it("every query the real readers make is scoped to the org", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        samsara_warnings: [{ id: "w-1", source: "lamp", source_key: "k", kind: "lamp_stop", subject_kind: "truck", vehicle_samsara_id: "sam-truck-1",
          trailer_samsara_id: null, driver_samsara_id: null, unit_name: "101", driver_name: null, label: "Red STOP lamp on",
          happened_at: "2026-12-07T15:00:00Z", ended_at: null, still_active: true, samsara_url: null, detail: {}, updated_at: "2026-12-07T15:05:00Z" }],
        vehicles: [{ id: TRUCK, samsara_vehicle_id: "sam-truck-1", unit_number: "101", assigned_driver_id: null }],
        trailers: [],
        drivers: [],
      },
      rpc: { org_module_enabled: true },
    });
    const store = { readSwitches: async (orgId: string, key: string) => { expect([orgId, key]).toEqual([ORG, "repairs"]); return switches(); } };
    const opened: BreakdownSignalInput[] = [];
    const r = await detectRepairSignals({ ...repairsDetectorReaders(rec.client, store), openFromSignal: async (_o, _p, i) => { opened.push(i); return { id: "bd-1", created: true, recorded: true }; } }, ORG);
    expect(r).toMatchObject({ signals: 1, opened: 1 });
    expect(opened[0]).toMatchObject({ vehicle_id: TRUCK, opened_from: "stop_lamp" });
    expect(rec.rpcs()).toEqual([{ fn: "org_module_enabled", args: { p_org: ORG, p_module: "roadrepair" } }]);
    expectOrgScoped(rec, ORG);
  });
});
