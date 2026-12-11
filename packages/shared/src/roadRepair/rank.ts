import { CHIPS, chipSystems } from "./chips.js";
import { haversineMiles } from "../ai.js";
import { groupSameShops, placePhoneE164, type DedupeMember } from "./dedupe.js";
import {
  CANDIDATE_GROUPS,
  CATEGORY_WORDS,
  OVERTURE_CONFIDENT,
  PRECISION_ORDER,
  TRUCK_WORDS,
  ago,
  closedByClaim,
  liveClaims,
  monthYear,
  placeCategoriesFor,
  times,
  type CandidateFact,
  type CandidateGroup,
  type CandidateReason,
  type OvertureCategory,
  type ClaimRecord,
  type PlaceRecord,
  type RankInput,
  type RankResult,
  type RankedCandidate,
  type ShopRecord,
} from "./rankModel.js";
import type { SystemHistory } from "./usedBefore.js";

/**
 * Which shops a broken-down unit can be sent to, in what order, and why (REPAIR-SEARCH-PLAN.md §6.3–§6.5,
 * RS6; REPAIR-WORKER-PLAN D-RW16). Pure and deterministic: the same facts give the same list, so the
 * `repairs` worker's choice (D-RW28, Q-RW6) is always made among a list a person could have reproduced.
 *
 * ── WHAT IT RANKS ON (D-IRS4) ─────────────────────────────────────────────────────────────────────────
 * Only data we may keep: our repair history (FleetPal, RS3), our shop list (RS2), our staff's call claims,
 * and Overture's open places (RS4). HERE, Google and TruckDown content never reaches this function, so it
 * can never reach the order or a model (D-IRS5, D-RW3).
 *
 * ── THE FOUR GROUPS (§6.4) ───────────────────────────────────────────────────────────────────────────
 *   1. used_before — we had this kind of repair done there; a shop with a comeback drops to the group's end.
 *   2. chain       — a truck-stop chain's own repair store from our FleetPal list.
 *   3. other       — a truck shop, mobile mechanic or tow vouched for by a call or by Overture's category.
 *   4. call_first  — only a name says so, Overture is unsure (confidence < 0.5), or a fact needs asking
 *                    first (hazmat, a wrong phone, archived in FleetPal, listed as closed).
 * A doubted row keeps the group its evidence earned (`earnedGroup`): inside call_first it sorts by that group, and
 * the ladder counts it by that group (MAIN's audit ruling Q2, 2026-12-09).
 * `preferred` lifts a shop to the top of its own group, never across groups. Distance is straight-line.
 *
 * ── TWO READINGS OF THE PLAN, STATED ─────────────────────────────────────────────────────────────────
 *   · A FleetPal store with no history for THIS chip and no other support is shown in call_first ("in our
 *     FleetPal list — call first"), not dropped. §6.4's support list does not name it; dropping it would
 *     hide a shop we pay from a search for the one repair we have not yet had there. The tow chip is the
 *     exception: a repair store is not a tow.
 *   · The radius ladder's "≥ 5 eligible" counts EARNED groups 1–3 only (`vouched`). call_first rows nobody
 *     vouches for do not count; stopping at 25 miles on five of them would hide a verified shop at 40.
 *   Both readings, with four more, were ruled KEEP by MAIN in the 2026-12-09 audit.
 *
 * ── NEVER "OPEN NOW" FROM DATA (D-IRS7) ──────────────────────────────────────────────────────────────
 * "Available now" exists only as a staff call claim, which expires (0673 requires it). Every fact a row
 * carries names its source and the moment it was true, so a reader says "called 14 min ago" and a model
 * cannot mistake a 2024 repair for today's availability.
 */

type Kind = RankedCandidate["kinds"][number];

interface Evaluated {
  candidate: Omit<RankedCandidate, "rank">;
  comeback: boolean;
  preferred: boolean;
  confidence: number;
  key: string;
}

type Verdict = { out: keyof RankResult["excluded"] } | { far: true } | Evaluated;

const placeKind = (p: PlaceRecord): Kind =>
  p.category === "towing_service" ? "tow" : p.category === "roadside_assistance" ? "mobile" : "shop";

/** The point the distance is measured from: the most precise one any source gives, ours first on a tie. */
function bestPoint(shops: ShopRecord[], places: PlaceRecord[]) {
  const points = [
    ...shops.map((s) => ({ lat: s.lat!, lng: s.lng!, precision: s.precision!, rank: PRECISION_ORDER[s.precision!] * 2 })),
    ...places.map((p) => ({ lat: p.lat, lng: p.lng, precision: "exact" as const, rank: 1 })),
  ];
  return points.sort((a, b) => a.rank - b.rank)[0]!;
}

