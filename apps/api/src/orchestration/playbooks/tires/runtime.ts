// The tire playbooks' runtimes (OPERATIONS-ORCHESTRATOR-PLAN ORC-P3, D-ORC21.2): what only the API can do around the
// pure declarations in packages/shared (`tiresPlaybook`, `trailerTiresPlaybook`) — read the facts for one run's
// episode, say whether it is over, and name the message the gate's "act" means. In Watch the runner records that
// message as `would_act` and sends nothing (D-ORC11); above Watch it goes by `messaging.notify_driver` (ORC-T1).
import {
  atisBand,
  notifyDriverAction,
  signalBand,
  TIRE_JOB_BEFORE_MS,
  tiresMessage,
  tiresPlaybook,
  tiresTemplateKey,
  tirePositionName,
  trailerTiresMessage,
  trailerTiresPlaybook,
  trailerTiresTemplateKey,
  untoldBand,
  type TireSignalEpisode,
  type TiresFacts,
  type TiresHold,
  type TiresRunKind,
  type TrailerTiresFacts,
  type TrailerTiresHold,
} from "@silvicom/shared";
import type { OpsPlannedAction, OpsRunRow, PlaybookRuntime } from "../../../modules/ops/index.js";
import { playbookMessageId } from "../messageId.js";
import { lampTruck, tireSubjectId, type ReadTiresWorld, type ReadTrailerTiresWorld, type TiresWorld } from "./world.js";

/**
 * The signal a truck run is started from: one TPMS episode (D-ORC7's `tpms_episode`, "Tire pressure readings" on the
 * desk). Since version 2 (T1-8) a `tire_signal_episodes` row; version 1's runs named `tire_pressure_episodes` rows,
 * which version 2 never reads, so such a run finds no episode and resolves GRAY (`not_a_problem`), never GREEN.
 */
export const TIRES_SOURCE_KIND = "tpms_episode";
/** A trailer run's signal: one ATIS lamp episode on the warning desk (`samsara_warnings`, D-ORC7's `samsara_warning`). */
export const TRAILER_TIRES_SOURCE_KIND = "samsara_warning";

/** D-ORC43: the facts as the decision reads them, without the clock, so an unchanged hold is not re-written. */
export function tiresDecisionFacts(f: TiresFacts): unknown {
  const s = f.signal;
  return {
    open: f.open,
    gate: tiresPlaybook.gate(f),
    band: s ? signalBand(s) : null,
    // The loss in whole percent: a tenth of a point between polls is not a new decision.
    lossPct: s?.lossNow == null ? null : Math.round(s.lossNow * 100),
    hasDriver: !!f.driverId,
    told: [...f.toldBands].sort(),
  };
}

/** "left front steer tire", or both tires of a swapped pair (the fold cannot say which of the two it is). */
function positionsName(positions: readonly string[], vehicleId: string, w: Pick<TiresWorld, "axleTires">): string {
  const name = (p: string) => tirePositionName(p, w.axleTires.get(vehicleId)?.get(Number(/^axle(\d)/.exec(p)?.[1] ?? 0)) ?? 2);
  return positions.map(name).join(" or the ");
}

/** The newest reading among the episode's tires — the fact the engine dates. */
function newestReading(ep: TireSignalEpisode, w: Pick<TiresWorld, "readings">): { kpa: number; at: string } | null {
  const rs = ep.positions.flatMap((p) => w.readings.get(tireSubjectId(ep.vehicleId, p)) ?? []);
  return rs.reduce<{ kpa: number; at: string } | null>((best, r) => (!best || r.at > best.at ? r : best), null);
}

const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** The run's facts from the world: pure, so the tests judge exactly what the runner would. */
export function tiresFactsOf(w: TiresWorld, run: Pick<OpsRunRow, "source_id">): TiresFacts {
  const ep = run.source_id ? w.episodes.get(run.source_id) : undefined;
  const truck = ep ? w.trucks.get(ep.vehicleId) : undefined;
  const enc = ep ? w.encodings.get(ep.vehicleId) : undefined;
  const jobFrom = ep ? Date.parse(ep.startedAt) - TIRE_JOB_BEFORE_MS : Infinity;
  const jobs = ep ? (w.tireJobs.get(ep.vehicleId) ?? []).filter((at) => Date.parse(at) >= jobFrom).sort() : [];
  return {
    open: !!ep && ep.endedAt === null,
    reading: ep ? newestReading(ep, w) : null,
    signal: ep
      ? {
          kind: ep.kind as TiresRunKind,
          positions: ep.positions,
          startedAt: ep.startedAt,
          lastAt: ep.lastAt,
          lossNow: ep.kind === "air_loss" ? numOrNull(ep.detail.lossNow) ?? ep.peak : null,
          peak: ep.peak,
          commonModeChecked: ep.detail.commonModeChecked === true,
          gaugeNowKpa: numOrNull(ep.detail.gaugeNowKpa),
          gaugeUsualKpa: numOrNull(ep.detail.gaugeUsualKpa),
        }
      : null,
    encoding: enc?.encoding ?? "unknown",
    encodingSource: enc?.encodingSource ?? "none",
    tireJobAt: jobs.at(-1) ?? null,
    driverId: truck?.driverId ?? null,
    carrier: w.carrier,
    unitNumber: truck?.unitNumber ?? "",
    positionName: ep ? positionsName(ep.positions, ep.vehicleId, w) : "tire",
    toldBands: (run.source_id && w.told.get(run.source_id)) || [],
  };
}

