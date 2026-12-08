import { haversineMiles } from "../ai.js";
import { normalisePhone } from "../smsConsentContract.js";

/**
 * One shop seen from two sources is one row (REPAIR-SEARCH-PLAN.md §6.5). Pure.
 *
 * Two candidates are the same shop when any of these holds — the deterministic keys of the research's §4.1
 * step 5, and nothing fuzzier:
 *   · the same `repair_shops` row (trivially: a row is one candidate);
 *   · our shop names the Overture place (`repair_shops.overture_id`, the location ladder's rungs 2–3);
 *   · the same dialable phone AND within 300 m of each other.
 *
 * ── WHY A PHONE NEVER MERGES ALONE ────────────────────────────────────────────────────────────────────
 * 47 phones in Overture's US repair layer ring two or more places (§1.3): a franchise's central line, a
 * towing dispatcher that answers for five yards. Merging on the phone alone would fold five yards into one
 * row with one distance. The 300 m bound keeps a chain's central number from merging its branches while
 * still merging the FleetPal store and the Overture point of the same lot.
 */

export const SAME_SHOP_METRES = 300;

const METRES_PER_MILE = 1_609.344;

/** Great-circle distance in metres, from the one `haversineMiles` (`ai.ts`). */
export function haversineMetres(aLat: number, aLng: number, bLat: number, bLng: number): number {
  return haversineMiles(aLat, aLng, bLat, bLng) * METRES_PER_MILE;
}

/**
 * Overture's phone digits as E.164. Release 2026-11-18.0 serves eleven digits starting with 1; 2026-10-21.0
 * served 10,803 ten-digit numbers (RW-S1a log §2). `normalisePhone` reads both the same way, so the shop
 * list (which the builder normalised with it) and Overture compare in one form.
 */
export function placePhoneE164(digits: string | null | undefined): string | null {
  return digits ? normalisePhone(digits) : null;
}

export interface DedupeMember {
  /** Stable key for this source row: `shop:<uuid>` or `place:<overture id>`. */
  key: string;
  phoneE164: string | null;
  lat: number;
  lng: number;
  /** For a shop: the Overture place it was placed by, if any. */
  overtureId: string | null;
}

/**
 * Groups the members into shops. Returns arrays of member keys, each array one shop, in first-seen order.
 * Union–find, so A~B and B~C put A, B and C together even when A and C are 500 m apart — the three rows
 * still describe one lot that two sources pinned at its two ends.
 */
export function groupSameShops(members: readonly DedupeMember[]): string[][] {
  const parent = new Map<string, string>(members.map((m) => [m.key, m.key]));
  const find = (k: string): string => {
    let r = k;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(k, r);
    return r;
  };
  const join = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };

  const keys = new Set(members.map((m) => m.key));
  for (const m of members) {
    if (m.overtureId && keys.has(`place:${m.overtureId}`)) join(m.key, `place:${m.overtureId}`);
  }

  const byPhone = new Map<string, DedupeMember[]>();
  for (const m of members) {
    if (!m.phoneE164) continue;
    const list = byPhone.get(m.phoneE164) ?? [];
    list.push(m);
    byPhone.set(m.phoneE164, list);
  }
  for (const list of byPhone.values()) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i]!;
        const b = list[j]!;
        if (haversineMetres(a.lat, a.lng, b.lat, b.lng) <= SAME_SHOP_METRES) join(a.key, b.key);
      }
    }
  }

  const groups = new Map<string, string[]>();
  for (const m of members) {
    const root = find(m.key);
    const list = groups.get(root) ?? [];
    list.push(m.key);
    groups.set(root, list);
  }
  return [...groups.values()];
}
