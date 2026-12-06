// The tire playbooks' runtimes (OPERATIONS-ORCHESTRATOR-PLAN ORC-P3, D-ORC21.2): what only the API can do around the
// pure declarations in packages/shared (`tiresPlaybook`, `trailerTiresPlaybook`) — read the facts for one run's
// episode, say whether it is over, and name the message the gate's "act" means. In Watch the runner records that
// message as `would_act` and sends nothing (D-ORC11); above Watch it goes by `messaging.notify_driver` (ORC-T1).
import {
  atisBand,
  notifyDriverAction,
  isDeadTireSensor,
  tiresMessage,
  tiresPlaybook,
  tiresTemplateKey,
  tirePositionName,
  trailerTiresMessage,
  trailerTiresPlaybook,
  trailerTiresTemplateKey,
  untoldBand,
  type TiresFacts,
  type TiresHold,
  type TrailerTiresFacts,
  type TrailerTiresHold,
} from "@silvicom/shared";
import type { OpsPlannedAction, OpsRunRow, PlaybookRuntime } from "../../../modules/ops/index.js";
import { playbookMessageId } from "../messageId.js";
import { lampTruck, tireSubjectId, type ReadTiresWorld, type ReadTrailerTiresWorld } from "./world.js";

/** The signal a truck run is started from: one `tire_pressure_episodes` row (D-ORC7's `tpms_episode`). */
export const TIRES_SOURCE_KIND = "tpms_episode";
/** A trailer run's signal: one ATIS lamp episode on the warning desk (`samsara_warnings`, D-ORC7's `samsara_warning`). */
export const TRAILER_TIRES_SOURCE_KIND = "samsara_warning";

/** D-ORC43: the facts as the decision reads them, without the clock, so an unchanged hold is not re-written. */
export function tiresDecisionFacts(f: TiresFacts): unknown {
  return { open: f.open, gate: tiresPlaybook.gate(f), band: f.episode?.band ?? null, hasDriver: !!f.driverId, told: [...f.toldBands].sort() };
}

export function tiresRuntime(readWorld: ReadTiresWorld): PlaybookRuntime<TiresFacts, TiresHold> {
  return {
    contract: tiresPlaybook,

    async gather(orgId: string, run: OpsRunRow, now: Date) {
      const w = await readWorld(orgId, now);
      const ep = run.source_id ? w.episodes.get(run.source_id) : undefined;
      const position = ep?.position ?? run.subject_id.split(":")[1] ?? "";
      const vehicleId = ep?.vehicleId ?? run.vehicle_id ?? "";
      const state = w.positions.get(tireSubjectId(vehicleId, position));
      const truck = w.trucks.get(vehicleId);
      const reading = state?.lastKpa != null && state.lastAt ? { kpa: state.lastKpa, at: state.lastAt } : null;
      const facts: TiresFacts = {
        open: !!ep && ep.endedAt === null,
        reading,
        baselineKpa: state && state.samples > 0 ? state.baselineKpa : null,
        episode: ep ? { band: ep.band, startedAt: ep.startedAt, lastLowAt: ep.lastLowAt, lowCount: ep.lowCount, minKpa: ep.minKpa, baselineKpa: ep.baselineKpa } : null,
        deadSensor: state ? isDeadTireSensor(state) : false,
        driverId: truck?.driverId ?? null,
        carrier: w.carrier,
        unitNumber: truck?.unitNumber ?? "",
        positionName: tirePositionName(position, w.axleTires.get(vehicleId)?.get(Number(/^axle(\d)/.exec(position)?.[1] ?? 0)) ?? 2),
        toldBands: (run.source_id && w.told.get(run.source_id)) || [],
      };
      return { facts, observedAt: { reading: reading?.at ?? null } };
    },

    // An episode that ended did so on two in-band readings ten minutes apart: the tire is back (GREEN). An episode
    // no longer read at all (ended over a day ago) is equally over.
    resolved: (f) => (f.open ? null : "fixed"),

    plan(f: TiresFacts, run: OpsRunRow): readonly OpsPlannedAction[] {
      const band = f.episode && untoldBand(f.episode.band, f.toldBands);
      if (!band || !f.driverId || !f.episode) return [];
      return [
        {
          // The band is the step key: each band is told once per episode, and only when worse than the last.
          stepKey: band,
          capability: notifyDriverAction.key,
          request: {
            driverId: f.driverId,
            text: tiresMessage(f, f.episode),
            messageId: playbookMessageId(`tires:${run.id}:${band}`),
            runId: run.id,
            templateKey: tiresTemplateKey(band),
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
