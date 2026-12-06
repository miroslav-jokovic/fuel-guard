import { FIXED_RULES } from "./followUpRules.js";
import type { BriefingIdleTrucksView, BriefingTiresView } from "./briefingsContract.js";

/**
 * The operations briefing's two lists (ORC-R1 detail, owner request 2026-12-04: "trucks and the drivers in
 * them that were idling; trucks, trailers and drivers with low tire pressure; more precise daily data").
 *
 * The headline figures (briefings.ts) say HOW MUCH; these say WHICH ONES. Both are read once per org by
 * `figures.ts` from the page each list belongs to — the Idling page's Trucks tab (`readIdleTruckBoard`) and
 * the Follow-ups desk's own tire warnings (`listTireWarnings`) — and this file only decides what one row
 * says, which rows a reader is shown, and the few fact lines the summary may quote.
 *
 * ── WHY A CAP ─────────────────────────────────────────────────────────────────────────────────────────
 * 164 trucks idled on 2026-12-03; 69 of them for an hour or more. An email that lists 164 rows is read by
 * nobody, so the list is the trucks at or over `BRIEFING_IDLE_MIN_HOURS`, most idle first, at most
 * `BRIEFING_LIST_CAP` of them, and says how many it left out — the Idling page has the rest. The same cap
 * holds for tires (35 trailers and 9 trucks the same day).
 */

/** A truck enters the idle list at this many idle hours in the period. ESTIMATE: an hour is a meal stop. */
export const BRIEFING_IDLE_MIN_HOURS = 1;
/** At most this many rows per list in one email; the rest are counted, never dropped silently. */
export const BRIEFING_LIST_CAP = 40;

// ── idle ────────────────────────────────────────────────────────────────────────────────────────────

/** One truck's Trucks-tab row with the drivers its idle was attributed to (`readIdleTruckBoard`). */
export interface BriefingIdleTruck {
  unit: string;
  /** Most idle first; empty when no day of the truck's was attributed. */
  drivers: string[];
  idleH: number;
  avoidableH: number;
  avoidableUsd: number;
  /** Idle as a percent of engine-on time, as the Trucks tab shows it. */
  idlePct: number;
  /**
   * The Trucks tab's `confident`. The Idling page's fleet headline counts a truck's avoidable idle only when
   * this is true ("whether we can BLAME the truck", `computeIdleBreakdown`) — 45 of 169 trucks on 12/03,
   * measured 2026-12-04. So a truck outside it is shown as "Not judged": never a zero, and never a number
   * the headline above the list refuses to claim.
   */
  judged: boolean;
}

const round1 = (n: number): number => Math.round(n * 10) / 10;

/** The reader's idle list: trucks at or over the floor, most idle first, capped. `money` false drops the dollars. */
export function briefingIdleTrucksView(trucks: readonly BriefingIdleTruck[], money: boolean): BriefingIdleTrucksView {
  const idled = trucks.filter((t) => t.idleH > 0);
  const listed = idled.filter((t) => t.idleH >= BRIEFING_IDLE_MIN_HOURS).sort((a, b) => b.idleH - a.idleH || a.unit.localeCompare(b.unit));
  return {
    minHours: BRIEFING_IDLE_MIN_HOURS,
    trucksIdled: idled.length,
    trucksOverMin: listed.length,
    rows: listed.slice(0, BRIEFING_LIST_CAP).map((t) => ({
      unit: t.unit,
      drivers: [...t.drivers],
      idleHours: round1(t.idleH),
      avoidableHours: t.judged ? round1(t.avoidableH) : null,
      avoidableUsd: money && t.judged ? Math.round(t.avoidableUsd) : null,
      idlePct: round1(t.idlePct),
    })),
  };
}

// ── tires ───────────────────────────────────────────────────────────────────────────────────────────

/**
 * One tire warning with its unit, truck and driver already named by the roster (`figures.ts`): a truck's
 * TPMS alert incident, or one ATIS lamp episode on a trailer.
 */
export interface BriefingTireWarning {
  kind: "truck" | "trailer";
  /** Samsara's id for the truck or trailer — what episodes of one unit are grouped by. */
  unitKey: string;
  unit: string;
  /** For a trailer, the truck it was with when its lamp came on (GPS at that moment, Q-BD1); null for a truck. */
  truck: string | null;
  driver: string | null;
  happenedAt: string;
  endedAt: string | null;
  stillActive: boolean;
}

/** The desk's ATIS rule: a lamp on for less than this is not a leak (Samsara's own lamp definition). */
const ATIS_MIN_MINUTES = FIXED_RULES.find((r) => r.key === "atis")?.minDurationMinutes ?? 0;

/**
 * The tire list: one row per truck or trailer, its episodes counted and the hours the warning was on
 * INSIDE the period summed (an episode that began the day before counts only its part of the day; one
 * still on counts up to `nowMs` or the period's end, whichever is first). A trailer lamp shorter than the
 * desk's ATIS minimum is not counted, so the briefing and the desk agree on what a leak is. Units with a
 * warning still on come first, then most hours on.
 */
