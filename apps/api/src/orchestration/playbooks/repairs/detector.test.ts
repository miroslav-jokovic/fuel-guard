import { describe, expect, it } from "vitest";
import type { RepairsWarning } from "@silvicom/shared";
import type { OpsSwitches } from "../../../modules/ops/index.js";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { detectRepairSignals, freshRepairsKinds, type BreakdownSignalInput, type RepairsDetectorDeps } from "./detector.js";
import { repairsDetectorReaders } from "./readers.js";
import { testEnv } from "../../../testing/testEnv.js";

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

function fake(over: { sw?: Partial<OpsSwitches>; roadrepair?: boolean; warnings?: RepairsWarning[]; hauling?: Map<string, string>; door?: (i: BreakdownSignalInput) => { created: boolean; recorded: boolean }; labels?: () => Promise<Map<string, string>>; recent?: RepairsDetectorDeps["readRecentRepair"]; links?: unknown[][] } = {}) {
  const calls: { reads: string[]; opened: Array<{ orgId: string; policy: string; input: BreakdownSignalInput }> } = { reads: [], opened: [] };
  const deps: RepairsDetectorDeps = {
    readSwitches: async (orgId) => { calls.reads.push(`switches:${orgId}`); return switches(over.sw); },
    roadrepairOn: async (orgId) => { calls.reads.push(`module:${orgId}`); return over.roadrepair ?? true; },
    listActiveWarnings: async (orgId, kinds) => { calls.reads.push(`warnings:${orgId}:${[...kinds].sort().join(",")}`); return over.warnings ?? [warning()]; },
    readUnits: async (orgId) => {
      calls.reads.push(`units:${orgId}`);
      return {
        trucksBySamsaraId: new Map([["sam-truck-1", { id: TRUCK }]]),
        trailersBySamsaraId: new Map([["sam-trailer-1", { id: "trl-1" }], ["sam-trailer-lone", { id: "trl-2" }]]),
      };
    },
    readHaulingTrucks: async (orgId) => { calls.reads.push(`hauling:${orgId}`); return over.hauling ?? new Map([["trl-1", PAIRED_TRUCK]]); },
    openFromSignal: async (orgId, policy, input) => {
      calls.opened.push({ orgId, policy, input });
      const r = over.door?.(input) ?? { created: true, recorded: true };
      return { id: "bd-1", ...r };
    },
    // RW-R5 slice 3: no labels read, no recent repair — repeats are their own tests below.
    readDefectTypeLabels: over.labels ?? (async () => new Map()),
    readRecentRepair: over.recent ?? (async () => null),
    linkRepeat: async (...a) => (over.links?.push(a), { id: "bd-1", linked: true }),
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
          facts: { codes: [{ module: 0, moduleName: "Engine #1", spn: 520192, fmi: 31, description: null, fmiDescription: null, makerSpecific: true }], vmrsSystems: ["045"] } },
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

  it("a trailer's DVIR opens the trailer's case, judged on the truck hauling it", async () => {
    const { deps, calls } = fake({ warnings: [warning({ kind: "dvir_open", subjectKind: "trailer", vehicleSamsaraId: null, trailerSamsaraId: "sam-trailer-1" })] });
    expect(await detectRepairSignals(deps, ORG)).toMatchObject({ opened: 1 });
    expect(calls.opened[0]!.input).toMatchObject({ unit_kind: "trailer", trailer_id: "trl-1", opened_from: "dvir" });
    expect(calls.opened[0]!.input).not.toHaveProperty("vehicle_id");
  });

  it("⚠ R#4: a trailer is judged on its HAULING truck (the loads' pairing), never another truck the GPS pairs it with", async () => {
    const dvir = [warning({ kind: "dvir_open", subjectKind: "trailer", vehicleSamsaraId: null, trailerSamsaraId: "sam-trailer-1" })];
    // Hauled by a truck outside the pilot: counted, not opened — even though PAIRED_TRUCK is in the pilot.
    expect(await detectRepairSignals(fake({ warnings: dvir, hauling: new Map([["trl-1", "veh-outside"]]) }).deps, ORG)).toMatchObject({ opened: 0, wouldOpen: 1 });
    // A holdout hauling truck keeps it out too.
    expect(await detectRepairSignals(fake({ warnings: dvir, sw: { holdoutVehicleIds: [PAIRED_TRUCK] } }).deps, ORG)).toMatchObject({ opened: 0, wouldOpen: 1 });
  });

  it("the loads are read once per pass, and only when a trailer signal is there to judge", async () => {
    const trucks = fake();
    await detectRepairSignals(trucks.deps, ORG);
    expect(trucks.calls.reads.filter((r) => r.startsWith("hauling"))).toEqual([]);
    const two = [warning({ id: "a", kind: "dvir_open", subjectKind: "trailer", vehicleSamsaraId: null, trailerSamsaraId: "sam-trailer-1" }),
      warning({ id: "b", kind: "dvir_open", subjectKind: "trailer", vehicleSamsaraId: null, trailerSamsaraId: "sam-trailer-lone" })];
    const trailers = fake({ warnings: two });
    await detectRepairSignals(trailers.deps, ORG);
    expect(trailers.calls.reads.filter((r) => r.startsWith("hauling"))).toEqual([`hauling:${ORG}`]);
  });

  it("⚠ a trailer no truck hauls is reached only by the owner's fleet-wide act, never by 'no vehicle'", async () => {
    const lone = [warning({ kind: "dvir_open", subjectKind: "trailer", vehicleSamsaraId: null, trailerSamsaraId: "sam-trailer-lone" })];
    expect(await detectRepairSignals(fake({ warnings: lone }).deps, ORG)).toMatchObject({ opened: 0, wouldOpen: 1 });
    expect(await detectRepairSignals(fake({ warnings: lone, sw: { pilotAll: true } }).deps, ORG)).toMatchObject({ opened: 1 });
  });

  it("⚠ R#7: a kind whose source this pass did not collect cleanly is not read — a stale 'active' lamp opens nothing", async () => {
    const { deps, calls } = fake({ warnings: [warning({ kind: "dvir_open" })] });
    const r = await detectRepairSignals(deps, ORG, new Set(["dvir"]));
    expect(r).toMatchObject({ skipped: null, staleKinds: ["lamp_stop"], opened: 1 });
    expect(calls.reads).toContain(`warnings:${ORG}:dvir_open`);
  });

  it("⚠ R#7: with neither lamps nor DVIRs collected this pass it reads no warning and says samsara_stale", async () => {
    const { deps, calls } = fake();
    expect(await detectRepairSignals(deps, ORG, new Set(["alert", "safety"]))).toMatchObject({ skipped: "samsara_stale", staleKinds: ["lamp_stop", "dvir_open"], signals: 0 });
    expect(calls.reads.some((r) => r.startsWith("warnings"))).toBe(false);
    expect(calls.opened).toEqual([]);
  });

  it("R#7: a kind's source is the desk's own rule catalogue (lamp_stop → lamp, dvir_open → dvir), not a second list", () => {
    expect(freshRepairsKinds(new Set(["lamp"]))).toEqual({ fresh: ["lamp_stop"], stale: ["dvir_open"] });
    expect(freshRepairsKinds(undefined)).toEqual({ fresh: ["lamp_stop", "dvir_open"], stale: [] });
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

// RW-R1d: the real readers and roadrepair's real door (`openBreakdownAsPolicy`, D-RW39) against the recorder, one
// test per source. What the database does with the call (open, event, or nothing on a closed case's source) is
// 0740's and 0746's matrices; what these pin is that each source reaches the door with the right unit, origin and
// replay key, under policy:repairs, and that every read and the RPC are the org's own.
const TRAILER = "trl-1";
const stored = (over: Record<string, unknown>) => ({
  id: "w-1", source: "lamp", source_key: "k", kind: "lamp_stop", subject_kind: "truck", vehicle_samsara_id: "sam-truck-1",
  trailer_samsara_id: null, driver_samsara_id: null, unit_name: "101", driver_name: null, label: "Red STOP lamp on",
  happened_at: "2026-12-07T15:00:00Z", ended_at: null, still_active: true, samsara_url: null, detail: {}, updated_at: "2026-12-07T15:05:00Z",
  ...over,
});
function recorded(warnings: Record<string, unknown>[], door: unknown = { id: "bd-1", created: true, recorded: true }) {
  const rec = createSupabaseRecorder({
    tables: {
      samsara_warnings: warnings,
      vehicles: [
        { id: TRUCK, samsara_vehicle_id: "sam-truck-1", unit_number: "101", assigned_driver_id: null },
        { id: PAIRED_TRUCK, samsara_vehicle_id: "sam-truck-2", unit_number: "102", assigned_driver_id: null },
      ],
      // The GPS pairing names TRUCK; the load names PAIRED_TRUCK. R#4: the load wins.
      trailers: [{ id: TRAILER, samsara_asset_id: "sam-trailer-1", unit_number: "T-1", assigned_vehicle_id: TRUCK }],
      loads: [{ id: "l-1", vehicle_id: PAIRED_TRUCK, trailer_id: TRAILER, ref: "301", status: "in_transit", source: "tms" }],
      drivers: [],
    },
    rpc: { org_module_enabled: true, open_breakdown_as_policy: door },
  });
  const store = { readSwitches: async (orgId: string, key: string) => { expect([orgId, key]).toEqual([ORG, "repairs_cases"]); return switches(); } };
  return { rec, deps: repairsDetectorReaders(rec.client, store, testEnv()) };
}
const doorCalls = (rec: ReturnType<typeof createSupabaseRecorder>) => rec.rpcs().filter((c) => c.fn === "open_breakdown_as_policy");

describe("repairs detector, real readers and door (RW-R1d)", () => {
  it("a stop lamp reaches the door as the truck's stop_lamp signal, keyed by its warning row, and every query is the org's", async () => {
    const codes = [{ module: 0, moduleName: "Engine #1", spn: 520192, fmi: 31, description: null, fmiDescription: null, makerSpecific: true, occurrences: 2 }];
    const { rec, deps } = recorded([stored({ detail: { codes } })]);
    expect(await detectRepairSignals(deps, ORG)).toMatchObject({ signals: 1, opened: 1, refused: 0 });
    expect(doorCalls(rec)).toEqual([{ fn: "open_breakdown_as_policy", args: {
      p_org: ORG, p_policy: "policy:repairs",
      p_input: { unit_kind: "truck", vehicle_id: TRUCK, opened_from: "stop_lamp",
        signal: { source_kind: "samsara_warning", source_id: "w-1", at: "2026-12-07T15:00:00.000Z",
          facts: { codes: [{ module: 0, moduleName: "Engine #1", spn: 520192, fmi: 31, description: null, fmiDescription: null, makerSpecific: true }], vmrsSystems: ["045"] } } },
    } }]);
    expect(rec.rpcs().map((c) => c.fn)).toEqual(["org_module_enabled", "open_breakdown_as_policy"]);
    expectOrgScoped(rec, ORG);
  });

  it("a truck's open DVIR defect reaches the door as the truck's dvir signal", async () => {
    const { rec, deps } = recorded([stored({ id: "w-d1", source: "dvir", kind: "dvir_open", label: "Air leak" })]);
    expect(await detectRepairSignals(deps, ORG)).toMatchObject({ signals: 1, opened: 1 });
    expect(doorCalls(rec)[0]!.args).toMatchObject({ p_org: ORG, p_policy: "policy:repairs",
      p_input: { unit_kind: "truck", vehicle_id: TRUCK, opened_from: "dvir", signal: { source_kind: "samsara_warning", source_id: "w-d1", facts: {} } } });
    expectOrgScoped(rec, ORG);
  });

  it("a trailer's open DVIR defect reaches the door as the trailer's, with no truck named, judged on the load's truck", async () => {
    const { rec, deps } = recorded([stored({ id: "w-d2", source: "dvir", kind: "dvir_open", subject_kind: "trailer", vehicle_samsara_id: null, trailer_samsara_id: "sam-trailer-1" })]);
    expect(await detectRepairSignals(deps, ORG)).toMatchObject({ signals: 1, opened: 1 });
    expect(rec.forTable("loads")).toHaveLength(1);
    const input = (doorCalls(rec)[0]!.args as { p_input: Record<string, unknown> }).p_input;
    expect(input).toMatchObject({ unit_kind: "trailer", trailer_id: TRAILER, opened_from: "dvir", signal: { source_id: "w-d2" } });
    expect(input).not.toHaveProperty("vehicle_id");
    expectOrgScoped(rec, ORG);
  });

  it("⚠ the door's answer for a source already on a case — open, or closed by a person (0746) — is counted unchanged, nothing more", async () => {
    const { deps } = recorded([stored({})], { id: "bd-closed", created: false, recorded: false });
    expect(await detectRepairSignals(deps, ORG)).toMatchObject({ signals: 1, opened: 0, added: 0, unchanged: 1 });
  });

  it("⚠ a refusal for one signal (BD001: the unit left the org) is counted and the other signals still reach the door", async () => {
    let n = 0;
    // The door answers BD001 for the first signal and opens a case for the second, in call order.
    const rec2 = createSupabaseRecorder({
      tables: { samsara_warnings: [stored({ id: "w-1" }), stored({ id: "w-d1", source: "dvir", kind: "dvir_open" })],
        vehicles: [{ id: TRUCK, samsara_vehicle_id: "sam-truck-1", unit_number: "101", assigned_driver_id: null }], trailers: [], drivers: [] },
      rpc: (fn) => fn === "org_module_enabled" ? true
        : (n++ === 0 ? { error: { code: "BD001", message: "not_found" } } : { id: "bd-1", created: true, recorded: true }),
    });
    const real = repairsDetectorReaders(rec2.client, { readSwitches: async () => switches() }, testEnv());
    expect(await detectRepairSignals(real, ORG)).toMatchObject({ signals: 2, refused: 1, opened: 1 });
    expect(doorCalls(rec2)).toHaveLength(2);
  });

  it("a fault from the door (not a SQLSTATE refusal) throws — the warning desk logs it and its pass goes on", async () => {
    const rec = createSupabaseRecorder({
      tables: { samsara_warnings: [stored({})], vehicles: [{ id: TRUCK, samsara_vehicle_id: "sam-truck-1", unit_number: "101", assigned_driver_id: null }], trailers: [], drivers: [] },
      rpc: (fn) => (fn === "org_module_enabled" ? true : { error: { code: "57014", message: "statement timeout" } }),
    });
    await expect(detectRepairSignals(repairsDetectorReaders(rec.client, { readSwitches: async () => switches() }, testEnv()), ORG)).rejects.toThrow(/statement timeout/);
  });
});

describe("RW-R5 slice 3 — a new case names the repair it repeats (D-RW81)", () => {
  const dvir = (typeId: string | null) => warning({ id: "w-d", kind: "dvir_open", label: "Brakes soft", detail: typeId ? { defectTypeId: typeId } : {} });
  const recentBrakes = async () => ({ id: "bd-old", events: [{ kind: "opened" as const, payload: { signal: { facts: { vmrsSystems: ["013"] } } } }] });

  it("a DVIR records its type label's VMRS system, and a new case on a unit with a recent brake repair links on 013", async () => {
    const links: unknown[][] = [];
    const { deps, calls } = fake({ warnings: [dvir("dt-7")], labels: async () => new Map([["dt-7", "Brakes"]]), recent: recentBrakes, links });
    expect(await detectRepairSignals(deps, ORG)).toMatchObject({ opened: 1, repeats: 1, repeatFailed: 0 });
    expect((calls.opened[0]!.input.signal.facts as { vmrsSystems?: string[] }).vmrsSystems).toEqual(["013"]);
    expect(links).toEqual([[ORG, "policy:repairs", "bd-1", "bd-old", "013"]]);
  });

  it("⚠ unreadable labels record no systems (never a guess) and link on the unit alone", async () => {
    const links: unknown[][] = [];
    const { deps, calls } = fake({ warnings: [dvir("dt-7")], labels: async () => { throw new Error("samsara down"); }, recent: recentBrakes, links });
    expect(await detectRepairSignals(deps, ORG)).toMatchObject({ opened: 1, repeats: 1 });
    expect(calls.opened[0]!.input.signal.facts).not.toHaveProperty("vmrsSystems");
    expect(links).toEqual([[ORG, "policy:repairs", "bd-1", "bd-old", null]]);
  });

  it("a signal ADDED to an open case links nothing; a failed link is counted and the pass goes on", async () => {
    const links: unknown[][] = [];
    const added = fake({ warnings: [dvir("dt-7")], recent: recentBrakes, links, door: () => ({ created: false, recorded: true }) });
    expect(await detectRepairSignals(added.deps, ORG)).toMatchObject({ added: 1, repeats: 0 });
    expect(links).toEqual([]);
    const failing = fake({ warnings: [dvir("dt-7")], recent: async () => { throw new Error("read failed"); } });
    expect(await detectRepairSignals(failing.deps, ORG)).toMatchObject({ opened: 1, repeats: 0, repeatFailed: 1 });
  });
});
