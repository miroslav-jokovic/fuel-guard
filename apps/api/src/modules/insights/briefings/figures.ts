import type { SupabaseClient } from "@supabase/supabase-js";
import { FOLLOW_UP_CATEGORIES, samsaraFeedPulse, type BriefingFuelProblems, type BriefingOrgFigures, type BriefingPeriod, type UserRole } from "@silvicom/shared";
import type { Env } from "../../../env.js";
import { countOpenByCategory } from "../../followups/index.js";
import { readOnCallTextGaps } from "../../messaging/index.js";
import { readFindingsSummary } from "../../fuel-spend/index.js";
import { readFleetIdleVerdict, readIdleTruckBoard } from "../../idle/index.js";
import { readSamsaraFeedHealth } from "../../samsara/index.js";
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

export type BriefingFigure = "idle" | "tires" | "fuel problems" | "follow-ups" | "data feeds" | "on-call numbers";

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
): Promise<BriefingOrgFigures> {
  const distinctRoles = [...new Set(roles)];
  const [board, previous, tires, fuel, followUpsOpen, feeds, onCall] = await Promise.all([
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
  };
}
