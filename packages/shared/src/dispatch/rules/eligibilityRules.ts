/**
 * LOG-3's rules, one function per row of DISPATCH-WORKERS-PLAN §5.3's table (D-DSW88: a rule is a row with its own
 * tests, not a unit). `eligibility.ts` runs them for one truck and one load; CHK-4 runs the same list again on facts
 * read at check time (D-DSW22), so a new row here is re-checked without anyone telling CHK-4.
 *
 * ── THREE ANSWERS, TWO KINDS (D-DSW14, D-DSW71, D-DSW98) ─────────────────────────────────────────
 * Each rule answers pass, fail or unknown, with the fact it used or lacked. What an unknown does depends on the row:
 * - `hard`: a rule the load or the law asks for. Unknown removes the pair, exactly as fail does (D-DSW14).
 * - `general`: weight, trailer length and licence restrictions apply to every load, and their data is empty for
 *   every unit (M20, M21). Failing closed would show nothing at all, so an unknown here is a named gap: the pair
 *   stays, and the proposal lists the rule as not checked (D-DSW71). DSW-S5 does not open while such a rule has
 *   neither data nor a company rule behind it.
 *
 * Every rule is pure (D-DSW16). Nothing here reads a clock: the delivery instant comes in with the input.
 */
import type { HosTripPlanAnswer } from "../hours/hosTripPlan.js";
import type { BookedState } from "../research/bookedState.js";
import type { DriverFile } from "../research/driverFile.js";
import type { KnownTrailerType, TrailerState } from "../research/trailerState.js";
import type { ShopDue, UnitShop } from "../research/unitShop.js";
import { isUnknown, type UnitAnswer } from "../unit.js";
import type { PostingRequirement } from "./requirementTerms.js";

export type EligibilityRuleAnswer = "pass" | "fail" | "unknown";
export type EligibilityRuleKind = "hard" | "general";

/** One rule's answer for one pair, with the fact it used or the one it lacked (D-DSW98). */
export interface EligibilityRuleVerdict {
  answer: EligibilityRuleAnswer;
  fact: string;
}

/** A broker's authority and bond (RES-13). */
export interface BrokerAuthorityFile {
  brokerAuthorityActive: boolean;
  bondOnFile: boolean;
}

/** Everything LOG-3 is given for one truck and one load. Nothing else is read. */
export interface EligibilityInput {
  truckUnitNumber: string;
  loadId: string;
  /** LOG-17's plan at the times being tested — the posted ones, or LOG-19's moved ones (D-DSW111). */
  hours: HosTripPlanAnswer;
  trailer: UnitAnswer<TrailerState>;
  /** The trailer types the load can go on. Unknown until U65 says where that is read. */
  loadTrailerTypes: UnitAnswer<readonly KnownTrailerType[]>;
  /** The longest trailer the load needs, in feet; null when the load states none. */
  loadLengthFt: UnitAnswer<number | null>;
  loadWeightLbs: UnitAnswer<number>;
  /** The heaviest load the company accepts on this trailer type — a rule a person types once (§16.2, D-DSW71). */
  companyMaxWeightLbs: UnitAnswer<number>;
  /** The requirements the load names: LOG-18's finds together with RES-9's, or the load's own fields for ours. */
  requirements: readonly PostingRequirement[];
  drivers: UnitAnswer<{ drivers: DriverFile[] }>;
  shop: UnitAnswer<UnitShop>;
  booked: UnitAnswer<BookedState>;
  /** RES-13. Null on our own loads: the broker rule does not run there (§5.7). */
  broker: UnitAnswer<BrokerAuthorityFile> | null;
  /** The instant the last delivery's window closes. Credentials and shop dates must reach past it. */
  deliveryBy: string;
  /** Empty plus loaded miles (LOG-4), for a service due in miles. */
  tripMiles: number;
}

const pass = (fact: string): EligibilityRuleVerdict => ({ answer: "pass", fact });
const fail = (fact: string): EligibilityRuleVerdict => ({ answer: "fail", fact });
const unknown = (fact: string): EligibilityRuleVerdict => ({ answer: "unknown", fact });

