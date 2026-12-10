import type { RepairChip, RepairUnitKind } from "./chips.js";
import type { StoreHistory } from "./usedBefore.js";
import type { LocationSource } from "./locate.js";

/**
 * The repair search's vocabulary (REPAIR-SEARCH-PLAN.md RS6): what `rank.ts` is given, what it answers, and the
 * small pure helpers it and its readers share. The rules themselves, and why, are in `rank.ts`.
 */

export interface MapBox {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}

const MILES_PER_DEGREE_LAT = 69.05;

/** A box holding every point within `miles` of a point — a superset; the ranking measures the real distance. */
export function boxAround(lat: number, lng: number, miles: number): MapBox {
  const dLat = miles / MILES_PER_DEGREE_LAT;
  // The box's widest longitude span is at its edge nearest the pole.
  const edge = Math.min(89, Math.abs(lat) + dLat);
  const dLng = miles / (MILES_PER_DEGREE_LAT * Math.cos((edge * Math.PI) / 180));
  return { minLat: lat - dLat, maxLat: lat + dLat, minLng: lng - dLng, maxLng: lng + dLng };
}

export const RADIUS_LADDER_MILES = [25, 50, 100, 150] as const;
/** The ladder stops at the first step with this many vouched-for shops, or any used-before one. */
export const LADDER_ENOUGH = 5;
/** §6.4: an Overture place below this confidence is "call first". */
export const OVERTURE_CONFIDENT = 0.5;

/** §1.4's truck words. A tire place is a truck place only when its name says so (most are passenger-car shops). */
export const TRUCK_WORDS = /\b(truck|diesel|trailer|fleet|semi(?![a-z])|heavy|commercial)/i;

export type OvertureCategory =
  | "truck_repair" | "trailer_repair" | "towing_service" | "tire_dealer_and_repair" | "truck_dealer" | "roadside_assistance" | "truck_stop";

export const REPAIR_CATEGORIES: readonly OvertureCategory[] = ["truck_repair", "trailer_repair", "truck_dealer", "roadside_assistance"];

/** The Overture categories that can support `chip` — what the reader asks the database for. */
export function placeCategoriesFor(chip: RepairChip): OvertureCategory[] {
  if (chip === "tow") return ["towing_service"];
  if (chip === "tire") return [...REPAIR_CATEGORIES, "tire_dealer_and_repair"];
  return [...REPAIR_CATEGORIES];
}

export const CATEGORY_WORDS: Record<OvertureCategory, string> = {
  truck_repair: "truck repair", trailer_repair: "trailer repair", towing_service: "towing", tire_dealer_and_repair: "tires",
  truck_dealer: "truck dealer", roadside_assistance: "roadside service", truck_stop: "truck stop",
};

// ── inputs ──────────────────────────────────────────────────────────────────────────────────────────

/** One `repair_shops` row (0673). */
export interface ShopRecord {
  id: string;
  displayName: string;
  kind: "shop" | "mobile" | "tow" | "chain_store";
  phoneE164: string | null;
  street: string | null;
  city: string | null;
  region: string | null;
  zip: string | null;
  lat: number | null;
  lng: number | null;
  precision: "exact" | "approximate" | "city" | null;
  /** 0673's `location_source` CHECK (0763 added `overture_place`). */
  locationSource: LocationSource | null;
  locatedAt: string | null;
  fleetpalLocationId: string | null;
  overtureId: string | null;
  preferred: boolean;
  blocked: boolean;
  fleetpalArchivedAt: string | null;
  updatedAt: string;
}

/** One `repair_shop_claims` row (0673). */
export interface ClaimRecord {
  shopId: string;
  claim: string;
  chip: string | null;
  value: boolean;
  source: "call" | "staff" | "repair_feedback";
  observedAt: string;
  expiresAt: string | null;
}

/** One `overture_places` row of the serving release (0739). */
export interface PlaceRecord {
  overtureId: string;
  category: OvertureCategory;
  name: string;
  phoneDigits: string | null;
  street: string | null;
  city: string | null;
  region: string | null;
  zip: string | null;
  lat: number;
  lng: number;
  confidence: number | null;
  operatingStatus: "open" | "permanently_closed" | "temporarily_closed" | null;
}