function historyFor(shops: ShopRecord[], input: RankInput) {
  const wanted = chipSystems(input.chip, input.unitKind);
  const matched: SystemHistory[] = [];
  let otherRepairs = 0;
  for (const s of shops) {
    const h = s.fleetpalLocationId ? input.history.get(s.fleetpalLocationId) : undefined;
    if (!h) continue;
    for (const sys of h.systems) {
      if (wanted.includes(sys.system)) matched.push(sys);
      else otherRepairs += sys.repairs;
    }
  }
  const repairs = matched.reduce((n, s) => n + s.repairs, 0);
  const comebacks = matched.reduce((n, s) => n + s.comebacks, 0);
  const lastAt = matched.reduce<string | null>((a, s) => (a && a > s.lastAt ? a : s.lastAt), null);
  return { matched, repairs, comebacks, lastAt, otherRepairs };
}

function evaluate(shops: ShopRecord[], places: PlaceRecord[], claims: ClaimRecord[], input: RankInput): Verdict {
  const { chip, now } = input;
  // Distance first: a blocked or closed shop 140 miles away is not an exclusion of THIS search's radius.
  const point = bestPoint(shops, places);
  const distanceMiles = haversineMiles(input.origin.lat, input.origin.lng, point.lat, point.lng);
  if (distanceMiles > input.radiusMiles) return { far: true };

  if (shops.some((s) => s.blocked)) return { out: "blocked" };
  const live = liveClaims(claims, now);
  if (closedByClaim(live)) return { out: "closed" };
  const openPlaces = places.filter((p) => p.operatingStatus !== "permanently_closed");
  if (shops.length === 0 && openPlaces.length === 0) return { out: "closed" };
  if (live.get(`can_do:${chip}`)?.value === false) return { out: "cannotDo" };

  const kinds = new Set<Kind>([...shops.map((s) => s.kind), ...openPlaces.map(placeKind)]);
  if (live.get("mobile")?.value) kinds.add("mobile");
  if (live.get("tow_heavy")?.value) kinds.add("tow");
  if (input.canMove === false && chip !== "tow" && !kinds.has("mobile") && !kinds.has("tow")) return { out: "cannotReach" };

  const hist = historyFor(shops, input);
  const canDo = live.get(`can_do:${chip}`);
  const chain = chip !== "tow" && shops.some((s) => s.kind === "chain_store");
  const categories: OvertureCategory[] = placeCategoriesFor(chip).filter((c) => c !== "tire_dealer_and_repair");
  const supporting = openPlaces.filter((p) => categories.includes(p.category));
  const confident = supporting.filter((p) => p.confidence != null && p.confidence >= OVERTURE_CONFIDENT);
  const tireWord = chip === "tire" && openPlaces.some((p) => p.category === "tire_dealer_and_repair" && TRUCK_WORDS.test(p.name));
  const nameHint = chip === "tow" ? shops.some((s) => s.kind === "tow") : shops.some((s) => s.kind === "mobile");
  const fleetpalStore = chip !== "tow" && shops.some((s) => s.fleetpalLocationId);

  const support: CandidateReason[] = [];
  let group: CandidateGroup;
  const available = live.get("available_now");
  if (hist.repairs > 0) {
    group = "used_before";
    support.push({ code: "used_before", text: `Fixed ${CHIPS[chip].noun} for us ×${hist.repairs}, last ${monthYear(hist.lastAt!)}` });
  } else if (canDo?.value) {
    group = chain ? "chain" : "other";
  } else if (chain) {
    group = "chain";
  } else if (confident.length > 0) {
    group = "other";
  } else if (supporting.length > 0 || tireWord || nameHint || fleetpalStore) {
    group = "call_first";
  } else {
    return { out: "unsupported" };
  }
  if (canDo?.value) {
    const open = available?.value ? "open, " : "";
    support.push({ code: "called_can_do", text: `Called ${ago(canDo.observedAt, now)}: ${open}can do it` });
  } else if (available?.value) {
    support.push({ code: "called_available", text: `Called ${ago(available.observedAt, now)}: available now` });
  }
  if (chain) support.push({ code: "chain", text: "Truck care chain" });
  const vouching = confident[0] ?? supporting[0];
  if (vouching) {
    const unsure = confident.length ? "" : " (unsure) — call first";
    support.push({ code: "overture_category", text: `Overture: ${CATEGORY_WORDS[vouching.category]}${unsure}` });
  }
  if (group === "call_first" && !support.length) {
    if (tireWord) support.push({ code: "name_only", text: "Name says truck tires — call first" });
    else if (nameHint) support.push({ code: "name_only", text: `Name says ${chip === "tow" ? "towing" : "roadside service"} — call first` });
    else if (hist.otherRepairs > 0) support.push({ code: "fleetpal_other", text: `Used for other repairs ×${hist.otherRepairs} — call first` });
    else support.push({ code: "fleetpal_listed", text: "In our FleetPal list — call first" });
  }

  const doubts: CandidateReason[] = [];
  if (input.hazmat && !live.get("hazmat_ok")?.value) doubts.push({ code: "ask_hazmat", text: "Ask: hazmat" });
  if (live.get("phone_works")?.value === false) doubts.push({ code: "phone_wrong", text: "Phone reported wrong" });
  if (shops.some((s) => s.fleetpalArchivedAt)) doubts.push({ code: "archived", text: "Archived in FleetPal" });
  if (places.some((p) => p.operatingStatus === "temporarily_closed")) doubts.push({ code: "listed_closed", text: "Listed as temporarily closed" });
  if (places.some((p) => p.operatingStatus === "permanently_closed")) doubts.push({ code: "listed_closed", text: "Overture lists it as closed" });
  const earnedGroup = group;
  if (doubts.length) group = "call_first";

  const extra: CandidateReason[] = [];
  if (hist.comebacks > 0) extra.push({ code: "comeback", text: `Came back ${times(hist.comebacks)}` });
  if ((chip === "tow" || kinds.has("tow")) && !live.get("tow_heavy")?.value) extra.push({ code: "ask_heavy_tow", text: "Ask: heavy tow?" });
  if (point.precision !== "exact") extra.push({ code: "precision", text: point.precision === "city" ? "Location: city only" : "Location: approximate" });
  if (hist.matched.length === 1 && hist.matched[0]!.medianAmount != null) {
    extra.push({ code: "median", text: `Median $${Math.round(hist.matched[0]!.medianAmount).toLocaleString("en-US")}` });
  }
  const preferred = shops.some((s) => s.preferred);
  if (preferred) extra.push({ code: "preferred", text: "Preferred by your team" });

  const primary = [...shops].sort((a, b) => Number(!!b.preferred) - Number(!!a.preferred))[0];
  const place = [...(openPlaces.length ? openPlaces : places)].sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))[0];
  const addressFrom = primary?.street || !place ? primary : null;
  return {
    key: primary ? `shop:${primary.id}` : `place:${place!.overtureId}`,
    comeback: hist.comebacks > 0,
    preferred,
    confidence: Math.max(0, ...places.map((p) => p.confidence ?? 0)),
    candidate: {
      group,
      earnedGroup,
      shopId: primary?.id ?? null,
      overtureId: place?.overtureId ?? primary?.overtureId ?? null,
      fleetpalLocationId: primary?.fleetpalLocationId ?? null,
      name: primary?.displayName ?? place!.name,
      kinds: [...kinds].sort(),
      phoneE164: primary?.phoneE164 ?? placePhoneE164(place?.phoneDigits) ?? null,
      address: addressFrom
        ? { street: addressFrom.street, city: addressFrom.city, region: addressFrom.region, zip: addressFrom.zip }
        : { street: place!.street, city: place!.city, region: place!.region, zip: place!.zip },
      lat: point.lat,
      lng: point.lng,
      precision: point.precision,
      distanceMiles: Math.round(distanceMiles * 10) / 10,
      reasons: [...support, ...doubts, ...extra],
      facts: factsOf(shops, places, live, hist.matched, input),
    },
  };
}

