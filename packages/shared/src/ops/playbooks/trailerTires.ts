import { driverMessageTemplateKey, notifyDriverAction } from "../../driverMessagingContract.js";
import { FIXED_RULES, warningSeverity, type DeskWarning } from "../../followUpRules.js";
import { TIRE_ACTION, TIRE_BAND_SEVERITY, type TireBand } from "../../samsara/tirePressure.js";
import { definePlaybook, type OpsGateResult } from "../playbookContract.js";
import { TIRES_ESCALATION } from "./tires.js";

/**
 * The `trailer_tires` playbook (OPERATIONS-ORCHESTRATOR-PLAN D-ORC21.2, step ORC-P3): the trailer half of "tires".
 * Why it is its own declaration is in tires.ts. In WATCH: it records the message it would send, and sends nothing.
 *
 * ── THE SIGNAL IS THE WARNING DESK'S, NOT A SECOND COLLECTOR ───────────────────────────────────────────
 * No trailer reports a tire pressure (0 of 229 with a gateway, measured 2026-12-01). The ATIS lamp — the trailer's
 * inflation system saying it is pumping a tire that loses air — is the signal, and the warning desk already folds
 * it into lamp-on EPISODES (`samsara_warnings` source `atis`, `foldLampObservations`, merged across 30-minute
 * gaps). This playbook reads those rows through the samsara module's warning reads; it collects nothing.
 *
 * ── THE DESK'S RULE IS READ, NOT RESTATED ──────────────────────────────────────────────────────────────
 * The 10-minute minimum is the desk's `atis` rule (`minDurationMinutes`, Samsara's own lamp definition), and "on
 * four hours or more is serious" is the desk's `warningSeverity` for that rule. Both are read from FIXED_RULES
 * here, so the desk and the playbook cannot disagree about one lamp. A lamp has no pressure, so the worst it can
 * say is `stop_safe_place` — never `do_not_move_call`, which needs a reading below the floor.
 *
 * ── VERSION 2: THE LAMP TEXTS NOBODY; IT IS THE SHOP'S METER (2026-12-07) ──────────────────────────────────
 * Version 1 texted the driver for any desk episode of 10 minutes or more. Measured against what really happened
 * (orchestrator-log 2026-12-07-ORC-T1-rulings-and-signals.md, and the same day's worker audit, A1–A2):
 *   · its 25 would-texts in production (12-05 → 12-07) were 19 hook-up refills, 3 parked on power and 3 after the
 *     lamp had gone off, 0 on the road; 23 of the 25 on five trailers the trailer air verdict already flags;
 *   · over 30 days, a lamp on while the trailer moved (10 min or more) was followed by a FleetPal failure job within
 *     a week 0 times in 36 trailer-days, and every lamp signal together 14 times in 206 (7 %), against 3.5 % for any
 *     day on the same trailers. The lamp says which trailers leak; it does not say which day a driver should act.
 * So version 2 holds every lamp as `shop_meter`, final (never rechecked): one record per desk episode, no text,
 * no case. The shop hears about a leaking trailer from the trailer air verdict (`trailerAir.ts`, TA-3) through the
 * repair worker's hand-off, not from this playbook. The v1 holds stay declared so v1's recorded steps keep their
 * words. No `evidenceCarriesFrom`: the gate changed completely (D-ORC32).
 */

const ATIS_RULE = FIXED_RULES.find((r) => r.key === "atis")!;
/** The desk's own minimum for an ATIS episode, in ms (D-WD5: "lamp on > 10 min"). */
export const TRAILER_TIRES_MIN_ON_MS = ATIS_RULE.minDurationMinutes * 60_000;

export const TRAILER_TIRES_HOLDS = ["shop_meter", "atis_short", "no_truck", "no_driver", "already_told"] as const;
export type TrailerTiresHold = (typeof TRAILER_TIRES_HOLDS)[number];

export const TRAILER_TIRES_HOLD_LABELS: Readonly<Record<TrailerTiresHold, string>> = {
  shop_meter: "The tire lamp measures how much a trailer leaks — the shop's fact, never a text to the driver",
  atis_short: "The tire lamp has been on under 10 minutes",
  no_truck: "No truck is pulling the trailer (parked, or its truck is not in 360)",
  no_driver: "No driver on the trailer's truck",
  already_told: "The driver was already told about this",
};