/**
 * The calendar day a credential must still be good on. `goodUntil` is a day, the delivery an instant: the day is
 * taken in UTC, which for every US time zone is the local day or the day after — so a credential that lapses
 * before the local delivery day can never pass (a calendar day is not an instant).
 */
const deliveryDay = (deliveryBy: string): string => new Date(deliveryBy).toISOString().slice(0, 10);

/** The hours reach every stop (LOG-17; for an outside load at a posted or moved time, D-DSW111). */
function hoursRule(i: EligibilityInput): EligibilityRuleVerdict {
  if (isUnknown(i.hours)) return unknown(`hours: ${i.hours.unknownWhy}`);
  return i.hours.reachesEveryStop ? pass("hours: every stop of the load is reached inside its window") : fail("hours: a stop of the load is reached late");
}

/** The trailer's type fits the load (RES-2; the type a load needs is U65). */
function trailerTypeRule(i: EligibilityInput): EligibilityRuleVerdict {
  if (isUnknown(i.trailer)) return unknown(`trailer type: ${i.trailer.unknownWhy}`);
  if (isUnknown(i.loadTrailerTypes)) return unknown(`trailer type the load needs: ${i.loadTrailerTypes.unknownWhy}`);
  return i.loadTrailerTypes.includes(i.trailer.type)
    ? pass(`trailer type: ${i.trailer.type} is one the load can go on`)
    : fail(`trailer type: ${i.trailer.type} is not one the load can go on (${i.loadTrailerTypes.join(", ")})`);
}

/** Trailer length (general, D-DSW71). */
function trailerLengthRule(i: EligibilityInput): EligibilityRuleVerdict {
  if (isUnknown(i.loadLengthFt)) return unknown(`load length: ${i.loadLengthFt.unknownWhy}`);
  if (i.loadLengthFt === null) return pass("trailer length: the load states none");
  if (isUnknown(i.trailer)) return unknown(`trailer length: ${i.trailer.unknownWhy}`);
  if (isUnknown(i.trailer.lengthFt)) return unknown(`trailer length: ${i.trailer.lengthFt.unknownWhy}`);
  return i.trailer.lengthFt >= i.loadLengthFt
    ? pass(`trailer length: ${i.trailer.lengthFt} ft holds the load's ${i.loadLengthFt} ft`)
    : fail(`trailer length: ${i.trailer.lengthFt} ft is shorter than the load's ${i.loadLengthFt} ft`);
}

/** Weight (general, D-DSW71): the company's limit for the trailer type, typed once. */
function weightRule(i: EligibilityInput): EligibilityRuleVerdict {
  if (isUnknown(i.loadWeightLbs)) return unknown(`load weight: ${i.loadWeightLbs.unknownWhy}`);
  if (isUnknown(i.companyMaxWeightLbs)) return unknown(`weight limit: ${i.companyMaxWeightLbs.unknownWhy}`);
  return i.loadWeightLbs <= i.companyMaxWeightLbs
    ? pass(`weight: ${i.loadWeightLbs} lb within the company's ${i.companyMaxWeightLbs} lb`)
    : fail(`weight: ${i.loadWeightLbs} lb over the company's ${i.companyMaxWeightLbs} lb`);
}

/** Every seated driver, or the reason none can be read. */
function seats(i: EligibilityInput): DriverFile[] | EligibilityRuleVerdict {
  return isUnknown(i.drivers) ? unknown(`driver file: ${i.drivers.unknownWhy}`) : i.drivers.drivers;
}

/** The endorsement letters that cover a requirement (49 CFR 383.93(b): X is H and N together). */
const ENDORSEMENT_FOR: Partial<Record<PostingRequirement, readonly string[]>> = { hazmat: ["H", "X"], tanker: ["N", "X"] };

/**
 * Endorsements for a hazmat or tanker load, and TWIC, for every driver on the truck — each drives (RES-4, LOG-18 with
 * RES-9). None is on file today (M9), so such loads answer unknown and are left out (D-DSW14).
 */
