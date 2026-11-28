import { shiftDay, type FleetpalCleanupProblem, type RollupBucketRow, type UnitAttentionDto } from "@silvicom/shared";
import type { DeltaDirection, DeltaTone } from "@silvicom/ui";

/**
 * The Shop page's Summary tab, pure (audit of 2026-11-28: "as a regular user I have no clue what is
 * going on"). The tab reads lists that already exist — defects, work orders, annual due, roadside, the
 * trucks' attention reasons, the repair-cost roll-up — and these functions only reduce them, so every
 * figure on the summary is the length or total of a list one click away and the two cannot disagree.
 *
 * ── WHY THE SPEND IS LAST MONTH, NOT THIS ONE (D-FP4) ─────────────────────────────────────────
 * No FleetPal money total is printed without its "found in McLeod" share for the same months, and the
 * current month never has one: McLeod's maintenance total arrives with the month-end sweep. So the
 * summary shows the newest two months the ledger HAS been swept for (`useRepairCostDefaultWindow`
 * picks them), says which month is still waiting, and never shows a month-to-date figure.
 */

/** The newest two months of the printable window, as inclusive days — or the one month, when that is all there is. */
export function lastTwoMonths(window: { from: string; to: string }): { from: string; to: string } {
  const lastStart = `${window.to.slice(0, 7)}-01`;
  const prevStart = `${shiftDay(lastStart, -1).slice(0, 7)}-01`;
  return { from: prevStart < window.from ? window.from : prevStart, to: window.to };
}

/** The month after the window's last — the one the ledger has not been swept for yet. */
export function nextMonthAfter(to: string): string {
  return shiftDay(`${to.slice(0, 7)}-28`, 7).slice(0, 7);
}

/**
 * Last month against the month before, for the spend card's delta. More repair spend is "bad" in the
 * plain sense a shop manager reads it; the label is the change in dollars, rounded, never a percent of
 * a month that may be partly unpriced.
 */
export function spendDelta(
  last: number | null,
  prev: number | null,
  money: (n: number) => string,
  prevName: string,
): { direction: DeltaDirection; tone: DeltaTone; label: string; against: string } | undefined {
  if (last === null || prev === null) return undefined;
  const diff = Math.round(last - prev);
  if (diff === 0) return { direction: "flat", tone: "neutral", label: "same", against: `as ${prevName}` };
  return {
    direction: diff > 0 ? "up" : "down",
    tone: diff > 0 ? "bad" : "good",
    label: money(Math.abs(diff)),
    against: `${diff > 0 ? "more" : "less"} than ${prevName}`,
  };
}

/** The two buckets the spend cards show, newest last, from a month roll-up over `lastTwoMonths`. */
export function lastAndPrevious(buckets: readonly RollupBucketRow[]): { last: RollupBucketRow | null; prev: RollupBucketRow | null } {
  const last = buckets.at(-1) ?? null;
  const prev = buckets.length > 1 ? buckets.at(-2)! : null;
  return { last, prev };
}

/**
 * Trucks and trailers with a preventive service due or overdue — the units the Trucks & trailers list
 * shows for a PM reason, counted from the same attention rows (`unitAttention.ts` judges them).
 */
export function serviceDueCounts(rows: readonly UnitAttentionDto[]): { due: number; overdue: number } {
  let due = 0;
  let overdue = 0;
  for (const r of rows) {
    const pm = r.reasons.filter((x) => x.kind === "pm");
    if (pm.length === 0) continue;
    if (pm.some((x) => x.kind === "pm" && x.verdict === "overdue")) overdue += 1;
    else due += 1;
  }
  return { due, overdue };
}

/** The FleetPal cleanup tab's words for each problem: what is wrong, then what to do about it in FleetPal. */
export const CLEANUP_WORDS: Record<FleetpalCleanupProblem, { label: string; fix: string }> = {
  not_closed: { label: "Done, not closed", fix: "Close the work order in FleetPal." },
  no_description: { label: "No description", fix: "Write what was wrong or what was done." },
};

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}
