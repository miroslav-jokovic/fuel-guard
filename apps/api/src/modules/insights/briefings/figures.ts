import type { SupabaseClient } from "@supabase/supabase-js";
import {
  FOLLOW_UP_CATEGORIES,
  briefingAutomationsWindow,
  briefingShadowDaysWindow,
  dayRangeInstants,
  samsaraFeedPulse,
  switchPosition,
  type BriefingFuelProblems,
  type BriefingOrgAutomations,
  type BriefingOrgFigures,
  type BriefingOrgShadow,
  type BriefingPeriod,
  type ShadowComparison,
  type UserRole,
} from "@silvicom/shared";
import type { Env } from "../../../env.js";
import { countOpenByCategory } from "../../followups/index.js";
import { readOnCallTextGaps } from "../../messaging/index.js";
import { readFindingsSummary } from "../../fuel-spend/index.js";
import { readFleetIdleVerdict, readIdleTruckBoard } from "../../idle/index.js";
import { readSamsaraFeedHealth } from "../../samsara/index.js";
import { readShadowCount, readWorkerWeeks } from "../../ops/index.js";
import { orgTimezone } from "../../org/index.js";
import { readBriefingTires } from "./tireFigures.js";

/**
 * An operations briefing's figures, read once per org per run (OPERATIONS-ORCHESTRATOR-PLAN D-ORC25, ORC-R1).
 *
 * ── EVERY FIGURE IS A PAGE'S FIGURE (D-AIN4) ──────────────────────────────────────────────────────────
 * Each read below is the function the page it describes is served from, called with the page's own
 * arguments, and its answer is copied, never recomputed:
 *  · Idling — `readIdleTruckBoard` for the briefing's days: the Idling page's fleet verdict AND its Trucks
 *    tab, with the drivers each truck's idle was attributed to (one read, so the headline and the list under
 *    it cannot disagree); `readFleetIdleVerdict` for the equal window before them.
 *  · Tires — `readBriefingTires` (tireFigures.ts): the desk's own tire warnings, named by the roster.
 *  · Fuel problems — `readFindingsSummary`, `GET /fueling/findings/summary`, per ROLE because that route
 *    answers per role: an accountant is counted only money findings.
 *  · Follow-ups — `countOpenByCategory`, the desk's tab badges, over every category.
 *  · Data feeds — `readSamsaraFeedHealth` projected by `samsaraFeedPulse`, exactly `/samsara/feed-pulse`.
 *  · On-call numbers — `readOnCallTextGaps`, Settings › Notifications' own list of the on-call people an urgent
 *    text cannot reach (Q-ORC21), by name.
 *  · Automations — `readWorkerWeeks` (ops/weekReads.ts), D-ORC58's six figures per AI worker straight off the
 *    engine's step records, over the seven carrier days ending on the period's last day (ORC-R5). The workers are
 *    the runner's own list (`BriefingWorker`, handed in by orchestration/opsRegistry.ts), never a copy of it.
 *  · Shadow — ORC-I2, for each worker whose switch stands at Shadow: the period's per-stop comparison is the
 *    worker's OWN reader (`BriefingWorker.compare`, lane P's, registered beside its playbook), called and copied;
 *    its fallback turns and AI cost are `readWorkerWeeks` over the period; the weekly line's Shadow days are
 *    `readShadowDays` (ops/shadowDays.ts). Nothing here decides what "agreed" means.
 * `figures.test.ts` holds each of them to the page's answer ("puts the page's own numbers in the email, unchanged").
 *
 * ── A FIGURE THAT FAILS STOPS THE BRIEFING ────────────────────────────────────────────────────────────
 * D-ORC25: "a briefing whose figures fail to compute is not sent; the office gets the failure." So nothing
 * here degrades to a zero or a gap: a failed read throws `BriefingFiguresError` naming the figure, and
 * the run tells the recipients instead of mailing them a briefing with a hole in it. `readSamsaraFeedHealth`
 * catches its own errors (a settings card must still render), so its `error` is turned back into a throw.
 *
 * ORG-SCOPED: the service role bypasses RLS; every reader above filters `org_id` itself.
 */

export type BriefingFigure = "idle" | "tires" | "fuel problems" | "follow-ups" | "data feeds" | "on-call numbers" | "automations" | "shadow comparison";

/** A playbook the runner loads WITH an AI worker (D-ORC58 measures workers): its key and its name. */
export interface BriefingWorker {
  key: string;
  label: string;
  /**
   * ORC-I2: the worker's per-stop comparison of what it would have done in Shadow against what the old rule did, over
   * [start, endExclusive) — its playbook's own reader (lane P owns what a stop is and what "agreed" means). Absent
   * until that lane registers one; the email then says there is no comparison yet.
   */
  compare?: (orgId: string, start: string, endExclusive: string) => Promise<ShadowComparison>;
  /**
   * D-ORC111: the instant the release that put this worker in Shadow went live on production (opsRegistry.ts
   * `OPS_SHADOW_COUNTS_FROM`). Absent = no release is named yet, and the weekly line says the days are not counted.
   */
  shadowSince?: string;
}