function endorsementRule(i: EligibilityInput): EligibilityRuleVerdict {
  const needs = i.requirements.filter((r) => r === "hazmat" || r === "tanker" || r === "twic");
  if (needs.length === 0) return pass("endorsements: the load names no hazmat, tanker or TWIC requirement");
  const ds = seats(i);
  if (!Array.isArray(ds)) return ds;
  const day = deliveryDay(i.deliveryBy);
  for (const d of ds) {
    for (const need of needs) {
      if (need === "twic") {
        if (isUnknown(d.twicGoodUntil)) return unknown(`TWIC: ${d.twicGoodUntil.unknownWhy}`);
        if (d.twicGoodUntil !== null && d.twicGoodUntil < day) return fail(`TWIC: driver ${d.driverId}'s lapses before delivery`);
        continue;
      }
      if (isUnknown(d.endorsements)) return unknown(`${need} endorsement: ${d.endorsements.unknownWhy}`);
      const letters = ENDORSEMENT_FOR[need] ?? [];
      const held = d.endorsements.find((e) => letters.includes(e.code) && (e.goodUntil === null || e.goodUntil >= day));
      if (!held) return fail(`${need} endorsement: driver ${d.driverId} holds none good through delivery`);
    }
  }
  return pass(`endorsements: every driver holds ${needs.join(", ")} through delivery`);
}

/** A team load needs two drivers on the truck (U38: a team is the second driver). */
function teamRule(i: EligibilityInput): EligibilityRuleVerdict {
  if (!i.requirements.includes("team")) return pass("team: the load does not ask for a team");
  const ds = seats(i);
  if (!Array.isArray(ds)) return ds;
  return ds.length >= 2 ? pass("team: two drivers on the truck") : fail("team: the load asks for a team and one driver is on the truck");
}

/** Tarps: 360 records no truck's tarps, so a tarp load answers unknown and is left out (D-DSW14). */
function tarpRule(i: EligibilityInput): EligibilityRuleVerdict {
  return i.requirements.includes("tarp")
    ? unknown("tarps: the load asks for tarps and 360 records no truck's tarps")
    : pass("tarps: the load does not ask for tarps");
}

/** A port load: what a port gate asks beyond TWIC is not held, so it answers unknown (D-DSW14). */
function portRule(i: EligibilityInput): EligibilityRuleVerdict {
  return i.requirements.includes("port")
    ? unknown("port: the load names a port and 360 holds nothing on what its gate asks")
    : pass("port: the load names no port");
}

/** Licence restrictions (general, D-DSW71): none is recorded for any driver (M21, U59). */
function restrictionsRule(i: EligibilityInput): EligibilityRuleVerdict {
  const ds = seats(i);
  if (!Array.isArray(ds)) return ds;
  for (const d of ds) {
    if (isUnknown(d.restrictions)) return unknown(`licence restrictions: ${d.restrictions.unknownWhy}`);
    if (d.restrictions.length > 0) return unknown(`licence restrictions: driver ${d.driverId} has ${d.restrictions.join(", ")}, which no rule reads yet`);
  }
  return pass("licence restrictions: none on file for any driver");
}

/** CDL and medical card good through delivery, for every driver. */
function credentialsRule(i: EligibilityInput): EligibilityRuleVerdict {
  const ds = seats(i);
  if (!Array.isArray(ds)) return ds;
  const day = deliveryDay(i.deliveryBy);
  for (const d of ds) {
    for (const [what, until] of [["CDL", d.cdlGoodUntil], ["medical card", d.medicalCardGoodUntil]] as const) {
      if (isUnknown(until)) return unknown(`${what}: ${until.unknownWhy}`);
      if (until < day) return fail(`${what}: driver ${d.driverId}'s is good until ${until}, before delivery on ${day}`);
    }
  }
  return pass(`CDL and medical card: good through ${day} for every driver`);
}

/** Cleared for dispatch: the yes or no of `returnToDutyBlocked`, never its reason (D-DSW70). */
function clearedRule(i: EligibilityInput): EligibilityRuleVerdict {
  const ds = seats(i);
  if (!Array.isArray(ds)) return ds;
  const blocked = ds.find((d) => !d.clearedForDispatch);
  return blocked ? fail(`cleared for dispatch: driver ${blocked.driverId} is not`) : pass("cleared for dispatch: every driver");
}

