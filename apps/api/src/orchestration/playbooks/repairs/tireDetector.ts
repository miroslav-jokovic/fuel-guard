// The road worker's tire detector (REPAIR-WORKER-PLAN RW-R1t, D-RW42, D-RW43, D-RW44): what the tire workers hand
// to the shop opens, or adds one event to, the unit's ONE breakdown case — through roadrepair's
// `openBreakdownAsPolicy` (0740 + 0746) as `policy:repairs`, `opened_from = tire_worker`.
//
// ── WHAT IT READS, AND WHOSE ─────────────────────────────────────────────────────────────────────────────────
// It never names a tire table (D-RW42): the episodes come from the samsara module's `readTireSignals`, the trailers'
// 14-day standings from its `readTrailerAirStandings`, and the shop's tire jobs from the tire playbook's
// `readTruckTireJobs` (one reader for the `tires` hold, the replay and this, D-RW44). Which of those facts are handed
// over, and under which key, is the tire chat's pure `tireHandoff.ts` — this file decides nothing about tires:
//   truck_flat · truck_air_loss (≥ 20 %) · truck_dead_sensor_after_tire_job · trailer_leak ·
//   trailer_refill_never_finishes.
// Not handed over (tireHandoff.ts header): a plain dead sensor, slow_leak, hot_wheel.
//
// ── ONE EPISODE = ONE SIGNAL; A STREAK RE-SIGNALS ONLY AFTER IT CLEARED ─────────────────────────────────────
// The key is tireHandoff's: an episode id, or `<trailerId>:<kind>:<first day of the bad run>`. 0746's door returns
// the case already carrying that key — open, or closed by a person — and writes nothing, so every five-minute pass
// after the first is a no-op until the episode is new or the trailer's run broke and began again. A trailer's
// chronic leak is a signal on the trailer's ONE case (D-RW43), never a second case.
//
// ── SWITCHED OFF (as `detector.ts`) ───────────────────────────────────────────────────────────────────────────
// Writes only when the detectors' `repairs_cases` mode is `act` for the unit and `roadrepair` is on; below `act` it counts what it
// would have opened. Off reads nothing past the switches. A truck hand-off is judged on its truck; a TRAILER
// hand-off on its hauling truck, or on its own id (`pilotAll` only) when no truck hauls it — `detector.ts`'s one
// rule (`haulingJudge`, audit R#4), never the GPS pairing the tire world found stale on 11 of 88 trailers
// (tires/world.ts, 12-04). Trailer cases are in any case switched on only after a week of production
// `trailer_air_days` (D-RW42 order, step 4).
import {
  REPAIRS_POLICY,
  TIRE_DEAD_AFTER_JOB_MS,
  trailerTireHandoffs,
  truckDeadSensorHandoffs,
  truckTireHandoffs,
  type TireHandoff,
  type TireSignalEpisode,
  type TrailerAirStanding,
  TIRE_VMRS_SYSTEM,
} from "@silvicom/shared";
import { countRepeat, haulingJudge, modeOfUnit, type BreakdownSignalInput, type BreakdownSignalRefusal, type BreakdownSignalResult, type RepairsDetectorDeps } from "./detector.js";
import { linkIfRepeat, type RepeatDeps } from "./repeats.js";

/** The episode kinds a hand-off can come from (tireHandoff.ts): flat and air_loss, and dead_sensor after a job. */
export const TIRE_HANDOFF_EPISODE_KINDS = ["flat", "air_loss", "dead_sensor"] as const;

export interface TireDetectorDeps extends Pick<RepairsDetectorDeps, "readSwitches" | "roadrepairOn" | "readHaulingTrucks"> {
  /** Open episodes of `TIRE_HANDOFF_EPISODE_KINDS` (samsara `readTireSignals`). */
  readOpenEpisodes(orgId: string, now: Date): Promise<TireSignalEpisode[]>;
  /** When the shop opened a tire job on each truck (tire playbook `readTruckTireJobs`). */
  readTireJobs(orgId: string, vehicleIds: readonly string[], fromIso: string, toIso: string): Promise<ReadonlyMap<string, readonly string[]>>;
  /** Every trailer's 14-day standing (samsara `readTrailerAirStandings`). */
  readTrailerStandings(orgId: string, now: Date): Promise<TrailerAirStanding[]>;
  openFromSignal(orgId: string, policy: string, input: BreakdownSignalInput): Promise<BreakdownSignalResult | BreakdownSignalRefusal>;
  /** RW-R5 slice 3 (D-RW81): the unit's newest repair closed in the window, and the link door (0774). */
  readRecentRepair: RepeatDeps["readRecentRepair"];
  linkRepeat: RepeatDeps["linkRepeat"];
}