function factsOf(
  shops: ShopRecord[],
  places: PlaceRecord[],
  live: Map<string, ClaimRecord>,
  matched: SystemHistory[],
  input: RankInput,
): CandidateFact[] {
  const out: CandidateFact[] = [];
  const release = input.overture?.asOf ?? null;
  for (const s of shops) {
    // An adopted open-map place (0763) exists because Overture lists it, not because staff said so.
    const existsFrom = s.fleetpalLocationId ? "fleetpal" : s.locationSource === "overture_place" ? "overture" : "staff";
    out.push({ fact: "exists", value: true, source: existsFrom, asOf: s.updatedAt });
    if (s.precision && s.locationSource) {
      out.push({ fact: "location", value: s.precision, source: s.locationSource, asOf: s.locatedAt });
    }
    if (s.fleetpalArchivedAt) out.push({ fact: "fleetpal_archived", value: true, source: "fleetpal", asOf: s.fleetpalArchivedAt });
  }
  for (const p of places) {
    out.push({ fact: "category", value: p.category, source: "overture", asOf: release });
    if (p.confidence != null) out.push({ fact: "confidence", value: p.confidence, source: "overture", asOf: release });
    if (p.operatingStatus) out.push({ fact: "listed_status", value: p.operatingStatus, source: "overture", asOf: release });
  }
  for (const m of matched) {
    out.push({ fact: `repairs:${m.system}`, value: m.repairs, source: "fleetpal_history", asOf: m.lastAt });
    if (m.comebacks) out.push({ fact: `comebacks:${m.system}`, value: m.comebacks, source: "fleetpal_history", asOf: m.lastAt });
    if (m.medianAmount != null) out.push({ fact: `median_amount:${m.system}`, value: m.medianAmount, source: "fleetpal_history", asOf: m.lastAt });
  }
  for (const [key, c] of live) out.push({ fact: key, value: c.value, source: c.source, asOf: c.observedAt });
  return out;
}

