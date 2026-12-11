import { describe, expect, it } from "vitest";
import type { TireSignalEpisode, TrailerAirStanding, TrailerAirVerdict } from "@silvicom/shared";
import type { OpsSwitches } from "../../../modules/ops/index.js";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import type { BreakdownSignalInput } from "./detector.js";
import { repairsTireReaders } from "./readers.js";
import { detectTireHandoffs, type TireDetectorDeps } from "./tireDetector.js";
import { testEnv } from "../../../testing/testEnv.js";

// RW-R1t (D-RW42, D-RW43, D-RW44): what the tire workers hand to the shop opens or updates the unit's ONE breakdown
// case as policy:repairs, opened_from tire_worker, keyed by tireHandoff.ts. Which facts are handed over is
// tireHandoff's (its own tests); what this pins is the wiring: each of the five kinds reaches the door with its unit and
// key, one episode is one signal however many passes see it, a trailer streak re-signals only after it cleared, and
// the switches hold. Synthetic ids only.

const ORG = "org-1";
const TRUCK = "00000000-0000-4000-8000-0000000000c1";
const TRAILER = "00000000-0000-4000-8000-0000000000d1";
const NOW = new Date("2026-12-08T12:00:00.000Z");

const switches = (over: Partial<OpsSwitches> = {}): OpsSwitches => ({
  globalDisabled: false, playbookMode: "act", orgCap: null, pilotVehicleIds: [TRUCK], holdoutVehicleIds: [], pilotAll: true, limits: null, ...over,
});
const ep = (over: Partial<TireSignalEpisode>): TireSignalEpisode => ({
  id: "ep-1", vehicleId: TRUCK, positions: ["axle2tirefromleft1"], kind: "air_loss", startedAt: "2026-12-08T10:00:00.000Z",
  lastAt: "2026-12-08T10:30:00.000Z", endedAt: null, peak: 0.25, detail: { lossNow: 0.25, commonModeChecked: true }, ...over,
});
const verdict = (over: Partial<TrailerAirVerdict> = {}): TrailerAirVerdict => ({
  days: 14, hookups: 28, litHookups: 14, refillsFinished: 14, refillMedianMin: 40, refillP90Min: 61.25, refillMedianFirstHalfMin: 30,
  refillMedianSecondHalfMin: 50, refillsUnhooked: 0, unhookedShare: 0, onRoadEpisodes: 2, leak: true, refillNeverFinishes: false, ...over,
});
const standing = (over: Partial<TrailerAirStanding> = {}): TrailerAirStanding => ({
  trailerId: TRAILER, asOfDay: "2026-12-07", verdict: verdict(), leakSince: "2026-11-20", refillNeverFinishesSince: null, ...over,
} as TrailerAirStanding);

/** A door that behaves like 0740 + 0746 by key: a key seen before (open or closed case) writes nothing. */
function fake(world: { episodes?: TireSignalEpisode[]; standings?: TrailerAirStanding[]; jobs?: Map<string, string[]>; hauling?: Map<string, string>; sw?: Partial<OpsSwitches>; roadrepair?: boolean }) {
  const seen = new Set<string>();
  const calls = { reads: [] as string[], door: [] as Array<{ orgId: string; policy: string; input: BreakdownSignalInput }>, jobs: [] as unknown[] };
  const deps: TireDetectorDeps = {
    readSwitches: async (o) => { calls.reads.push(`switches:${o}`); return switches(world.sw); },
    roadrepairOn: async (o) => { calls.reads.push(`module:${o}`); return world.roadrepair ?? true; },
    readOpenEpisodes: async (o) => { calls.reads.push(`episodes:${o}`); return world.episodes ?? []; },
    readTrailerStandings: async (o) => { calls.reads.push(`standings:${o}`); return world.standings ?? []; },
    readTireJobs: async (o, ids, from, to) => { calls.jobs.push({ o, ids, from, to }); return world.jobs ?? new Map(); },
    readHaulingTrucks: async (o) => { calls.reads.push(`hauling:${o}`); return world.hauling ?? new Map(); },
    openFromSignal: async (orgId, policy, input) => {
      calls.door.push({ orgId, policy, input });
      const key = `${input.signal.source_kind}/${input.signal.source_id}`;
      if (seen.has(key)) return { id: "bd", created: false, recorded: false };
      const first = seen.size === 0;
      seen.add(key);
      return { id: "bd", created: first, recorded: true };
    },
    // RW-R5 slice 3: no recent repair; repeats are repeats.test.ts's.
    readRecentRepair: async () => null,
    linkRepeat: async () => ({ id: "bd", linked: true }),
  };
  return { deps, calls, world };
}

