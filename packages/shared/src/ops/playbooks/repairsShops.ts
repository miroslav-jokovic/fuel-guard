import { opsDataBlock, type OpsFact, type OpsReadToolResult } from "../worker.js";

/**
 * RW-R4 (REPAIR-WORKER-PLAN D-RW16, D-RW77; MAIN's board orders-v 10, 2026-12-10): the `nearby_shops` research tool —
 * repair search's ranked list (RS6, `orchestration/repairShopSearch.ts`) for the case's unit, as the road worker reads
 * it before `shop_now`.
 *
 * ── ONLY A SHOP ON THIS LIST, AND ONLY ONE WITH A FLEETPAL STORE ─────────────────────────────────────────────
 * The worker cannot name a shop that is not on the ranked list (D-RW16). Of those, it may pick only one that has a
 * FleetPal store (D-RW77): the 360 draft is written for a FleetPal vendor location, and the case's `chosen` act
 * needs a shop in our own `repair_shops`. An Overture place is on the list for a person to call and adopt (lane S's
 * `shopAdopt`); adopting is a person's act, never the worker's. If no ranked shop has a FleetPal store, the worker
 * hands the case to a person.
 *
 * ── WHAT THE LIST CANNOT SAY ─────────────────────────────────────────────────────────────────────────────────
 * "Open now" and "can do it" are never claimed from data; only a call proves them (D-RW16, RW-V1 later). While
 * FleetPal's repair codes could not be read, no shop reads as "used before for this problem", and lane R holds any
 * pick of its own (audit Q5, ruled 2026-12-09): the tool says so, and the action tool refuses to pick.
 */
export interface RepairsShopCandidate {
  rank: number;
  /** `repair_shops.id`; null for an Overture place nobody has adopted. */
  shopId: string | null;
  /** The FleetPal vendor store; null = the worker cannot pick this shop (D-RW77). */
  fleetpalLocationId: string | null;
  name: string;
  distanceMiles: number;
  /** Repair search's group: `used_before`, `chain`, … `call_first`. */
  group: string;
  /** Repair search's plain reasons, most important first (at most three). */
  reasons: string[];
}

export type RepairsShopsFact =
  | {
      /** The problem the list was searched for, and whether it was named on the case or inferred. */
      chip: string;
      chipFrom: "case" | "signal" | "unnamed";
      radiusMiles: number;
      widest: boolean;
      /** What must still be asked before sending a unit: `can_move`, `hazmat`, `reefer_running`. */
      questions: string[];
      repairCodesUnavailable: boolean;
      overtureUnavailable: boolean;
      candidates: RepairsShopCandidate[];
    }
  | { unknownWhy: string };

/** How many ranked shops the worker reads: the screen shows ten (RS7), and a pick past ten is a person's call. */
export const REPAIRS_SHOPS_SHOWN = 10;

/** The ranked shops a worker's pick may name: on the list, with a FleetPal store, and codes known (header). */
export function pickableShops(s: RepairsShopsFact | undefined): RepairsShopCandidate[] {
  if (!s || "unknownWhy" in s || s.repairCodesUnavailable) return [];
  return s.candidates.filter((c) => c.shopId !== null && c.fleetpalLocationId !== null);
}

const TOOL = "nearby_shops";
const f = (field: string, text: string, at: string, value: OpsFact["value"] = null): OpsFact =>
  ({ id: `${TOOL}.${field}`, text: `${field.replace(/_/g, " ")}: ${text}`, observedAt: at, source: TOOL, value });

