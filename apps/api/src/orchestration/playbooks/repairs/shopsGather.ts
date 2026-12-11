// RW-R4 (REPAIR-WORKER-PLAN D-RW16, D-RW77; board orders-v 10): the road worker's `nearby_shops` facts — repair
// search's ranked list (RS6, lane S's `findRepairShops`) asked with what the case and this turn's research know. One
// search per turn, after the other reads, because it needs their position and load.
//
// ── WHAT THE SEARCH IS ASKED WITH, AND FROM WHERE ────────────────────────────────────────────────────────────
//   where      this turn's Samsara position of the truck (the trailer's hauling truck), else the case's own location
//              (a person's or the app's `located` act); neither → not known, nothing searched.
//   problem    the chip a person or the driver named on the case; else what the case's signal points at (a tire
//              hand-off → tire; a STOP lamp's modules → `suggestChips`, the same table the office's screen uses);
//              else `other`, and the tool says nobody named it. A DVIR row carries the driver's comment, not
//              Samsara's defect type, so it names no chip here.
//   can move   the case's answer; null = nobody said (repair search asks, filters nothing).
//   load       the case's answers first; where the case is silent, McLeod's load from this turn's research.
//              Unknown whether loaded = loaded with unknowns, so the answer asks rather than assuming empty.
import type { BreakdownDetail, RepairChip, RepairsFacts, RepairsShopsFact } from "@silvicom/shared";
import { REPAIR_CHIPS, REPAIRS_SHOPS_SHOWN, suggestChips } from "@silvicom/shared";
import type { ShopSearchInput, ShopSearchResult } from "../../../modules/roadrepair/index.js";

const isChip = (c: string): c is RepairChip => (REPAIR_CHIPS as readonly string[]).includes(c);

/** The problem the search is for, and where that came from (header). */
export function caseChip(c: BreakdownDetail): { chip: RepairChip; from: "case" | "signal" | "unnamed" } {
  const named = c.problemChips.find(isChip);
  if (named) return { chip: named, from: "case" };
  if (c.openedFrom === "tire_worker") return { chip: "tire", from: "signal" };
  for (const e of [...c.events].reverse()) {
    if (e.kind !== "opened" && e.kind !== "signal") continue;
    const codes = (e.payload as { signal?: { facts?: { codes?: Array<{ module: number | null }> } } }).signal?.facts?.codes;
    if (!Array.isArray(codes) || codes.length === 0) continue;
    const first = suggestChips({ kind: "lamp", codes }).chips[0];
    if (first) return { chip: first, from: "signal" };
  }
  return { chip: "other", from: "unnamed" };
}

/** The search's input, or why it cannot be asked (header). */
export function shopSearchInputOf(
  c: BreakdownDetail,
  unit: RepairsFacts["unit"],
  position: RepairsFacts["position"],
  load: RepairsFacts["load"],
  now: Date,
): { input: ShopSearchInput; chipFrom: "case" | "signal" | "unnamed" } | { unknownWhy: string } {
  const where =
    "unknownWhy" in position
      ? c.origin
        ? { lat: c.origin.lat, lng: c.origin.lng, at: c.origin.at, source: c.origin.source }
        : null
      : { lat: position.lat, lng: position.lng, at: position.sampledAt, source: "samsara_live" };
  if (!where) return { unknownWhy: "where the unit is is not known (no position this turn, and nobody located the case)" };
  const mcleod = "unknownWhy" in load ? null : load;
  const loaded = c.loaded ?? (mcleod ? mcleod.leftFirstStopAt !== null : null);
  const { chip, from } = caseChip(c);
  return {
    chipFrom: from,
    input: {
      unit: { kind: unit.kind, id: unit.id },
      position: where,
      chip,
      canMove: c.canMove,
      load: loaded === false ? null : { hazmat: c.hazmat ?? mcleod?.hazmat ?? null, reeferRunning: c.reeferRunning ?? null },
      now,
    },
  };
}

/** Repair search's answer as the tool's facts: the first ten, each with what a pick needs (D-RW77). */
export function shopsFactOf(r: ShopSearchResult, chipFrom: "case" | "signal" | "unnamed"): RepairsShopsFact {
  return {
    chip: r.chip, chipFrom, radiusMiles: r.radiusMiles, widest: r.widest, questions: [...r.questions],
    repairCodesUnavailable: r.sources.repairCodesUnavailable, overtureUnavailable: r.sources.overtureUnavailable,
    candidates: r.candidates.slice(0, REPAIRS_SHOPS_SHOWN).map((x) => ({
      rank: x.rank, shopId: x.shopId, fleetpalLocationId: x.fleetpalLocationId, name: x.name,
      distanceMiles: x.distanceMiles, group: x.group, reasons: x.reasons.slice(0, 3).map((y) => y.text),
    })),
  };
}