export function tiresRuntime(readWorld: ReadTiresWorld): PlaybookRuntime<TiresFacts, TiresHold> {
  return {
    contract: tiresPlaybook,

    async gather(orgId: string, run: OpsRunRow, now: Date) {
      const facts = tiresFactsOf(await readWorld(orgId, now), run);
      return { facts, observedAt: { reading: facts.reading?.at ?? null } };
    },

    // An episode the fold ended was refuted by real readings: the tire is back (GREEN). No episode at all — a version 1
    // run, or one ended over a day ago and no longer read — says nothing about the tire (GRAY).
    resolved: (f) => (f.open ? null : f.signal ? "fixed" : "not_a_problem"),

    plan(f: TiresFacts, run: OpsRunRow): readonly OpsPlannedAction[] {
      const band = f.signal && signalBand(f.signal);
      const untold = band && untoldBand(band, f.toldBands);
      if (!untold || !f.driverId || !f.signal) return [];
      return [
        {
          // The band is the step key: each band is told once per episode, and only when worse than the last.
          stepKey: untold,
          capability: notifyDriverAction.key,
          request: {
            driverId: f.driverId,
            text: tiresMessage(f, f.signal, untold),
            messageId: playbookMessageId(`tires:${run.id}:${untold}`),
            runId: run.id,
            templateKey: tiresTemplateKey(untold),
          },
          driverId: f.driverId,
        },
      ];
    },

    decisionFacts: tiresDecisionFacts,
  };
}

export function trailerTiresRuntime(readWorld: ReadTrailerTiresWorld): PlaybookRuntime<TrailerTiresFacts, TrailerTiresHold> {
  return {
    contract: trailerTiresPlaybook,

    async gather(orgId: string, run: OpsRunRow, now: Date) {
      const w = await readWorld(orgId, now);
      const lamp = run.source_id ? w.lamps.get(run.source_id) : undefined;
      const trailer = lamp?.trailerSamsaraId ? w.trailers.get(lamp.trailerSamsaraId) : undefined;
      const pulled = lamp ? lampTruck(lamp, w) : null;
      const truck = pulled?.vehicleId ? w.trucks.get(pulled.vehicleId) : undefined;
      const checkedMs = w.checkedAt ? Date.parse(w.checkedAt) : now.getTime();
      const onUntil = lamp && !lamp.stillActive && lamp.endedAt ? Date.parse(lamp.endedAt) : checkedMs;
      const facts: TrailerTiresFacts = {
        open: !!lamp && lamp.stillActive,
        lamp: lamp && w.checkedAt ? { startedAt: lamp.happenedAt, checkedAt: w.checkedAt } : null,
        minutesOn: lamp ? Math.max(0, (onUntil - Date.parse(lamp.happenedAt)) / 60_000) : 0,
        band: lamp ? atisBand(lamp, checkedMs) : "check_next_stop",
        trailerUnit: trailer?.unitNumber ?? lamp?.unitName ?? "",
        truckFrom: pulled?.from ?? null,
        truckUnit: truck?.unitNumber ?? null,
        driverId: truck?.driverId ?? null,
        carrier: w.carrier,
        toldBands: (run.source_id && w.told.get(run.source_id)) || [],
      };
      return { facts, observedAt: { lamp: w.checkedAt } };
    },

    resolved: (f) => (f.open ? null : "fixed"),

    plan(f: TrailerTiresFacts, run: OpsRunRow): readonly OpsPlannedAction[] {
      const band = untoldBand(f.band, f.toldBands);
      if (!band || !f.driverId) return [];
      return [
        {
          stepKey: band,
          capability: notifyDriverAction.key,
          request: {
            driverId: f.driverId,
            text: trailerTiresMessage({ ...f, band }),
            messageId: playbookMessageId(`trailer_tires:${run.id}:${band}`),
            runId: run.id,
            templateKey: trailerTiresTemplateKey(band),
          },
          driverId: f.driverId,
        },
      ];
    },

    decisionFacts: (f) => ({ open: f.open, gate: trailerTiresPlaybook.gate(f), band: f.band, hasDriver: !!f.driverId, told: [...f.toldBands].sort() }),
  };
}