export function nearbyShops(s: RepairsShopsFact | undefined, at: string): OpsReadToolResult {
  if (!s) return { facts: [{ id: `${TOOL}.known`, text: "known: false — shops were not searched this turn", observedAt: at, source: TOOL, value: false }] };
  if ("unknownWhy" in s) return { facts: [{ id: `${TOOL}.known`, text: `known: false — ${s.unknownWhy}`, observedAt: at, source: TOOL, value: false }] };
  const chipWords = s.chipFrom === "case" ? "named on the case" : s.chipFrom === "signal" ? "read from the case's signal" : "nobody named the problem, so the search is not specific";
  const facts: OpsFact[] = [
    f("searched", `${s.chip} (${chipWords}), within ${s.radiusMiles} miles${s.widest ? " — the widest search, and still few shops" : ""}`, at, s.chip),
    f("still_to_ask", s.questions.length ? s.questions.join(", ").replace(/_/g, " ") : "nothing", at, s.questions.length),
  ];
  if (s.repairCodesUnavailable) facts.push(f("pick_held", "FleetPal's repair codes could not be read this turn, so no shop shows as used before for this problem — do not pick a shop yourself; hand the case to a person", at, false));
  if (s.overtureUnavailable) facts.push(f("map_missed", "the open map of shops could not be read this turn: the list is our own shops only", at, false));
  if (s.candidates.length === 0) facts.push(f("none", "no shop found within the widest search", at, 0));
  s.candidates.forEach((c, i) => {
    const pick = c.shopId && c.fleetpalLocationId ? `can be picked: shop id ${c.shopId}` : "cannot be picked — no FleetPal store; only a person can adopt it";
    // The shop's name and repair search's reasons come from outside us (FleetPal, Overture, a person's claim): data.
    facts.push(f(`shop${i}`, `#${c.rank} ${opsDataBlock("repair_search", c.name)}, ${c.distanceMiles.toFixed(1)} miles, ${c.group.replace(/_/g, " ")}; ${opsDataBlock("repair_search", c.reasons.join("; ") || "no reason given")}; ${pick}`, at, c.shopId));
  });
  return { facts };
}

export const NEARBY_SHOPS_DESCRIPTION =
  "Repair shops near the unit, ranked by repair search for this case's problem: distance, how the shop is known (used before, a chain, call first), and its reasons. It says which shops CAN be picked (ours, with a FleetPal store) by their shop id; any other is for a person. It never knows whether a shop is open now or can do the job: only a call proves that.";

/**
 * RW-R4 (D-RW78): the shop chosen on the case, as the driver is told it. `where` (name and address) is what fills the
 * driver message's `{shop}` slot (D-ORC70): the harness, never the model, puts the address's figures in the text.
 * Read only on a case whose shop was chosen; the address is our own `repair_shops` row (FleetPal's or a person's).
 */
export type RepairsChosenShopFact = { shopId: string; name: string; where: string; phoneE164: string | null } | { unknownWhy: string };

export function chosenShop(s: RepairsChosenShopFact | undefined, at: string): OpsReadToolResult {
  const TOOL_CHOSEN = "chosen_shop";
  if (!s) return { facts: [{ id: `${TOOL_CHOSEN}.known`, text: "known: false — no shop is chosen on this case", observedAt: at, source: TOOL_CHOSEN, value: false }] };
  if ("unknownWhy" in s) return { facts: [{ id: `${TOOL_CHOSEN}.known`, text: `known: false — ${s.unknownWhy}`, observedAt: at, source: TOOL_CHOSEN, value: false }] };
  return {
    facts: [
      // The value fills `{shop}` as written; the text shows it to the model as data (a shop's name comes from outside).
      { id: `${TOOL_CHOSEN}.where`, text: `where: ${opsDataBlock("repair_shops", s.where)} — put it in a message only through {shop}`, observedAt: at, source: TOOL_CHOSEN, value: s.where },
      { id: `${TOOL_CHOSEN}.phone`, text: `phone: ${s.phoneE164 ? "on record (the office has it)" : "none on record"}`, observedAt: at, source: TOOL_CHOSEN, value: s.phoneE164 !== null },
    ],
  };
}

export const CHOSEN_SHOP_DESCRIPTION =
  "The shop chosen on this case and approved by a person, as the driver is told it: its name and address (the {shop} slot fills them for you; never type them). It does not know whether the shop is open now.";
