// src/orchestration/ — the sanctioned home of cross-module chains (program step P1.8). This one is the repair
// search (REPAIR-SEARCH-PLAN RS6 = REPAIR-WORKER-PLAN RW-S1b): roadrepair ranks, Overture's open places come from
// `overture`, and the "used before" history from `fleetpal`. Composed from each owner's export; no table is named
// here. It is the ONE reader lane R's `repairs` worker calls (D-RW16: the worker picks only from this list).
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "../env.js";
import { readUsedBefore } from "../modules/fleetpal/index.js";
import { readCurrentOvertureRelease, readOverturePlacesNear, type OvertureRelease } from "../modules/overture/index.js";
import { searchRepairShops, type ShopSearchInput, type ShopSearchResult } from "../modules/roadrepair/index.js";

/**
 * The serving release, held for five minutes. It changes once a month (the loader's flip, 0739), and asking for
 * it on every search would spend one of the search's few serial round trips on an answer that did not change.
 * Five minutes is how long a fresh release can go unseen after its flip; the old one keeps serving whole
 * meanwhile (0739 keeps the previous release), so no search reads a half table.
 */
const RELEASE_TTL_MS = 5 * 60 * 1000;
let releaseMemo: { value: OvertureRelease | null; until: number } | null = null;

async function servingRelease(admin: SupabaseClient, now: number): Promise<OvertureRelease | null> {
  if (releaseMemo && releaseMemo.until > now) return releaseMemo.value;
  const value = await readCurrentOvertureRelease(admin);
  releaseMemo = { value, until: now + RELEASE_TTL_MS };
  return value;
}

/** For tests only: the memo is process state and a test must not inherit the last one's. */
export function forgetServingRelease(): void {
  releaseMemo = null;
}

/**
 * Ranked repair shops for one broken-down unit: (unit, position, problem chip, can it move, load) → candidates,
 * each with plain-language reasons and every fact's source and age (D-IRS7). Read-only.
 */
export function findRepairShops(admin: SupabaseClient, env: Env, orgId: string, input: ShopSearchInput): Promise<ShopSearchResult> {
  const now = input.now ?? new Date();
  return searchRepairShops(admin, orgId, { ...input, now }, {
    readOvertureRelease: () => servingRelease(admin, now.getTime()),
    readPlacesNear: (release, box, categories) => readOverturePlacesNear(admin, release, box, categories),
    readUsedBefore: (org, ids) => readUsedBefore(admin, env, org, ids, now),
  });
}
