import type { CalendarDay } from "../../calendarDay.js";
import type { TireSignalEpisode } from "../../samsara/tireStateSchema.js";
import type { TrailerAirStanding } from "../../samsara/trailerAir.js";
import { isTiresRunKind, signalBand, tireSignalFactOf, TIRE_TEXT_LOSS } from "./tires.js";

/**
 * What the tire workers hand to the repair worker (ORC-T1 → REPAIR-WORKER-PLAN; contract
 * `orchestrator-log/2026-12-08-ORC-T1-shop-handoff.md`, ruled D-RW42/D-RW43). Pure: no reads, no clock. The road
 * worker's detector (RW-R1t, lane R) reads the rows through the `samsara` module's exported readers, calls these
 * functions, and opens or updates the unit's ONE breakdown case through 0740's `open_breakdown_as_policy` under
 * `policy:repairs`, `opened_from = tire_worker`. The tire workers never write `breakdowns` and never write FleetPal.
 *
 * ── WHICH FACTS, AND WHY ONLY THESE FIVE (D-RW42, D-RW44) ──────────────────────────────────────────────────────────
 *   truck_flat                     an open `flat` episode — the fold's confirmed flat (`tirePoll.ts`).
 *   truck_air_loss                 an open `air_loss` episode the `tires` gate would text: compared with the truck's
 *                                  other tires, and at or past the 20 % line (`signalBand`, T1-Q1). Below it the
 *                                  replay could not tell a leak from noise (5 of 10 at ≥ 15 % were on trucks the shop
 *                                  never touched), so one-off small losses are not handed over.
 *   trailer_leak                   the 14-day verdict's measured leak (`trailerAir.ts`).
 *   trailer_refill_never_finishes  the verdict's "lit at almost every hook-up, dark only at the unhook".
 *   truck_dead_sensor_after_tire_job  an open `dead_sensor` episode that opened within TIRE_DEAD_AFTER_JOB_MS after
 *                                  a FleetPal tire job on the truck (`isTireJobText`): the sensor died when the tire
 *                                  was worked on, so the shop that touched it is the one to fix it. Scored on the
 *                                  replay corpus (`shopKindTable`, ORC-T1 shop-kinds score): 5 of 7 dead-sensor trucks'
 *                                  episodes opened in the week after a tire job; ruled YES by the owner (D-RW44).
 * Not handed over: a plain `dead_sensor` (no tire job before it — a battery or a lost sensor, not shop work),
 * `slow_leak` (HQ3: mostly on trucks the shop never touched) and `hot_wheel` (HQ5: brakes, hubs and bearings are
 * not in the corpus, so it cannot be scored). Adding one is a change to this file, after its score.
 *
 * ── THE KEY DECIDES REOPENING (D-RW38) ─────────────────────────────────────────────────────────────────────
 * The door returns the case already carrying a `source_kind` + `source_id`, open or closed, and records nothing.
 *   truck:   `tire_signal_episode` / the episode id. A tire that comes back after a repair is a new episode.
 *   trailer: `trailer_air_streak` / `<trailerId>:<kind>:<first day of the unbroken bad run>`. While the trailer stays
 *            bad the key stays the same, so a person's close stands; after it clears and goes bad again it is new.
 *            Without the streak day, the rolling verdict would be a new signal every day.
 *
 * ── WHAT IT DOES NOT DECIDE ────────────────────────────────────────────────────────────────────────────────
 *   · Whether the shop already has the tire (a FleetPal tire job): that is the road worker's research (D-RW12).
 *   · When the case closes (RW-R5). The facts that clear it: an episode's `endedAt`; a trailer standing whose
 *     `…Since` is null again.
 *   · `told` (the texts `tires` already sent), which the 12-08 proposal listed: those are the `tires` run's own
 *     ops steps, which the ops harness owns and RW-R3's turn reads. A copy here would be a second source.
 */

export const TIRE_HANDOFF_KINDS = [
  "truck_flat",
  "truck_air_loss",
  "truck_dead_sensor_after_tire_job",
  "trailer_leak",
  "trailer_refill_never_finishes",
] as const;
export type TireHandoffKind = (typeof TIRE_HANDOFF_KINDS)[number];