/** What falls due on one unit during the trip, or null. An open work order alone is not a shop date (RES-6). */
function dueDuring(due: ShopDue, unit: string, day: string, tripMiles: number): string | null {
  for (const w of [due.annual, ...due.pmDue]) {
    if (!w) continue;
    if (w.verdict === "overdue") return `${unit} ${w.kind} is overdue`;
    if (w.dueOn !== null && w.dueOn <= day) return `${unit} ${w.kind} falls due on ${w.dueOn}, before delivery`;
    if (w.milesLeft !== null && w.milesLeft < tripMiles) return `${unit} ${w.kind} falls due in ${w.milesLeft} miles, inside the trip`;
  }
  return null;
}

/** No shop or out-of-service date before delivery (RES-6), for the truck and its trailer. */
function shopRule(i: EligibilityInput): EligibilityRuleVerdict {
  if (isUnknown(i.shop)) return unknown(`shop: ${i.shop.unknownWhy}`);
  if (i.shop.outOfService) return fail("shop: the truck is out of service");
  const day = deliveryDay(i.deliveryBy);
  const truck = dueDuring(i.shop.truck, "truck", day, i.tripMiles);
  if (truck) return fail(`shop: ${truck}`);
  if (i.shop.trailer !== null) {
    if (isUnknown(i.shop.trailer)) return unknown(`shop: ${i.shop.trailer.unknownWhy}`);
    const trailer = dueDuring(i.shop.trailer, "trailer", day, i.tripMiles);
    if (trailer) return fail(`shop: ${trailer}`);
  }
  return pass("shop: nothing falls due before delivery");
}

/** The truck holds no other load in the window (RES-7, D-DSW38, D-DSW68). */
function bookedRule(i: EligibilityInput): EligibilityRuleVerdict {
  if (isUnknown(i.booked)) return unknown(`booked: ${i.booked.unknownWhy}`);
  const next = i.booked.next;
  if (next === null) return pass(`booked: nothing next in ${i.booked.read.join(", ")}`);
  if (next.firstStopAt === null) return unknown(`booked: the next load (${next.source}) has no time, so its overlap cannot be seen`);
  return Date.parse(next.firstStopAt) <= Date.parse(i.deliveryBy)
    ? fail(`booked: the next load (${next.source}) starts before this one is delivered`)
    : pass(`booked: the next load (${next.source}) starts after this one is delivered`);
}

/** The broker's authority is active and its bond on file (RES-13). Our own loads skip it (§5.7). */
function brokerRule(i: EligibilityInput): EligibilityRuleVerdict {
  if (i.broker === null) return pass("broker: our own load, the broker rule does not run");
  if (isUnknown(i.broker)) return unknown(`broker: ${i.broker.unknownWhy}`);
  if (!i.broker.brokerAuthorityActive) return fail("broker: no active broker authority");
  return i.broker.bondOnFile ? pass("broker: authority active and bond on file") : fail("broker: no bond on file");
}

export interface EligibilityRuleDef {
  id: string;
  kind: EligibilityRuleKind;
  check: (i: EligibilityInput) => EligibilityRuleVerdict;
}

/** §5.3's table, stage 1, in its order. The ids are stable: the flow record stores them. */
export const ELIGIBILITY_RULES: readonly EligibilityRuleDef[] = [
  { id: "hours", kind: "hard", check: hoursRule },
  { id: "trailer_type", kind: "hard", check: trailerTypeRule },
  { id: "trailer_length", kind: "general", check: trailerLengthRule },
  { id: "weight", kind: "general", check: weightRule },
  { id: "endorsements", kind: "hard", check: endorsementRule },
  { id: "team", kind: "hard", check: teamRule },
  { id: "tarps", kind: "hard", check: tarpRule },
  { id: "port", kind: "hard", check: portRule },
  { id: "licence_restrictions", kind: "general", check: restrictionsRule },
  { id: "credentials", kind: "hard", check: credentialsRule },
  { id: "cleared_for_dispatch", kind: "hard", check: clearedRule },
  { id: "shop", kind: "hard", check: shopRule },
  { id: "booked", kind: "hard", check: bookedRule },
  { id: "broker", kind: "hard", check: brokerRule },
];