async function readAutomations(admin: SupabaseClient, orgId: string, period: BriefingPeriod, workers: readonly BriefingWorker[]): Promise<BriefingOrgAutomations> {
  const days = briefingAutomationsWindow(period);
  if (workers.length === 0) return { ...days, workers: [] };
  const range = dayRangeInstants(days.from, days.to, await orgTimezone(admin, orgId));
  const weeks = await readWorkerWeeks(admin, orgId, workers.map((w) => w.key), range.start, range.endExclusive);
  return {
    ...days,
    workers: workers.map((w) => {
      const { mode, aiCostMicroUsd, ...counts } = weeks.get(w.key)!;
      return { key: w.key, label: w.label, position: switchPosition(mode), ...counts, aiCostUsd: aiCostMicroUsd / 1_000_000 };
    }),
  };
}

async function readShadow(admin: SupabaseClient, orgId: string, period: BriefingPeriod, workers: readonly BriefingWorker[]): Promise<BriefingOrgShadow> {
  const days = { from: period.from, to: period.to };
  if (workers.length === 0) return { ...days, workers: [] };
  const zone = await orgTimezone(admin, orgId);
  const range = dayRangeInstants(period.from, period.to, zone);
  const figures = await readWorkerWeeks(admin, orgId, workers.map((w) => w.key), range.start, range.endExclusive);
  const inShadow = workers.filter((w) => switchPosition(figures.get(w.key)!.mode) === "shadow");
  const back = briefingShadowDaysWindow(period);
  return {
    ...days,
    workers: await Promise.all(
      inShadow.map(async (w) => {
        const f = figures.get(w.key)!;
        // D-ORC118: the same reader, asked per window, is what stops the count — no second definition of a wrong fact.
        const wrongFacts = w.compare ? (start: string, end: string) => w.compare!(orgId, start, end).then((c) => c.wrongFacts) : undefined;
        const [c, shadowDays] = await Promise.all([
          w.compare ? w.compare(orgId, range.start, range.endExclusive) : null,
          period.kind !== "weekly"
            ? null
            : w.shadowSince
              ? readShadowCount(admin, orgId, w.key, back.from, back.to, zone, w.shadowSince, wrongFacts)
              : { counted: 0, since: null, wrongFactOn: null },
        ]);
        const comparison = c ? { agreed: c.agreed, workerOnly: c.workerOnly, ruleOnly: c.ruleOnly, wrongFacts: c.wrongFacts ?? null, dangerousMisses: c.dangerousMisses ?? null } : null;
        return { key: w.key, label: w.label, comparison, fallbackTurns: f.fallbackTurns, aiCostUsd: f.aiCostMicroUsd / 1_000_000, shadowDays };
      }),
    ),
  };
}

export class BriefingFiguresError extends Error {
  constructor(
    readonly figure: BriefingFigure,
    cause: unknown,
  ) {
    super(`${figure}: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = "BriefingFiguresError";
  }
}

const named = <T>(figure: BriefingFigure, p: Promise<T>): Promise<T> =>
  p.catch((e: unknown) => {
    throw new BriefingFiguresError(figure, e);
  });

export async function readBriefingFigures(
  admin: SupabaseClient,
  env: Env,
  orgId: string,
  period: BriefingPeriod,
  /** The roles of the people this briefing goes to: the fuel-problems summary is read once per role. */
  roles: readonly UserRole[],
  now: Date = new Date(),
  /** The runner's AI workers (ORC-R5); none = no Automations block. */
  workers: readonly BriefingWorker[] = [],
): Promise<BriefingOrgFigures> {
  const distinctRoles = [...new Set(roles)];
  const [board, previous, tires, fuel, followUpsOpen, feeds, onCall, automations, shadow] = await Promise.all([
    named("idle", readIdleTruckBoard(admin, orgId, period.from, period.to)),
    named("idle", readFleetIdleVerdict(admin, orgId, period.previous.from, period.previous.to)),
    named("tires", readBriefingTires(admin, orgId, period, now)),
    named(
      "fuel problems",
      Promise.all(distinctRoles.map(async (role) => [role, await readFindingsSummary(admin, orgId, role, now)] as const)),
    ),
    named("follow-ups", countOpenByCategory(admin, orgId, FOLLOW_UP_CATEGORIES)),
    named(
      "data feeds",
      readSamsaraFeedHealth(admin, env, orgId, now).then((h) => {
        if (h.error) throw new Error(h.error);
        return samsaraFeedPulse(h.feeds);
      }),
    ),
    named("on-call numbers", readOnCallTextGaps(admin, orgId)),
    named("automations", readAutomations(admin, orgId, period, workers)),
    named("shadow comparison", readShadow(admin, orgId, period, workers)),
  ]);
  const fuelProblemsByRole: Partial<Record<UserRole, BriefingFuelProblems>> = {};
  for (const [role, s] of fuel) fuelProblemsByRole[role] = { open: s.open, recoveredThisQuarter: s.recoveredThisQuarter, quarterFrom: s.quarterFrom };
  const idleTrucks =
    board?.trucks.map((t) => ({ unit: t.unit, drivers: board.driversByVehicle.get(t.vehicleId) ?? [], idleH: t.idleH, avoidableH: t.avoidableH, avoidableUsd: t.avoidableUsd, idlePct: t.idlePct, judged: t.confident })) ?? null;
  return {
    idle: { current: board?.fleet ?? null, previous },
    idleTrucks,
    tires,
    fuelProblemsByRole,
    followUpsOpen,
    connectors: feeds,
    onCallWithoutNumber: onCall.map((g) => g.name),
    automations,
    shadow,
  };
}