/** The order within a group (§6.4): preferred first, a comeback last among used-before, then distance. */
function compare(a: Evaluated, b: Evaluated): number {
  const ga = CANDIDATE_GROUPS.indexOf(a.candidate.group);
  const gb = CANDIDATE_GROUPS.indexOf(b.candidate.group);
  if (ga !== gb) return ga - gb;
  // Inside call_first, a doubted row keeps the order its evidence earned (ruling Q2): used-before before chain …
  const ea = CANDIDATE_GROUPS.indexOf(a.candidate.earnedGroup);
  const eb = CANDIDATE_GROUPS.indexOf(b.candidate.earnedGroup);
  if (ea !== eb) return ea - eb;
  if (a.preferred !== b.preferred) return a.preferred ? -1 : 1;
  if (a.candidate.earnedGroup === "used_before" && a.comeback !== b.comeback) return a.comeback ? 1 : -1;
  if (a.candidate.distanceMiles !== b.candidate.distanceMiles) return a.candidate.distanceMiles - b.candidate.distanceMiles;
  if (a.confidence !== b.confidence) return b.confidence - a.confidence;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

/** Rank every shop and place within `input.radiusMiles` of the origin. */
export function rankRepairShops(input: RankInput): RankResult {
  const shopByKey = new Map<string, ShopRecord>();
  const placeByKey = new Map<string, PlaceRecord>();
  const members: DedupeMember[] = [];
  for (const s of input.shops) {
    if (s.lat == null || s.lng == null || !s.precision) continue;
    shopByKey.set(`shop:${s.id}`, s);
    members.push({ key: `shop:${s.id}`, phoneE164: s.phoneE164, lat: s.lat, lng: s.lng, overtureId: s.overtureId });
  }
  for (const p of input.places) {
    placeByKey.set(`place:${p.overtureId}`, p);
    members.push({ key: `place:${p.overtureId}`, phoneE164: placePhoneE164(p.phoneDigits), lat: p.lat, lng: p.lng, overtureId: null });
  }
  const claimsByShop = new Map<string, ClaimRecord[]>();
  for (const c of input.claims) {
    const list = claimsByShop.get(c.shopId) ?? [];
    list.push(c);
    claimsByShop.set(c.shopId, list);
  }

  const excluded: RankResult["excluded"] = { blocked: 0, closed: 0, cannotDo: 0, cannotReach: 0, unsupported: 0 };
  const kept: Evaluated[] = [];
  for (const keys of groupSameShops(members)) {
    const shops = keys.flatMap((k) => (shopByKey.has(k) ? [shopByKey.get(k)!] : []));
    const places = keys.flatMap((k) => (placeByKey.has(k) ? [placeByKey.get(k)!] : []));
    const verdict = evaluate(shops, places, shops.flatMap((s) => claimsByShop.get(s.id) ?? []), input);
    if ("out" in verdict) excluded[verdict.out]++;
    else if (!("far" in verdict)) kept.push(verdict);
  }
  kept.sort(compare);
  const candidates = kept.map((e, i) => ({ rank: i + 1, ...e.candidate }));
  return {
    candidates,
    vouched: candidates.filter((c) => c.earnedGroup !== "call_first").length,
    usedBefore: candidates.filter((c) => c.earnedGroup === "used_before").length,
    excluded,
  };
}
