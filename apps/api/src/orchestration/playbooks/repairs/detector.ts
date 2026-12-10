// The road worker's detectors (REPAIR-WORKER-PLAN RW-R1b, D-RW15): every still-active red STOP lamp and open DVIR
// defect opens, or adds one event to, its unit's ONE breakdown case — through 0740's `open_breakdown_as_policy`,
// as `policy:repairs` (v2 since 0746: a source already on ANY of the unit's cases, closed included, writes nothing — a
// person's close stands, D-RW38). Which warnings are signals, and what the case keeps of each, is shared's
// `repairsSignals.ts`. RW-R1d wires it into the warning desk's five-minute pass (`warningDesk.ts`).
//
// ── SWITCHED OFF, THREE WAYS ──────────────────────────────────────────────────────────────────────────────
// A case opened here is a write people act on, so it is an ACT, never a watch (D-ORC50: Shadow writes nothing).
// The detector writes only when all three say yes, and otherwise only counts what it would have opened:
//   1. the platform kill switch and the detectors' own switch, `repairs_cases` (audit R#3, `repairsCases.ts` in
//      shared — NOT `repairs`, the worker's, so cases can open while the worker's driver texts stay in Shadow), under
//      the org's cap and the pilot and holdout lists (`effectiveMode`, the runner's own rule) — `act`, at
//      `reversible` risk: a case a person closes as "not needed" is undone;
//   2. the `roadrepair` module for the org (0682, off) — the module whose screens show the case;
//   3. the door itself (`openFromSignal`): roadrepair's `openBreakdownAsPolicy` (D-RW39), handed in by the readers
//      so the tests can record it. `breakdowns` is roadrepair's table (docs/ARCHITECTURE.md). A refusal for one
//      signal (a unit deleted between the read and the write: BD001) is counted and the pass goes on; a fault throws.
// `repairs_cases` has no settings row until the owner saves one, and a playbook without one is in Shadow (`watch`):
// the detector ships counting, never opening.
//
// ── WHICH VEHICLE A SIGNAL'S MODE IS JUDGED ON ───────────────────────────────────────────────────────────────
// The pilot and holdout lists are lists of trucks (D-ORC34). A truck signal is judged on the truck. A trailer
// signal is judged on its HAULING truck — the truck on the load McLeod puts the trailer on (`readTrailersOnLoads`,
// TRAILER-LINK D-TL2's pairing) — the one rule for every trailer in lane R (audit R#4, MAIN's ruling 2026-12-09):
// both detectors here and the worker's gather (`gather.ts`, whose driver and position are that truck's) read the
// same pairing, so the truck whose pilot status let a case open is the truck whose driver the worker texts. The GPS
// pairing (`trailers.assigned_vehicle_id`) is NOT read: it was stale on 11 of 88 trailers (tires/world.ts, 12-04).
// A trailer on no hauled load is judged on its own id, which no truck list holds, so only the owner's explicit
// fleet-wide act (`pilotAll`) reaches it — never `effectiveMode`'s "no vehicle" rule, which would skip the pilot
// list altogether and act on every trailer in the yard. The loads are read once per pass, and only when a trailer
// signal is there to judge.
//
// Every read is org-scoped (the readers it is handed are: `listActiveWarnings`, `readSamsaraSubjects`); the API
// reads with the service role, which bypasses RLS.
import {
  effectiveMode,
  orgPlaybookMode,
  type OpsMode,
  REPAIRS_POLICY,
  REPAIRS_WARNING_KINDS,
  signalOfWarning,
  type BreakdownSignal,
  type RepairsWarning,
  type TireHandoffFacts,
  type TireHandoffKind,
} from "@silvicom/shared";
import type { OpsSwitches } from "../../../modules/ops/index.js";

/** What 0740's door takes (`open_breakdown_as_policy` p_input — roadrepair's `BreakdownPolicyInput`) and returns. */
export interface BreakdownSignalInput {
  unit_kind: "truck" | "trailer";
  vehicle_id?: string;
  trailer_id?: string;
  opened_from: BreakdownSignal["openedFrom"];
  /** A lamp's codes (`repairsSignals.ts`), or a tire hand-off's kind and facts (`tireHandoff.ts`, RW-R1t). */
  signal: { source_kind: string; source_id: string; at: string; facts: BreakdownSignal["facts"] | ({ kind: TireHandoffKind } & TireHandoffFacts) };
}
export interface BreakdownSignalResult {
  id: string;
  created: boolean;
  recorded: boolean;
}
/** The door's refusal by SQLSTATE (roadrepair's `BreakdownFailure`). */
export interface BreakdownSignalRefusal {
  status: number;
  code: string;
  message: string;
}

export interface RepairsDetectorDeps {
  /** The detectors' switches for the org — `repairs_cases`, never the worker's `repairs` (`OpsStore.readSwitches`). */
  readSwitches(orgId: string): Promise<OpsSwitches>;
  /** Whether the org has the `roadrepair` module (`org_module_enabled`). */
  roadrepairOn(orgId: string): Promise<boolean>;
  listActiveWarnings(orgId: string, kinds: readonly string[]): Promise<RepairsWarning[]>;
  /** Samsara ids → the roster's rows (`readSamsaraSubjects`). */
  readUnits(orgId: string, ids: { vehicleSamsaraIds: string[]; trailerSamsaraIds: string[] }): Promise<{
    trucksBySamsaraId: ReadonlyMap<string, { id: string }>;
    trailersBySamsaraId: ReadonlyMap<string, { id: string }>;
  }>;
  /** Trailer id → the truck hauling it now (loads' `readTrailersOnLoads`); a trailer on no hauled load is absent. */
  readHaulingTrucks(orgId: string): Promise<ReadonlyMap<string, string>>;
  /** The detectors' door, roadrepair's `openBreakdownAsPolicy` (0740 + 0746, D-RW39). */
  openFromSignal(orgId: string, policy: string, input: BreakdownSignalInput): Promise<BreakdownSignalResult | BreakdownSignalRefusal>;
}