/** The door's `signal.source_kind` values (0740: `^[a-z][a-z0-9_]*$`). */
export const TIRE_HANDOFF_SOURCE_KINDS = ["tire_signal_episode", "trailer_air_streak"] as const;
export type TireHandoffSourceKind = (typeof TIRE_HANDOFF_SOURCE_KINDS)[number];

/**
 * A dead sensor is "after a tire job" when it opened at most this long after the job's order was opened — the window
 * the HQ4 score counted (`shopKindTable`'s `afterJob`, which reads this constant), so the rule and its evidence agree.
 */
export const TIRE_DEAD_AFTER_JOB_MS = 7 * 86_400_000;

/** Each handed-over fact's JSON stays under this, well inside 0681's 4 KB event payload. */
export const TIRE_HANDOFF_MAX_BYTES = 1_024;

export type TireHandoffFacts = Readonly<Record<string, number | string | boolean | null>>;

export type TireHandoff =
  | {
      unit: { kind: "truck"; vehicleId: string };
      kind: "truck_flat" | "truck_air_loss" | "truck_dead_sensor_after_tire_job";
      sourceKind: "tire_signal_episode";
      sourceId: string;
      /** When the episode started (ISO instant) — the door's `signal.at`. */
      since: string;
      facts: TireHandoffFacts;
    }
  | {
      unit: { kind: "trailer"; trailerId: string };
      kind: "trailer_leak" | "trailer_refill_never_finishes";
      sourceKind: "trailer_air_streak";
      sourceId: string;
      /** The first org-zone calendar day of the bad run. */
      since: CalendarDay;
      facts: TireHandoffFacts;
    };

const round = (x: number | null, places: number): number | null => (x === null ? null : Math.round(x * 10 ** places) / 10 ** places);

/** The open truck episodes the shop is told about (header). Ended episodes and every other kind are skipped. */
export function truckTireHandoffs(episodes: readonly TireSignalEpisode[]): TireHandoff[] {
  const out: TireHandoff[] = [];
  for (const ep of episodes) {
    if (ep.endedAt !== null || !isTiresRunKind(ep.kind)) continue;
    const s = tireSignalFactOf({ ...ep, kind: ep.kind });
    if (s.kind === "air_loss" && !s.commonModeChecked) continue;
    if (signalBand(s) === null) continue;
    out.push({
      unit: { kind: "truck", vehicleId: ep.vehicleId },
      kind: s.kind === "flat" ? "truck_flat" : "truck_air_loss",
      sourceKind: "tire_signal_episode",
      sourceId: ep.id,
      since: ep.startedAt,
      facts: {
        positions: [...ep.positions].sort().join(","),
        lastAt: ep.lastAt,
        lossNow: round(s.lossNow, 3),
        peak: round(s.peak, 3),
        gaugeNowKpa: round(s.gaugeNowKpa, 1),
        gaugeUsualKpa: round(s.gaugeUsualKpa, 1),
      },
    });
  }
  return out;
}

/**
 * The open dead sensors that died after the shop worked on the truck's tires (D-RW44). `tireJobs` is when each truck's
 * FleetPal tire jobs were opened, by vehicle id — the api's `readTruckTireJobs`, read from TIRE_DEAD_AFTER_JOB_MS before
 * the earliest open episode. The newest job before the episode is the one named. Every other kind is skipped.
 */
export function truckDeadSensorHandoffs(
  episodes: readonly TireSignalEpisode[],
  tireJobs: ReadonlyMap<string, readonly string[]>,
): TireHandoff[] {
  const out: TireHandoff[] = [];
  for (const ep of episodes) {
    if (ep.endedAt !== null || ep.kind !== "dead_sensor") continue;
    const started = Date.parse(ep.startedAt);
    const before = (tireJobs.get(ep.vehicleId) ?? []).filter((at) => {
      const t = Date.parse(at);
      return t <= started && started - t <= TIRE_DEAD_AFTER_JOB_MS;
    });
    if (!before.length) continue;
    const tireJobAt = before.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));
    out.push({
      unit: { kind: "truck", vehicleId: ep.vehicleId },
      kind: "truck_dead_sensor_after_tire_job",
      sourceKind: "tire_signal_episode",
      sourceId: ep.id,
      since: ep.startedAt,
      facts: { positions: [...ep.positions].sort().join(","), lastAt: ep.lastAt, tireJobAt },
    });
  }
  return out;
}