export interface TireDetectorResult {
  skipped: "off" | "roadrepair_off" | null;
  handoffs: number;
  opened: number;
  added: number;
  /** The key is already on one of the unit's cases, open or closed (0746): nothing written. */
  unchanged: number;
  refused: number;
  wouldOpen: number;
  /** RW-R5 slice 3: new cases linked to the repair they repeat; a failed link is counted, never the pass's. */
  repeats: number;
  repeatFailed: number;
}

const empty = (skipped: TireDetectorResult["skipped"]): TireDetectorResult =>
  ({ skipped, handoffs: 0, opened: 0, added: 0, unchanged: 0, refused: 0, wouldOpen: 0, repeats: 0, repeatFailed: 0 });

/** The hand-offs for this pass: tireHandoff's three functions over the readers' rows. */
export async function readTireHandoffs(d: TireDetectorDeps, orgId: string, now: Date): Promise<TireHandoff[]> {
  const [episodes, standings] = await Promise.all([d.readOpenEpisodes(orgId, now), d.readTrailerStandings(orgId, now)]);
  const dead = episodes.filter((e) => e.endedAt === null && e.kind === "dead_sensor");
  const jobs = dead.length
    ? await d.readTireJobs(
        orgId,
        dead.map((e) => e.vehicleId),
        new Date(Math.min(...dead.map((e) => Date.parse(e.startedAt))) - TIRE_DEAD_AFTER_JOB_MS).toISOString(),
        now.toISOString(),
      )
    : new Map<string, readonly string[]>();
  return [...truckTireHandoffs(episodes), ...truckDeadSensorHandoffs(episodes, jobs), ...trailerTireHandoffs(standings)];
}

export async function detectTireHandoffs(d: TireDetectorDeps, orgId: string, now: Date): Promise<TireDetectorResult> {
  const sw = await d.readSwitches(orgId);
  const judge = modeOfUnit(sw);
  if (judge === null) return empty("off");
  if (!(await d.roadrepairOn(orgId))) return empty("roadrepair_off");

  const handoffs = await readTireHandoffs(d, orgId, now);
  const out = { ...empty(null), handoffs: handoffs.length };
  const judgeOn = await haulingJudge(d, orgId, handoffs.some((h) => h.unit.kind === "trailer"));
  for (const h of handoffs) {
    if (judge(judgeOn(h.unit.kind === "truck" ? { kind: "truck", vehicleId: h.unit.vehicleId } : { kind: "trailer", trailerId: h.unit.trailerId })) !== "act") {
      out.wouldOpen += 1;
      continue;
    }
    const r = await d.openFromSignal(orgId, REPAIRS_POLICY, {
      unit_kind: h.unit.kind,
      ...(h.unit.kind === "truck" ? { vehicle_id: h.unit.vehicleId } : { trailer_id: h.unit.trailerId }),
      opened_from: "tire_worker",
      // RW-R5 slice 3 (D-RW81): a tire hand-off is tires — recorded so a repeat is judged on what the case said.
      signal: { source_kind: h.sourceKind, source_id: h.sourceId, at: h.since, facts: { kind: h.kind, ...h.facts, vmrsSystems: [TIRE_VMRS_SYSTEM] } },
    });
    if (!("id" in r)) out.refused += 1;
    else if (r.created) {
      out.opened += 1;
      await countRepeat(out, () => linkIfRepeat(d, orgId, REPAIRS_POLICY, h.unit, r.id, [TIRE_VMRS_SYSTEM], now));
    }
    else if (r.recorded) out.added += 1;
    else out.unchanged += 1;
  }
  return out;
}