export interface RepairsDetectorResult {
  /** Why nothing was read, when nothing was. */
  skipped: "off" | "roadrepair_off" | null;
  signals: number;
  opened: number;
  /** A new event on the unit's open case. */
  added: number;
  /** Already on one of the unit's cases, open or closed (0746): nothing written. */
  unchanged: number;
  /** Refused by the door (its SQLSTATE answer); counted, and the pass goes on. */
  refused: number;
  /** Would have opened or added, in a mode below `act` for its truck. */
  wouldOpen: number;
  /** A Samsara id the roster does not hold ("783 - OLD"): no case can name it. */
  unknownUnit: number;
}

const empty = (skipped: RepairsDetectorResult["skipped"]): RepairsDetectorResult =>
  ({ skipped, signals: 0, opened: 0, added: 0, unchanged: 0, refused: 0, wouldOpen: 0, unknownUnit: 0 });

/**
 * The `repairs_cases` mode for one unit, from the switches read once per pass — or null when the worker is off for the
 * org (the kill switch, or the playbook or the org's cap at off), in which case nothing past the switches is read.
 * One rule for both detectors (this file and `tireDetector.ts`): `effectiveMode` at `reversible` risk, judged on the
 * vehicle id the caller names (header, "which vehicle a signal's mode is judged on").
 */
export function modeOfUnit(sw: OpsSwitches): ((judgedOn: string) => OpsMode) | null {
  const orgMode = orgPlaybookMode(sw.playbookMode, sw.orgCap);
  if (sw.globalDisabled || orgMode === "off") return null;
  return (judgedOn) =>
    effectiveMode({
      globalDisabled: sw.globalDisabled, orgMode, pilotVehicleIds: sw.pilotVehicleIds, holdoutVehicleIds: sw.holdoutVehicleIds,
      pilotAll: sw.pilotAll, vehicleId: judgedOn, actionRisk: "reversible",
    });
}

/**
 * The vehicle a unit's mode is judged on (header, "which vehicle"): a truck is its own; a trailer is its hauling
 * truck's, or — hauled by none — its own id, which only `pilotAll` reaches. `hauling` is read lazily, once.
 */
export function haulingJudge(d: Pick<RepairsDetectorDeps, "readHaulingTrucks">, orgId: string) {
  let hauling: Promise<ReadonlyMap<string, string>> | null = null;
  return async (unit: { kind: "truck"; vehicleId: string } | { kind: "trailer"; trailerId: string }): Promise<string> => {
    if (unit.kind === "truck") return unit.vehicleId;
    hauling ??= d.readHaulingTrucks(orgId);
    return (await hauling).get(unit.trailerId) ?? unit.trailerId;
  };
}

export async function detectRepairSignals(d: RepairsDetectorDeps, orgId: string): Promise<RepairsDetectorResult> {
  // Off reads nothing: an off worker costs one settings read per pass. Watch reads and counts (Shadow).
  const judge = modeOfUnit(await d.readSwitches(orgId));
  if (judge === null) return empty("off");
  if (!(await d.roadrepairOn(orgId))) return empty("roadrepair_off");

  const signals = (await d.listActiveWarnings(orgId, REPAIRS_WARNING_KINDS)).map(signalOfWarning).filter((s): s is BreakdownSignal => s !== null);
  const out = { ...empty(null), signals: signals.length };
  if (signals.length === 0) return out;

  const units = await d.readUnits(orgId, {
    vehicleSamsaraIds: signals.filter((s) => s.unitKind === "truck").map((s) => s.unitSamsaraId),
    trailerSamsaraIds: signals.filter((s) => s.unitKind === "trailer").map((s) => s.unitSamsaraId),
  });

  const judgeOn = haulingJudge(d, orgId);
  for (const s of signals) {
    const truck = s.unitKind === "truck" ? units.trucksBySamsaraId.get(s.unitSamsaraId) : undefined;
    const trailer = s.unitKind === "trailer" ? units.trailersBySamsaraId.get(s.unitSamsaraId) : undefined;
    if (!truck && !trailer) {
      out.unknownUnit += 1;
      continue;
    }
    const judgedOn = await judgeOn(truck ? { kind: "truck", vehicleId: truck.id } : { kind: "trailer", trailerId: trailer!.id });
    if (judge(judgedOn) !== "act") {
      out.wouldOpen += 1;
      continue;
    }
    const r = await d.openFromSignal(orgId, REPAIRS_POLICY, {
      unit_kind: s.unitKind,
      ...(truck ? { vehicle_id: truck.id } : { trailer_id: trailer!.id }),
      opened_from: s.openedFrom,
      signal: { source_kind: s.source.kind, source_id: s.source.id, at: s.at, facts: s.facts },
    });
    if (!("id" in r)) out.refused += 1;
    else if (r.created) out.opened += 1;
    else if (r.recorded) out.added += 1;
    else out.unchanged += 1;
  }
  return out;
}