/** The trailers the shop is told about: one hand-off per verdict that is true on the standing's day. */
export function trailerTireHandoffs(standings: readonly TrailerAirStanding[]): TireHandoff[] {
  const out: TireHandoff[] = [];
  for (const st of standings) {
    const v = st.verdict;
    const facts: TireHandoffFacts = {
      asOfDay: st.asOfDay,
      days: v.days,
      hookups: v.hookups,
      litHookups: v.litHookups,
      refillsFinished: v.refillsFinished,
      refillMedianMin: round(v.refillMedianMin, 1),
      refillP90Min: round(v.refillP90Min, 1),
      refillMedianFirstHalfMin: round(v.refillMedianFirstHalfMin, 1),
      refillMedianSecondHalfMin: round(v.refillMedianSecondHalfMin, 1),
      refillsUnhooked: v.refillsUnhooked,
      unhookedShare: round(v.unhookedShare, 3),
      onRoadEpisodes: v.onRoadEpisodes,
    };
    const unit = { kind: "trailer" as const, trailerId: st.trailerId };
    if (st.leakSince !== null) {
      out.push({ unit, kind: "trailer_leak", sourceKind: "trailer_air_streak", sourceId: `${st.trailerId}:trailer_leak:${st.leakSince}`, since: st.leakSince, facts });
    }
    if (st.refillNeverFinishesSince !== null) {
      const since = st.refillNeverFinishesSince;
      out.push({ unit, kind: "trailer_refill_never_finishes", sourceKind: "trailer_air_streak", sourceId: `${st.trailerId}:trailer_refill_never_finishes:${since}`, since, facts });
    }
  }
  return out;
}

/**
 * A truck hand-off is made however old its newest reading (MAIN's audit ruling on T1#3, 2026-12-09: a parked truck's
 * flat is still a flat), so the summary always says when the tire last reported — the shop reads its age, nothing
 * hides it. UTC, because this pure function has no org zone; the instant is in `facts.lastAt` for a reader that has one.
 */
function lastRead(at: TireHandoffFacts[string] | undefined): string {
  return typeof at === "string" && Number.isFinite(Date.parse(at)) ? `Last read ${new Date(Date.parse(at)).toISOString().slice(0, 16).replace("T", " ")} UTC.` : "Last read: unknown.";
}

/**
 * The one sentence the shop is shown, owned here so no reader claims more than the data says: "refill never
 * finishes" is a lamp, valve or wiring fault OR a leak too big for the system, and the data cannot tell which
 * (study §8), so it never says "leak".
 */
export function tireHandoffSummary(h: TireHandoff): string {
  const f = h.facts;
  switch (h.kind) {
    case "truck_flat":
      return `A tire reads flat (${f.positions}). ${lastRead(f.lastAt)}`;
    case "truck_air_loss":
      return `A tire is ${Math.round(Number(f.lossNow ?? f.peak ?? 0) * 100)}% below the truck's other tires (${f.positions}); the line for telling the shop is ${Math.round(TIRE_TEXT_LOSS * 100)}%. ${lastRead(f.lastAt)}`;
    case "truck_dead_sensor_after_tire_job":
      return `A tire sensor stopped reporting after a tire job (${f.positions}; job opened ${String(f.tireJobAt).slice(0, 10)}): check the sensor was refitted. ${lastRead(f.lastAt)}`;
    case "trailer_leak":
      return `The trailer's tires lose air while it is parked: over ${f.days} days its tire inflation system took a median of ${f.refillMedianMin} minutes to refill after hook-up (${f.refillsFinished} refills).`;
    case "trailer_refill_never_finishes":
      return `The tire lamp stays on whenever this trailer is connected (over ${f.days} days, ${f.refillsUnhooked} of ${Number(f.refillsUnhooked) + Number(f.refillsFinished)} hook-up refills went dark only when it was unhooked): check the lamp and the inflation system.`;
  }
}