/** Where a trailer run's truck came from (`truckFrom`). */
export type TrailerTruckFrom = "hauler" | "pairing" | "parked";

export interface TrailerTiresFacts {
  /** The lamp episode is still on. Off = the desk ended it (GREEN). */
  open: boolean;
  /**
   * When the desk's collector last read the lamps successfully (its `warnings:atis` watermark): the fact the
   * engine dates (D-ORC6). A lamp row is only as current as the last read that could have ended it.
   */
  lamp: { startedAt: string; checkedAt: string } | null;
  /** Minutes the lamp has been on, at `checkedAt`. */
  minutesOn: number;
  band: TireBand;
  trailerUnit: string;
  /**
   * The truck pulling the trailer, and its driver. Where that came from (Q-BD2, ORC-T1 v2 step T1-9): the lamp's
   * recorded hauler (`hauler`, GPS co-movement over the lamp's own window) once the desk has answered it, else the
   * trailer's current pairing (`pairing`) for the half hour before that; `parked` = the hauler was asked and no
   * truck moved with the trailer, so nobody is told. Null = no lamp.
   */
  truckFrom: TrailerTruckFrom | null;
  truckUnit: string | null;
  driverId: string | null;
  carrier: string;
  toldBands: readonly TireBand[];
}

/** The band an ATIS episode carries: the desk's severity for it, in the tires table's words. */
export function atisBand(w: DeskWarning, nowMs: number): TireBand {
  return warningSeverity(ATIS_RULE, [w], nowMs) === "high" ? "stop_safe_place" : "check_next_stop";
}

/** Version 2: every lamp is the shop's meter (header). */
function gate(_facts: TrailerTiresFacts): OpsGateResult<TrailerTiresHold> {
  return { hold: "shop_meter" };
}

export function trailerTiresMessage(f: Pick<TrailerTiresFacts, "carrier" | "trailerUnit" | "minutesOn" | "band">): string {
  const who = f.carrier.trim() || "Your carrier";
  return `${who}: the tire-pressure lamp on trailer ${f.trailerUnit} has been on ${Math.floor(f.minutesOn)} min — a trailer tire is losing air. Please ${TIRE_ACTION[f.band]}. Reply STOP to end.`;
}

export const trailerTiresTemplateKey = (band: TireBand): string => driverMessageTemplateKey("maintenance", `trailer_tires.${band}`);

export const trailerTiresPlaybook = definePlaybook<TrailerTiresFacts, TrailerTiresHold, { band: TireBand }>({
  key: "trailer_tires",
  label: "Trailer tire lamp",
  version: 2,
  signals: ["samsara_warnings:atis"],
  // The desk reads lamps every five minutes; six missed reads is a stalled collector, and the run holds on it.
  facts: [{ key: "lamp", maxAgeMs: 30 * 60_000, source: "samsara_atis" }],
  holdReasons: TRAILER_TIRES_HOLDS,
  // `shop_meter` is final: a lamp that stays on is still the shop's, so there is nothing to look at again.
  recheckHolds: TRAILER_TIRES_HOLDS.filter((h) => h !== "shop_meter"),
  holdRecheckMin: 5,
  holdLabels: TRAILER_TIRES_HOLD_LABELS,
  gate,
  // As `tires` (tires.ts): `notify_driver`, version 1 — no run of the earlier declaration ever existed.
  actions: [notifyDriverAction.key],
  recheckAfterMin: 30,
  // A lamp can say two bands: one message for each at most.
  maxAttempts: 2,
  escalation: TIRES_ESCALATION,
  caseCategory: ATIS_RULE.category,
  severityOf: (s) => TIRE_BAND_SEVERITY[s.band],
  weeklyReport: { metrics: ["lamp_episodes", "would_message", "holds_by_reason", "unpaired_trailers"] },
  limits: {
    perDriverPerDay: 2,
    // ESTIMATE: 121 trailers lit the lamp within a week (2026-12-01); every one of them at both bands in one day is
    // ~240. Past 250 is a detector bug.
    perOrgPerDay: 250,
  },
});
