import { resolveSectionAccess } from "./auth.js";
import { shiftDay, type CalendarDay, type WallClock } from "./calendarDay.js";
import type { UserRole } from "./constants.js";
import { formatDisplayDate } from "./displayDate.js";
import { REPAIRS_PLAYBOOK_KEY } from "./ops/playbooks/repairsSignals.js";
import { FOLLOW_UP_CATEGORY_LABELS } from "./followUpContract.js";
import { FOLLOW_UP_CATEGORIES, type FollowUpCategory } from "./followUpRules.js";
import type { FleetIdleVerdict } from "./idleBreakdown.js";
import type { SamsaraFeedPulse } from "./samsara/feedHealth.js";
import { SURFACES } from "./surfaceCatalogue.js";
import { surfaceAllowed } from "./surfaces.js";
import type { AlertMember } from "./alertRouting.js";
import type { BriefingShadowWorker, BriefingTiresView, BriefingView, BriefingWorkerWeek } from "./briefingsContract.js";
import { OPS_SHADOW_DAYS_NEEDED } from "./ops/modes.js";
import { briefingIdleTrucksView, idleTruckFacts, tireFacts, type BriefingIdleTruck } from "./briefingDetail.js";

/**
 * Operations briefings — the pure half (OPERATIONS-ORCHESTRATOR-PLAN D-ORC25, ORC-R1).
 *
 * ── COMPUTED, THEN WRITTEN ────────────────────────────────────────────────────────────────────────────
 * Every figure comes from the function the page it describes is served from (D-AIN4: an AI figure is a
 * page figure), read once per org by `apps/api/src/modules/insights/briefings/figures.ts`. This file
 * decides only three things, none of which a page decides for it:
 *  · WHICH DAYS a briefing covers, on the carrier's calendar (`briefingPeriod`);
 *  · WHAT ONE PERSON may be shown of those figures (`briefingViewFor`) — the same screen and section
 *    answers their own sign-in would get, so an email never carries a number its reader could not open;
 *  · the FACT LINES the model writes around, and the check that its prose quotes no number that is not
 *    in them (`proseQuotesOnlyFacts`). A model that invents or rounds a figure is replaced by the plain
 *    text, never shown (D-ORC23).
 */

export const BRIEFING_KINDS = ["daily", "weekly"] as const;
export type BriefingKind = (typeof BRIEFING_KINDS)[number];

/** The alert route each briefing is sent on (briefingAlerts.ts) — its key is also its bell category. */
export const BRIEFING_ALERT = { daily: "ops_briefing_daily", weekly: "ops_briefing_weekly" } as const satisfies Record<BriefingKind, string>;
export type BriefingAlertKey = (typeof BRIEFING_ALERT)[BriefingKind];
export const BRIEFING_ALERT_KEYS: readonly BriefingAlertKey[] = [BRIEFING_ALERT.daily, BRIEFING_ALERT.weekly];

/** The Briefings page; the alerts above reach only people who can open it. */
export const BRIEFING_SURFACE = "ops.briefings";

/**
 * Q-ORC11: 07:00 on the carrier's clock. Every hour from 07:00 to 11:59, not once at 07:00, so a deploy
 * or a crash in that hour delays the briefing and never loses it (the ads brief's rule, F1b). Past noon a
 * "morning" briefing is not sent at all: the office has started its day without it, and the failure bell
 * already told them why.
 */
export const BRIEFING_FIRST_HOUR = 7;
export const BRIEFING_LAST_HOUR = 11;

/** Monday, as `Date.getUTCDay()` counts. */
const MONDAY = 1;

export interface BriefingPeriod {
  kind: BriefingKind;
  from: CalendarDay;
  to: CalendarDay;
  /** The window before it, of equal length: yesterday's day before, last week's week before. */
  previous: { from: CalendarDay; to: CalendarDay };
  /** "Tuesday 12/01/2026" or "Week of 11/23/2026 – 11/29/2026". */
  label: string;
}