export interface RankInput {
  origin: { lat: number; lng: number };
  chip: RepairChip;
  unitKind: RepairUnitKind;
  /** null = nobody said; then no kind is filtered out and the result asks. */
  canMove: boolean | null;
  hazmat: boolean;
  now: Date;
  radiusMiles: number;
  shops: readonly ShopRecord[];
  claims: readonly ClaimRecord[];
  places: readonly PlaceRecord[];
  /** The serving Overture release and the day it was cut, or null when none is loaded. */
  overture: { release: string; asOf: string } | null;
  /** FleetPal history per vendor location id (RS3's `readUsedBefore`). */
  history: ReadonlyMap<string, StoreHistory>;
}

// ── output ──────────────────────────────────────────────────────────────────────────────────────────

export type CandidateGroup = "used_before" | "chain" | "other" | "call_first";
export const CANDIDATE_GROUPS: readonly CandidateGroup[] = ["used_before", "chain", "other", "call_first"];

export type FactSource =
  | "fleetpal_history" | "fleetpal" | "overture" | "call" | "staff" | "repair_feedback"
  | "fuel_station" | "census_exact" | "census_non_exact" | "city_centre" | "overture_phone" | "overture_place";

/** One thing we know about the shop, where it came from, and when it was true (D-IRS7). */
export interface CandidateFact {
  fact: string;
  value: boolean | number | string;
  source: FactSource;
  /** ISO instant the fact was observed or last changed; null only when the source gives none. */
  asOf: string | null;
}

export interface CandidateReason {
  code: string;
  text: string;
}

export interface RankedCandidate {
  rank: number;
  group: CandidateGroup;
  /**
   * The group the evidence earned before a doubt ("Ask: hazmat", a wrong phone, archived, listed closed) moved the
   * row to call_first; equal to `group` when there is no doubt. A doubt is a question for the call, not evidence
   * against the shop (D-RW audit ruling Q2, 2026-12-09): the row sorts inside call_first by this, and the radius
   * ladder counts it by this, so an unanswered question on every shop (no `hazmat_ok` claim exists yet) neither
   * flattens the order to distance nor widens every hazmat search to 150 miles.
   */
  earnedGroup: CandidateGroup;
  shopId: string | null;
  overtureId: string | null;
  fleetpalLocationId: string | null;
  name: string;
  kinds: ("shop" | "mobile" | "tow" | "chain_store")[];
  phoneE164: string | null;
  address: { street: string | null; city: string | null; region: string | null; zip: string | null };
  lat: number;
  lng: number;
  precision: "exact" | "approximate" | "city";
  distanceMiles: number;
  /** Plain words, most important first; a screen shows the first three (§6.4). */
  reasons: CandidateReason[];
  facts: CandidateFact[];
}

export interface RankResult {
  candidates: RankedCandidate[];
  /** Candidates whose EARNED group is 1–3 — what the ladder counts (a doubted row counts by what it earned). */
  vouched: number;
  usedBefore: number;
  excluded: { blocked: number; closed: number; cannotDo: number; cannotReach: number; unsupported: number };
}

export function ladderSatisfied(r: Pick<RankResult, "vouched" | "usedBefore">): boolean {
  return r.usedBefore >= 1 || r.vouched >= LADDER_ENOUGH;
}

// ── helpers ─────────────────────────────────────────────────────────────────────────────────────────

export const PRECISION_ORDER = { exact: 0, approximate: 1, city: 2 } as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function monthYear(iso: string): string {
  const d = new Date(iso);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

export function ago(iso: string, now: Date): string {
  const mins = Math.max(0, Math.round((now.getTime() - Date.parse(iso)) / 60_000));
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

export const times = (n: number) => (n === 1 ? "once" : `${n} times`);

/** The newest live claim of each (claim, chip) for one shop. An expired claim says nothing. */
export function liveClaims(claims: readonly ClaimRecord[], now: Date): Map<string, ClaimRecord> {
  const out = new Map<string, ClaimRecord>();
  for (const c of claims) {
    if (c.expiresAt && Date.parse(c.expiresAt) <= now.getTime()) continue;
    const key = c.claim === "can_do" ? `can_do:${c.chip}` : c.claim;
    const held = out.get(key);
    if (!held || held.observedAt < c.observedAt) out.set(key, c);
  }
  return out;
}

/** "Is it closed?" is one question with two claim names; the newer answer wins. */
export function closedByClaim(live: Map<string, ClaimRecord>): ClaimRecord | null {
  const closed = live.get("closed");
  const exists = live.get("exists");
  const newest = [closed, exists].filter((c): c is ClaimRecord => !!c).sort((a, b) => (a.observedAt < b.observedAt ? 1 : -1))[0];
  if (!newest) return null;
  const isClosed = newest.claim === "closed" ? newest.value : !newest.value;
  return isClosed ? newest : null;
}