describe("repairs tire detector (RW-R1t)", () => {
  it("a flat and a ≥ 20 % air loss reach the door as the truck's tire_worker signals, keyed by episode, under policy:repairs", async () => {
    const { deps, calls } = fake({ episodes: [ep({ id: "ep-flat", kind: "flat", peak: 3, detail: {} }), ep({ id: "ep-loss" })] });
    expect(await detectTireHandoffs(deps, ORG, NOW)).toMatchObject({ handoffs: 2, opened: 1, added: 1 });
    expect(calls.door.map((c) => [c.orgId, c.policy, c.input.unit_kind, c.input.vehicle_id, c.input.opened_from, c.input.signal.source_kind, c.input.signal.source_id, (c.input.signal.facts as { kind?: string }).kind]))
      .toEqual([
        [ORG, "policy:repairs", "truck", TRUCK, "tire_worker", "tire_signal_episode", "ep-flat", "truck_flat"],
        [ORG, "policy:repairs", "truck", TRUCK, "tire_worker", "tire_signal_episode", "ep-loss", "truck_air_loss"],
      ]);
    expect(calls.door[0]!.input.signal.at).toBe("2026-12-08T10:00:00.000Z");
  });

  it("an air loss below the 20 % line, a slow leak, a hot wheel and an ended episode are not handed over", async () => {
    const { deps, calls } = fake({ episodes: [
      ep({ id: "small", peak: 0.15, detail: { lossNow: 0.15, commonModeChecked: true } }),
      ep({ id: "slow", kind: "slow_leak" }), ep({ id: "hot", kind: "hot_wheel" }),
      ep({ id: "ended", kind: "flat", peak: 3, detail: {}, endedAt: "2026-12-08T11:00:00.000Z" }),
    ] });
    expect(await detectTireHandoffs(deps, ORG, NOW)).toMatchObject({ handoffs: 0, opened: 0 });
    expect(calls.door).toEqual([]);
  });

  it("⚠ D-RW44: a dead sensor after a tire job is handed over; a plain dead sensor is not; jobs are read from a week before it", async () => {
    const dead = ep({ id: "ep-dead", kind: "dead_sensor", peak: null, detail: {} } as Partial<TireSignalEpisode>);
    const plain = fake({ episodes: [dead] });
    expect(await detectTireHandoffs(plain.deps, ORG, NOW)).toMatchObject({ handoffs: 0 });
    expect(plain.calls.jobs).toEqual([{ o: ORG, ids: [TRUCK], from: "2026-12-01T10:00:00.000Z", to: NOW.toISOString() }]);
    const after = fake({ episodes: [dead], jobs: new Map([[TRUCK, ["2026-12-08T09:00:00.000Z"]]]) });
    expect(await detectTireHandoffs(after.deps, ORG, NOW)).toMatchObject({ handoffs: 1, opened: 1 });
    expect(after.calls.door[0]!.input.signal).toMatchObject({ source_kind: "tire_signal_episode", source_id: "ep-dead",
      facts: { kind: "truck_dead_sensor_after_tire_job", tireJobAt: "2026-12-08T09:00:00.000Z" } });
    // RW-R5 slice 3 (D-RW81): a tire hand-off records tires' VMRS system, so a repeat is judged on it.
    expect((after.calls.door[0]!.input.signal.facts as { vmrsSystems?: string[] }).vmrsSystems).toEqual(["017"]);
  });

  it("⚠ T1#1: a failed read STOPS the pass before any door call — each of the four reads, rejecting, rejects the detector", async () => {
    const dead = ep({ id: "ep-dead", kind: "dead_sensor", peak: null, detail: {} } as Partial<TireSignalEpisode>);
    // A trailer standing and a dead sensor, so every read is reached: episodes, standings, tire jobs, hauling trucks.
    const reads = ["readOpenEpisodes", "readTrailerStandings", "readTireJobs", "readHaulingTrucks"] as const;
    for (const read of reads) {
      const f = fake({ episodes: [ep({}), dead], standings: [standing()], jobs: new Map([[TRUCK, ["2026-12-08T09:00:00.000Z"]]]) });
      (f.deps as unknown as Record<string, unknown>)[read] = async () => { throw new Error(`${read} timed out`); };
      await expect(detectTireHandoffs(f.deps, ORG, NOW), read).rejects.toThrow(`${read} timed out`);
      expect(f.calls.door, read).toEqual([]);
    }
  });

  it("no dead sensor reads no tire job", async () => {
    const { deps, calls } = fake({ episodes: [ep({})] });
    await detectTireHandoffs(deps, ORG, NOW);
    expect(calls.jobs).toEqual([]);
  });

  it("a trailer's leak and its refill-never-finishes are two signals on the trailer's ONE case (D-RW43), keyed by the streak's first day", async () => {
    const { deps, calls } = fake({ standings: [standing({ verdict: verdict({ refillNeverFinishes: true, refillsUnhooked: 30 }), refillNeverFinishesSince: "2026-11-25" })] });
    expect(await detectTireHandoffs(deps, ORG, NOW)).toMatchObject({ handoffs: 2, opened: 1, added: 1 });
    expect(calls.door.map((c) => [c.input.unit_kind, c.input.trailer_id, c.input.signal.source_kind, c.input.signal.source_id, c.input.signal.at])).toEqual([
      ["trailer", TRAILER, "trailer_air_streak", `${TRAILER}:trailer_leak:2026-11-20`, "2026-11-20"],
      ["trailer", TRAILER, "trailer_air_streak", `${TRAILER}:trailer_refill_never_finishes:2026-11-25`, "2026-11-25"],
    ]);
    expect(calls.door[0]!.input).not.toHaveProperty("vehicle_id");
  });

  it("⚠ one episode = one signal: the same open episode on every later pass writes nothing", async () => {
    const f = fake({ episodes: [ep({ id: "ep-loss" })] });
    expect(await detectTireHandoffs(f.deps, ORG, NOW)).toMatchObject({ opened: 1 });
    for (let i = 0; i < 3; i++) expect(await detectTireHandoffs(f.deps, ORG, NOW)).toMatchObject({ opened: 0, added: 0, unchanged: 1 });
    expect(new Set(f.calls.door.map((c) => c.input.signal.source_id))).toEqual(new Set(["ep-loss"]));
  });

  it("⚠ a trailer streak re-signals only after the verdict went false: same run = nothing; cleared then bad again = a new key", async () => {
    const f = fake({ standings: [standing()] });
    expect(await detectTireHandoffs(f.deps, ORG, NOW)).toMatchObject({ opened: 1 });
    // Still bad on later days: the run's first day is unchanged, so the key is the same and nothing is written.
    f.world.standings = [standing({ asOfDay: "2026-12-08" })];
    expect(await detectTireHandoffs(f.deps, ORG, NOW)).toMatchObject({ handoffs: 1, unchanged: 1, added: 0 });
    // Cleared: no hand-off at all.
    f.world.standings = [standing({ asOfDay: "2026-12-09", verdict: verdict({ leak: false }), leakSince: null })];
    expect(await detectTireHandoffs(f.deps, ORG, NOW)).toMatchObject({ handoffs: 0 });
    // Bad again: a new run, a new first day, a new signal.
    f.world.standings = [standing({ asOfDay: "2026-12-12", leakSince: "2026-12-11" })];
    expect(await detectTireHandoffs(f.deps, ORG, NOW)).toMatchObject({ handoffs: 1, added: 1 });
    expect(f.calls.door.map((c) => c.input.signal.source_id)).toEqual([
      `${TRAILER}:trailer_leak:2026-11-20`, `${TRAILER}:trailer_leak:2026-11-20`, `${TRAILER}:trailer_leak:2026-12-11`,
    ]);
  });

  it("⚠ ships off: in Shadow it counts and writes nothing; off reads nothing past the switches; roadrepair off stops it", async () => {
    const shadow = fake({ episodes: [ep({})], sw: { playbookMode: null } });
    expect(await detectTireHandoffs(shadow.deps, ORG, NOW)).toMatchObject({ handoffs: 1, wouldOpen: 1, opened: 0 });
    expect(shadow.calls.door).toEqual([]);
    for (const sw of [{ playbookMode: "off" as const }, { globalDisabled: true }, { orgCap: "off" as const }]) {
      const off = fake({ episodes: [ep({})], sw });
      expect(await detectTireHandoffs(off.deps, ORG, NOW)).toMatchObject({ skipped: "off" });
      expect(off.calls.reads).toEqual([`switches:${ORG}`]);
    }
    const rr = fake({ episodes: [ep({})], roadrepair: false });
    expect(await detectTireHandoffs(rr.deps, ORG, NOW)).toMatchObject({ skipped: "roadrepair_off" });
    expect(rr.calls.reads).toEqual([`switches:${ORG}`, `module:${ORG}`]);
  });

  it("⚠ R#4: a trailer hauled by a pilot truck is judged on that truck; a holdout or outside hauling truck keeps it out", async () => {
    const hauled = fake({ standings: [standing()], hauling: new Map([[TRAILER, TRUCK]]), sw: { pilotAll: false, pilotVehicleIds: [TRUCK] } });
    expect(await detectTireHandoffs(hauled.deps, ORG, NOW)).toMatchObject({ opened: 1, wouldOpen: 0 });
    const outside = fake({ standings: [standing()], hauling: new Map([[TRAILER, "veh-outside"]]), sw: { pilotAll: false, pilotVehicleIds: [TRUCK] } });
    expect(await detectTireHandoffs(outside.deps, ORG, NOW)).toMatchObject({ opened: 0, wouldOpen: 1 });
  });

  it("⚠ a trailer no truck hauls is judged on its own id: only the owner's fleet-wide act reaches it, never a truck pilot list", async () => {
    const listed = fake({ standings: [standing()], sw: { pilotAll: false, pilotVehicleIds: [TRUCK] } });
    expect(await detectTireHandoffs(listed.deps, ORG, NOW)).toMatchObject({ wouldOpen: 1, opened: 0 });
    const truckListed = fake({ episodes: [ep({})], sw: { pilotAll: false, pilotVehicleIds: [TRUCK] } });
    expect(await detectTireHandoffs(truckListed.deps, ORG, NOW)).toMatchObject({ opened: 1 });
  });

  it("a refusal for one hand-off is counted and the next still reaches the door", async () => {
    const f = fake({ episodes: [ep({ id: "a" }), ep({ id: "b" })] });
    const real = f.deps.openFromSignal;
    let n = 0;
    f.deps.openFromSignal = async (o, p, i) => (n++ === 0 ? { status: 404, code: "not_found", message: "gone" } : real(o, p, i));
    expect(await detectTireHandoffs(f.deps, ORG, NOW)).toMatchObject({ refused: 1, opened: 1 });
  });

  it("the real readers: the samsara module's tire readers and roadrepair's door, every query the org's own", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        tire_signal_episodes: [{ id: "ep-flat", vehicle_id: TRUCK, positions: ["axle1tirefromleft1"], kind: "flat",
          started_at: "2026-12-08T10:00:00Z", last_at: "2026-12-08T10:30:00Z", ended_at: null, peak: 3, detail: {} }],
        tire_sensor_states: [],
        tire_truck_states: [],
        organizations: [{ id: ORG, operating_hours: null }],
        trailer_air_days: [],
      },
      rpc: { org_module_enabled: true, open_breakdown_as_policy: { id: "bd-1", created: true, recorded: true } },
    });
    const deps = repairsTireReaders(rec.client, { readSwitches: async (o: string, key: string) => { expect([o, key]).toEqual([ORG, "repairs_cases"]); return switches(); } }, testEnv());
    expect(await detectTireHandoffs(deps, ORG, NOW)).toMatchObject({ handoffs: 1, opened: 1 });
    const door = rec.rpcs().filter((c) => c.fn === "open_breakdown_as_policy");
    expect(door).toEqual([{ fn: "open_breakdown_as_policy", args: { p_org: ORG, p_policy: "policy:repairs", p_input: {
      unit_kind: "truck", vehicle_id: TRUCK, opened_from: "tire_worker",
      signal: { source_kind: "tire_signal_episode", source_id: "ep-flat", at: "2026-12-08T10:00:00.000Z",
        facts: expect.objectContaining({ kind: "truck_flat", positions: "axle1tirefromleft1" }) },
    } } }]);
    // `organizations` is keyed by `id` (the org itself), not `org_id`: its read is filtered by the org's own id.
    expectOrgScoped(rec, ORG, { exempt: ["organizations"] });
  });
});