export function briefingTiresView(
  warnings: readonly BriefingTireWarning[],
  window: { fromIso: string; toIso: string; nowMs: number },
): BriefingTiresView {
  const fromMs = Date.parse(window.fromIso);
  const toMs = Math.min(Date.parse(window.toIso), window.nowMs);
  type Unit = { kind: BriefingTireWarning["kind"]; unit: string; truck: string | null; driver: string | null; episodes: number; ms: number; stillOn: boolean; last: number };
  const units = new Map<string, Unit>();
  for (const w of warnings) {
    const start = Date.parse(w.happenedAt);
    const end = w.stillActive ? window.nowMs : w.endedAt ? Date.parse(w.endedAt) : start;
    if (w.kind === "trailer" && !w.stillActive && end - start < ATIS_MIN_MINUTES * 60_000) continue;
    const key = `${w.kind}:${w.unitKey}`;
    const u = units.get(key) ?? { kind: w.kind, unit: w.unit, truck: w.truck, driver: w.driver, episodes: 0, ms: 0, stillOn: false, last: 0 };
    u.episodes += 1;
    u.ms += Math.max(0, Math.min(end, toMs) - Math.max(start, fromMs));
    u.stillOn ||= w.stillActive;
    // The latest episode names the truck and driver: that is who has the unit now.
    if (start >= u.last) Object.assign(u, { last: start, truck: w.truck ?? u.truck, driver: w.driver ?? u.driver });
    units.set(key, u);
  }
  const all = [...units.values()].sort((a, b) => Number(b.stillOn) - Number(a.stillOn) || b.ms - a.ms || a.unit.localeCompare(b.unit));
  return {
    trucks: all.filter((u) => u.kind === "truck").length,
    trailers: all.filter((u) => u.kind === "trailer").length,
    stillOn: all.filter((u) => u.stillOn).length,
    rows: all.slice(0, BRIEFING_LIST_CAP).map((u) => ({
      kind: u.kind,
      unit: u.unit,
      truck: u.truck,
      driver: u.driver,
      episodes: u.episodes,
      // An instant alert (no end) has no duration: null, never a made-up zero.
      hoursOn: u.ms > 0 ? round1(u.ms / 3_600_000) : null,
      stillOn: u.stillOn,
    })),
  };
}

// ── the fact lines these lists add ──────────────────────────────────────────────────────────────────

const whole = (n: number): string => n.toLocaleString("en-US");
const countOf = (n: number, one: string): string => `${whole(n)} ${one}${n === 1 ? "" : "s"}`;
const hours = (n: number): string => `${n.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} h`;

/** The few the summary may name; the full list is the table under it. */
const TOP = 3;

export function idleTruckFacts(v: BriefingIdleTrucksView): string[] {
  if (v.trucksIdled === 0) return [];
  const out = [`Trucks that idled: ${whole(v.trucksIdled)}; ${whole(v.trucksOverMin)} of them for ${hours(v.minHours)} or more.`];
  const top = v.rows.slice(0, TOP).map((r) => `truck ${r.unit}${r.drivers.length ? ` (${r.drivers.join(", ")})` : " (driver not known)"} ${hours(r.idleHours)}`);
  if (top.length > 0) out.push(`Most idle: ${top.join("; ")}.`);
  return out;
}

export function tireFacts(v: BriefingTiresView): string[] {
  if (v.trucks + v.trailers === 0) return ["Tire pressure: no truck tire alert and no trailer tire lamp."];
  const still = v.stillOn > 0 ? ` ${whole(v.stillOn)} still on now.` : "";
  return [`Tire pressure: ${countOf(v.trucks, "truck")} with a low tire pressure alert and ${countOf(v.trailers, "trailer")} with the tire lamp on.${still}`];
}

// ── the tables, as text and as HTML (email) ─────────────────────────────────────────────────────────

const usd = (n: number): string => `$${Math.round(n).toLocaleString("en-US")}`;

export interface BriefingTable {
  title: string;
  /** Said under the title: what the list holds and what it left out. */
  note: string;
  head: string[];
  rows: string[][];
}

export function briefingTables(idle: BriefingIdleTrucksView | null, tires: BriefingTiresView | null): BriefingTable[] {
  const out: BriefingTable[] = [];
  if (idle && idle.rows.length > 0) {
    // Dollars are a column only for a reader shown dollars (`briefingIdleTrucksView`'s `money`); a row
    // whose truck was not judged has none either way.
    const money = idle.rows.some((r) => r.avoidableUsd !== null);
    const left = idle.trucksOverMin - idle.rows.length;
    out.push({
      title: "Trucks that idled",
      note: `Trucks idling ${hours(idle.minHours)} or more, most idle first${left > 0 ? `; ${whole(left)} more on the Idling page` : ""}. ${whole(idle.trucksIdled - idle.trucksOverMin)} idled less than that.`,
      head: ["Truck", "Driver", "Idle", "Avoidable", ...(money ? ["Avoidable cost"] : []), "Idle % of engine on"],
      rows: idle.rows.map((r) => [
        r.unit,
        r.drivers.length ? r.drivers.join(", ") : "Not known",
        hours(r.idleHours),
        r.avoidableHours === null ? "Not judged" : hours(r.avoidableHours),
        ...(money ? [r.avoidableUsd === null ? "Not judged" : usd(r.avoidableUsd)] : []),
        `${r.idlePct.toLocaleString("en-US", { maximumFractionDigits: 1 })}%`,
      ]),
    });
  }
  if (tires && tires.trucks + tires.trailers > 0) {
    const left = tires.trucks + tires.trailers - tires.rows.length;
    out.push({
      title: "Tire pressure",
      note: `Truck tire alerts (Samsara TPMS) and trailer tire lamps (ATIS), still-on first${left > 0 ? `; ${whole(left)} more on the Follow-ups desk` : ""}. A trailer's truck is the one it was with when the lamp came on.`,
      head: ["Unit", "Type", "Truck", "Driver", "Times", "Hours on", "Now"],
      rows: tires.rows.map((r) => [
        r.unit,
        r.kind === "truck" ? "Truck tire alert" : "Trailer tire lamp",
        r.kind === "truck" ? r.unit : (r.truck ?? "Not known"),
        r.driver ?? "Not known",
        whole(r.episodes),
        r.hoursOn === null ? "—" : hours(r.hoursOn),
        r.stillOn ? "Still on" : "Off",
      ]),
    });
  }
  return out;
}