const weekday = (day: CalendarDay): number => {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

/**
 * The days a briefing sent on `today` covers. Daily: yesterday, a whole carrier day, so its figures are
 * the Idling page's for that one day. Weekly: the last whole Monday-to-Sunday week before `today` — the
 * weeks Ask 360's `by=week` and the Idling page's week view use (`assistantWeeksIn`).
 */
export function briefingPeriod(kind: BriefingKind, today: CalendarDay): BriefingPeriod {
  if (kind === "daily") {
    const day = shiftDay(today, -1);
    return { kind, from: day, to: day, previous: { from: shiftDay(day, -1), to: shiftDay(day, -1) }, label: `${WEEKDAY_NAMES[weekday(day)]} ${formatDisplayDate(day)}` };
  }
  const dow = weekday(today);
  const lastSunday = shiftDay(today, -(dow === 0 ? 7 : dow));
  const from = shiftDay(lastSunday, -6);
  return {
    kind,
    from,
    to: lastSunday,
    previous: { from: shiftDay(from, -7), to: shiftDay(from, -1) },
    label: `Week of ${formatDisplayDate(from)} – ${formatDisplayDate(lastSunday)}`,
  };
}

/** Is `kind` due at this wall-clock moment on the carrier's calendar day `today`? */
export function briefingDue(kind: BriefingKind, clock: Pick<WallClock, "hour">, today: CalendarDay): boolean {
  if (clock.hour < BRIEFING_FIRST_HOUR || clock.hour > BRIEFING_LAST_HOUR) return false;
  return kind === "daily" || weekday(today) === MONDAY;
}

/**
 * The once-per-period key the delivery ledger claims for each person (`queue_notification_delivery`
 * stores it as `email:<key>`), so the hourly repeats from 07:00 to 11:59 send nothing twice.
 */
export const briefingDedupeKey = (kind: BriefingKind, orgId: string, period: Pick<BriefingPeriod, "from" | "to">): string =>
  `ops_briefing:${kind}:${orgId}:${period.from}:${period.to}`;

// ── what is read once per org (figures.ts) ─────────────────────────────────────────────────────────────

export interface BriefingFuelProblems {
  open: number | null;
  recoveredThisQuarter: number | null;
  quarterFrom: string;
}

export interface BriefingOrgFigures {
  /** The Idling page's fleet verdict for the period and the one before; null where it shows "no idle data". */
  idle: { current: FleetIdleVerdict | null; previous: FleetIdleVerdict | null };
  /** Fuel problems' summary tiles, per role: `readFindingsSummary` answers per role, as its route does. */
  fuelProblemsByRole: Partial<Record<UserRole, BriefingFuelProblems>>;
  /** The Follow-ups desk's tab badges: open follow-ups per category (`countOpenByCategory`). */
  followUpsOpen: Record<FollowUpCategory, number>;
  /** Samsara's feed pulse — the projection every member may read (`/samsara/feed-pulse`, Q-SAM7). */
  connectors: readonly SamsaraFeedPulse[];
  /** Q-ORC21: the on-call people without a confirmed number, by name — Settings › Notifications' own list. */
  onCallWithoutNumber: readonly string[];
  /** The Trucks tab's rows with their drivers (`readIdleTruckBoard`); null where it shows "no idle data". */
  idleTrucks: readonly BriefingIdleTruck[] | null;
  /** The tire list, grouped per unit (`briefingTiresView`) — the same for every reader who may see it. */
  tires: BriefingTiresView;
  /**
   * D-ORC58, per AI worker the runner loads, over `briefingAutomationsWindow(period)` — the engine's step records
   * (`ops/weekReads.ts`), with the dollars unrounded to the cent; the view hides them from a reader without
   * `accounting`. Empty `workers` when no playbook has a worker.
   */
  automations: BriefingOrgAutomations;
  /** ORC-I2: the workers standing in Shadow, over the period itself; empty `workers` when none does. */
  shadow: BriefingOrgShadow;
}

/** The per-stop comparison a worker's own reader answers (lane P's; ORC-I2). Each stop is counted once. */
export interface ShadowComparison {
  /** Stops where the worker and the old rule decided alike. */
  agreed: number;
  /** Stops where only the worker would have acted. */
  workerOnly: number;
  /** Stops where only the old rule acted. */
  ruleOnly: number;
  /**
   * D-ORC118: would-be texts and calls whose driver, pairing, truck, place, idle minutes or duty status did not match
   * the records for that instant (lane P's wrong-fact check). The bar is zero; one stops the Shadow-day count.
   * Optional only so a reader that does not check yet says nothing rather than a false zero.
   */
  wrongFacts?: number;
  /** Facts the records hold nothing for at that instant (no pairing, no ELD segment): reported, not counted as wrong. */
  unverifiedFacts?: number;
  /**
   * The worker's one-sided bar, where it has one (Q14, lane R): the road worker's `can_wait` on a case a person sent to
   * a shop or a tow (D-RW13) — the miss that strands a truck. Shown like `wrongFacts`, bar zero; optional so a worker
   * without such a bar says nothing rather than a false zero.
   */
  dangerousMisses?: number;
}

/**
 * What a worker's comparison counts and what it is compared with, in the email's words. Idling counts stops against
 * the old rule (IDLE-TEXTS); the road worker replaces no rule, so it counts cases against what a PERSON did with them
 * (Q14) — "3 stops where it and the old rule decided alike" would be false of it. Keyed by playbook key.
 */
export interface ShadowComparisonTerms {
  one: string;
  many: string;
  other: string;
}
const RULE_TERMS: ShadowComparisonTerms = { one: "stop", many: "stops", other: "the old rule" };
const SHADOW_COMPARISON_TERMS: Readonly<Record<string, ShadowComparisonTerms>> = {
  [REPAIRS_PLAYBOOK_KEY]: { one: "case", many: "cases", other: "a person" },
};
export const shadowComparisonTerms = (workerKey: string): ShadowComparisonTerms => SHADOW_COMPARISON_TERMS[workerKey] ?? RULE_TERMS;

export interface BriefingOrgShadow {
  from: CalendarDay;
  to: CalendarDay;
  workers: readonly (Omit<BriefingShadowWorker, "aiCostUsd"> & { aiCostUsd: number })[];
}

/** The weekly line's look-back for `readShadowDays` (ORC-I2): long enough that 3 days are seen once they exist. */
export const briefingShadowDaysWindow = (period: Pick<BriefingPeriod, "to">): { from: CalendarDay; to: CalendarDay } => ({ from: shiftDay(period.to, -27), to: period.to });

export interface BriefingOrgAutomations {
  from: CalendarDay;
  to: CalendarDay;
  workers: readonly (Omit<BriefingWorkerWeek, "aiCostUsd"> & { aiCostUsd: number })[];
}

/**
 * D-ORC58 is a WEEKLY measure ("per worker per week"), carried in the daily email: so both briefings show the seven
 * carrier days ending on the period's last day. For the weekly briefing that is its own Monday-to-Sunday week; for the
 * daily one it is the week to yesterday, which moves a day each morning.
 */
export const briefingAutomationsWindow = (period: Pick<BriefingPeriod, "to">): { from: CalendarDay; to: CalendarDay } => ({ from: shiftDay(period.to, -6), to: period.to });

const surface = (key: string) => {
  const s = SURFACES.find((x) => x.key === key);
  if (!s) throw new Error(`briefings: no screen "${key}" in the catalogue`);
  return s;
};

/** The screens whose figures a briefing carries — the page each block's link opens. */
export const BRIEFING_PAGES = {
  idle: "safety.idling",
  fuelProblems: "fuel.exceptions",
  followUps: "maintenance.follow-ups",
  /** Where an on-call number is confirmed or a code sent (Q-ORC21). */
  notifications: "admin.settings.notifications",
  /** Where each AI worker is switched (Q-ORC36): D-ORC58's figures go to the people who can switch it. */
  automations: "admin.settings.operations",
} as const;

const opens = (m: AlertMember, key: string): boolean => surfaceAllowed(surface(key), m.role, m.sections ?? null, m.surfaces ?? null);
/** Dollars only to a reader who can view `accounting` — the Dashboard's rule for the same figures (Q-LM-F1, `moneyGate.ts`). */
const seesMoney = (m: AlertMember): boolean => resolveSectionAccess(m.role, "accounting", m.sections ?? null) !== "none";

const round1 = (n: number): number => Math.round(n * 10) / 10;

/**
 * What one person is shown. Each block is null when they cannot open the page it comes from; a figure
 * inside a block is null when it is money they may not see. Never a zero for "not yours to see".
 */
export function briefingViewFor(member: AlertMember, org: BriefingOrgFigures): BriefingView {
  const money = seesMoney(member);
  const { current, previous } = org.idle;
  const fuel = org.fuelProblemsByRole[member.role] ?? null;
  return {
    idle: opens(member, BRIEFING_PAGES.idle)
      ? {
          noData: current === null,
          idleHours: round1(current?.idleH ?? 0),
          avoidableHours: round1(current?.avoidableH ?? 0),
          avoidableUsd: money && current ? Math.round(current.avoidableUsd) : null,
          trucksJudged: current?.confidentTrucks ?? 0,
          trucksTotal: current?.totalTrucks ?? 0,
          throughDay: current?.throughDay ?? null,
          previous: previous
            ? { idleHours: round1(previous.idleH), avoidableHours: round1(previous.avoidableH), avoidableUsd: money ? Math.round(previous.avoidableUsd) : null }
            : null,
        }
      : null,
    fuelProblems:
      opens(member, BRIEFING_PAGES.fuelProblems) && fuel && fuel.open !== null
        ? { open: fuel.open, recoveredThisQuarter: money ? fuel.recoveredThisQuarter : null, quarterFrom: fuel.quarterFrom }
        : null,
    followUps: opens(member, BRIEFING_PAGES.followUps)
      ? { total: FOLLOW_UP_CATEGORIES.reduce((sum, c) => sum + (org.followUpsOpen[c] ?? 0), 0), byCategory: { ...org.followUpsOpen } }
      : null,
    connectors: {
      needingAttention: org.connectors.filter((c) => c.needsAttention).length,
      feeds: org.connectors.map((c) => ({ label: c.label, state: c.state, ageMinutes: c.ageMinutes, targetMinutes: c.targetMinutes, lead: c.lead })),
    },
    onCallWithoutNumber: opens(member, BRIEFING_PAGES.notifications) ? [...org.onCallWithoutNumber] : null,
    idleTrucks: opens(member, BRIEFING_PAGES.idle) && org.idleTrucks ? briefingIdleTrucksView(org.idleTrucks, money) : null,
    // Tire warnings are worked on the Follow-ups desk, so a reader who cannot open it is not shown them.
    tires: opens(member, BRIEFING_PAGES.followUps) ? org.tires : null,
    automations:
      opens(member, BRIEFING_PAGES.automations) && org.automations.workers.length > 0
        ? { from: org.automations.from, to: org.automations.to, workers: org.automations.workers.map((w) => ({ ...w, aiCostUsd: money ? Math.round(w.aiCostUsd * 100) / 100 : null })) }
        : null,
    shadow:
      opens(member, BRIEFING_PAGES.automations) && org.shadow.workers.length > 0
        ? { from: org.shadow.from, to: org.shadow.to, workers: org.shadow.workers.map((w) => ({ ...w, aiCostUsd: money ? Math.round(w.aiCostUsd * 100) / 100 : null })) }
        : null,
  };
}

/** One signature per distinct view, so people shown the same figures share one model call. */
export const briefingViewSignature = (v: BriefingView): string => JSON.stringify(v);

// ── the fact lines: the model's whole input, and the plain text when there is no model ───────────────

const hours = (n: number): string => `${n.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} h`;
const usd = (n: number): string => `$${Math.round(n).toLocaleString("en-US")}`;
const whole = (n: number): string => n.toLocaleString("en-US");

/**
 * The figures as sentences, one fact each. The model is given exactly these and nothing else, and the
 * email lists them under its prose, so every number the reader sees is on this list.
 */
export function briefingFacts(period: BriefingPeriod, view: BriefingView): string[] {
  const before = period.kind === "daily" ? "the day before" : "the week before";
  // The period is a fact too, so prose may name the day without that being a number it made up.
  const out: string[] = [`Period: ${period.label}.`];
  const idle = view.idle;
  if (idle) {
    if (idle.noData) out.push(`Idling: no idle data for ${period.kind === "daily" ? "that day" : "that week"}.`);
    else {
      const money = idle.avoidableUsd !== null ? `, ${usd(idle.avoidableUsd)}` : "";
      out.push(`Idling: ${hours(idle.idleHours)} idle, of which ${hours(idle.avoidableHours)} avoidable${money}, on ${whole(idle.trucksJudged)} of ${whole(idle.trucksTotal)} trucks judged.`);
      if (idle.previous) {
        const prevMoney = idle.previous.avoidableUsd !== null ? `, ${usd(idle.previous.avoidableUsd)}` : "";
        out.push(`Idling ${before}: ${hours(idle.previous.idleHours)} idle, ${hours(idle.previous.avoidableHours)} avoidable${prevMoney}.`);
      }
    }
  }
  if (view.idleTrucks) out.push(...idleTruckFacts(view.idleTrucks));
  if (view.tires) out.push(...tireFacts(view.tires));
  if (view.fuelProblems) {
    const recovered = view.fuelProblems.recoveredThisQuarter !== null ? ` ${usd(view.fuelProblems.recoveredThisQuarter)} recovered since ${formatDisplayDate(view.fuelProblems.quarterFrom)}.` : "";
    out.push(`Fuel problems: ${whole(view.fuelProblems.open)} open.${recovered}`);
  }
  if (view.followUps) {
    const parts = FOLLOW_UP_CATEGORIES.filter((c) => (view.followUps!.byCategory[c] ?? 0) > 0).map((c) => `${whole(view.followUps!.byCategory[c] ?? 0)} ${FOLLOW_UP_CATEGORY_LABELS[c].toLowerCase()}`);
    out.push(`Follow-ups: ${whole(view.followUps.total)} open${parts.length ? ` (${parts.join(", ")})` : ""}.`);
  }
  const late = view.connectors.feeds.filter((f) => f.state !== "fresh" && f.state !== "disabled");
  out.push(late.length === 0 ? "Samsara data feeds: all on time." : `Samsara data feeds: ${whole(late.length)} need attention — ${late.map((f) => f.lead).join(" ")}`);
  if (view.automations) out.push(...automationFacts(view.automations));
  if (view.shadow) out.push(...shadowFacts(view.shadow));
  // Q-ORC21: named every day until each confirms, so the gap is never silent. Nothing said when there is none.
  const unreachable = view.onCallWithoutNumber ?? [];
  if (unreachable.length > 0) out.push(`On call without a confirmed mobile number, so urgent texts cannot reach them: ${unreachable.join(", ")}. Send each a confirmation code from Settings › Notifications.`);
  return out;
}

const POSITION_WORDS = { off: "off", shadow: "in Shadow, sending nothing", on: "on" } as const;
const counted = (n: number, one: string, many: string): string => `${whole(n)} ${n === 1 ? one : many}`;

/**
 * D-ORC58's six figures, one sentence per worker. In Shadow a "closed on its own" problem went away while the worker
 * only recorded what it would have sent — the position is in the sentence so the reader never takes it for a send.
 */
function automationFacts(a: NonNullable<BriefingView["automations"]>): string[] {
  const days = `${formatDisplayDate(a.from)} – ${formatDisplayDate(a.to)}`;
  return a.workers.map((w) => {
    const position = w.position ? POSITION_WORDS[w.position] : "set to ask a person first";
    const cost = w.aiCostUsd !== null ? `, AI cost $${w.aiCostUsd.toFixed(2)}` : "";
    return (
      `${w.label} worker (${position}), ${days}: ${counted(w.closedAlone, "problem", "problems")} closed on its own, ` +
      `${whole(w.closedLegit)} closed as needing no action, ${whole(w.escalated)} escalated to a person, ` +
      `${whole(w.reopened)} reopened within 24 hours, ${counted(w.fallbackTurns, "turn", "turns")} decided by the fixed rule instead of the AI${cost}.`
    );
  });
}

/**
 * ORC-I2: what each Shadow worker would have done against what the old rule did, then (weekly) how many Shadow days it
 * has of the ones D-ORC59 asks for before On. A worker without a comparison reader says so: zeros would read as "it
 * agreed with nothing".
 */
function shadowFacts(sh: NonNullable<BriefingView["shadow"]>): string[] {
  const days = sh.from === sh.to ? formatDisplayDate(sh.from) : `${formatDisplayDate(sh.from)} – ${formatDisplayDate(sh.to)}`;
  return sh.workers.flatMap((w) => {
    const c = w.comparison;
    const t = shadowComparisonTerms(w.key);
    const compared = c
      ? `${counted(c.agreed, t.one, t.many)} where it and ${t.other} decided alike, ${counted(c.workerOnly, t.one, t.many)} where only it would have acted, ${counted(c.ruleOnly, t.one, t.many)} where only ${t.other} acted${wrongFactWords(c.wrongFacts)}${dangerousMissWords(c.dangerousMisses)}`
      : `no comparison with ${t.other} yet`;
    const cost = w.aiCostUsd !== null ? `, AI cost $${w.aiCostUsd.toFixed(2)}` : "";
    const out = [`${w.label} worker in Shadow, ${days}: ${compared}; ${counted(w.fallbackTurns, "turn", "turns")} decided by the fixed rule instead of the AI${cost}.`];
    const sd = w.shadowDays;
    if (sd !== null) {
      const need = whole(OPS_SHADOW_DAYS_NEEDED);
      out.push(
        sd.wrongFactOn !== null
          ? `${w.label} worker: Shadow day count restarted — wrong fact on ${formatDisplayDate(sd.wrongFactOn)}; it counts again from the release that fixes it, ${need} days needed before it may be switched On.`
          : sd.since === null
          ? `${w.label} worker: its Shadow days are not counted yet, because no release is named as the one that put it in Shadow; ${need} are needed before it may be switched On.`
          : sd.counted >= OPS_SHADOW_DAYS_NEEDED
            ? `${w.label} worker: ${counted(sd.counted, "day", "days")} in Shadow on production since the release of ${formatDisplayDate(sd.since)}, so the ${need} days needed before it may be switched On are done.`
            : `${w.label} worker: ${counted(sd.counted, "day", "days")} in Shadow on production since the release of ${formatDisplayDate(sd.since)}, of the ${need} needed before it may be switched On.`,
      );
    }
    return out;
  });
}

/**
 * D-ORC118's bar beside the comparison: "wrong facts: N", where 0 is the clean day the count needs. Nothing at all
 * while the worker's reader does not check facts — a zero there would claim a check that never ran.
 */
const wrongFactWords = (n: number | null): string => (n === null ? "" : `; wrong facts: ${whole(n)}${n === 0 ? " (clean)" : ""}`);

/** Q14: the worker's one-sided bar, said like `wrongFacts` — and nothing for a worker that has none. */
const dangerousMissWords = (n: number | null): string => (n === null ? "" : `; dangerous misses: ${whole(n)}${n === 0 ? " (clean)" : ""}`);

/** The plain text: the facts, one paragraph. What the reader gets when the model is off, fails or strays. */
export const briefingFallbackProse = (facts: readonly string[]): string[] => [facts.join(" ")];

const NUMBER = /\d[\d,]*(?:\.\d+)?/g;
const numbersIn = (s: string): string[] => (s.match(NUMBER) ?? []).map((n) => n.replace(/,/g, ""));

/**
 * True when every number in the prose is one of the facts' numbers, character for character. The model
 * writes AROUND the figures (D-ORC23); a sum, a percentage or a rounding it made up is a figure no page
 * shows, so the prose is refused and the plain text is sent instead.
 */
export function proseQuotesOnlyFacts(paragraphs: readonly string[], facts: readonly string[]): boolean {
  const allowed = new Set(facts.flatMap(numbersIn));
  return paragraphs.every((p) => numbersIn(p).every((n) => allowed.has(n)));
}
