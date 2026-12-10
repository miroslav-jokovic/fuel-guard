// The tire playbooks' detector (ORC-T1): one run per open truck flat or air-loss episode (`tires` v2, T1-8: the tire
// data contract's signals; slow leaks, dead sensors and hot wheels are the shop's and start no run) and one per lit trailer
// ATIS lamp (`trailer_tires`, D-ORC85), from the same worlds the runtimes read — so the detector starts exactly the
// runs the runtimes can then judge. Called from the warning desk's five-minute pass (warningDesk.ts), which already
// reads the lamps on that cadence; the TPMS poll folds episodes on the same five minutes.
//
// A dropout never starts anything: the fold never calls a dropout (0 kPa at 0 °C) a flat (F1). When a run is started
// again is `startSourceRuns`'s rule.
import { tiresPlaybook, trailerTiresPlaybook } from "@silvicom/shared";
import type { OpsStore } from "../../../modules/ops/index.js";
import { startSourceRuns, type LiveSource } from "../sourceRuns.js";
import { TIRES_SOURCE_KIND, TRAILER_TIRES_SOURCE_KIND } from "./runtime.js";
import { lampTruck, tireSubjectId, type TiresWorld, type TrailerTiresWorld } from "./world.js";

/** As idling's per-stop bound: a chronic low tire flapping on the data is watched, not restarted forever. */
export const TIRES_MAX_RUNS_PER_SOURCE = 5;

/**
 * A truck run's subject is the tire (`<vehicleId>:<position>`), or a swapped pair's two (`<vehicleId>:<a>+<b>`), so two
 * low tires on one truck are two runs.
 */
export const TIRE_SUBJECT_KIND = "tire";
/** A trailer run's subject is the trailer, by its Samsara id: the one id every lamp episode carries. */
export const TRAILER_SUBJECT_KIND = "trailer";

export function liveTireEpisodes(w: Pick<TiresWorld, "episodes">): LiveSource[] {
  return [...w.episodes.values()]
    .filter((e) => e.endedAt === null)
    .map((e) => ({
      sourceId: e.id,
      subjectKind: TIRE_SUBJECT_KIND,
      subjectId: tireSubjectId(e.vehicleId, e.positions.join("+")),
      vehicleId: e.vehicleId,
      since: e.startedAt,
      // The episode's newest reading: a tire that reports again re-arms the runs its silence used up (sourceRuns.ts).
      freshAt: e.lastAt,
    }));
}

/** Lit lamps on a trailer Samsara names. The truck is the one the runtime will name (`lampTruck`), for the pilot lists. */
export function liveLamps(w: Pick<TrailerTiresWorld, "lamps" | "trailers" | "trucksBySamsaraId">): LiveSource[] {
  return [...w.lamps.values()]
    .filter((l) => l.stillActive && !!l.trailerSamsaraId)
    .map((l) => ({
      sourceId: l.id,
      subjectKind: TRAILER_SUBJECT_KIND,
      subjectId: l.trailerSamsaraId!,
      vehicleId: lampTruck(l, w).vehicleId,
      since: l.happenedAt,
    }));
}

export async function startTireRuns(store: OpsStore, orgId: string, trucks: TiresWorld, trailers: TrailerTiresWorld): Promise<{ tires: number; trailerTires: number }> {
  const t = await startSourceRuns(store, orgId, tiresPlaybook, TIRES_SOURCE_KIND, TIRES_MAX_RUNS_PER_SOURCE, liveTireEpisodes(trucks));
  const l = await startSourceRuns(store, orgId, trailerTiresPlaybook, TRAILER_TIRES_SOURCE_KIND, TIRES_MAX_RUNS_PER_SOURCE, liveLamps(trailers));
  return { tires: t.started, trailerTires: l.started };
}
