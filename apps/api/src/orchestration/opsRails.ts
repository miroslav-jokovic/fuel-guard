// src/orchestration/ — the sanctioned home of cross-module chains (P1.8). The orchestrator's rails that need
// other modules' facts (OPERATIONS-ORCHESTRATOR-PLAN §4b, ORC-K6), composed here because the engine (`modules/ops`)
// imports no other module (D-ORC1): the runner is handed these functions, as it is handed playbooks and executors.
//
// ── D-ORC35: ONE SUPPRESSION, ASKED BEFORE EVERY DRIVER-FACING ACTION ──────────────────────────────────
// `subjectSuppression(orgId, vehicleId, driverId, now)` holds the message for any of:
// - `in_shop` — an open follow-up on the truck snoozed `unit_in_shop` with its date ahead, read through lane C's
//   own `vehicleInShop` (D-ORC10). The desk is where a person says so; the engine asks it, never `follow_ups`.
// - `inactive` — the truck is not in service (`isInServiceVehicleStatus`, the roster's one rule) or the TMS is
//   winding it down (D-DB11). The roster's read (`readFleetIdentities`) answers it; a truck the roster does not
//   know is inactive — a message about a truck nobody operates reaches nobody useful.
// - `driving` — the DRIVER's newest ELD duty status is `driving`: 49 CFR 392.80 forbids a carrier to allow or
//   require texting while driving, and FMCSA's driving covers a truck stopped in traffic with the engine on
//   (plan §3, 2026-12-03). Read from the HOS seats the idle playbook already reads (samsara's `readHosSeats`, the
//   collector's copy of the ELD), mapped from Samsara's driver id to ours by the roster (`readSamsaraSubjects`).
//   A status older than HOS_FRESH_MS (10 min), or none, is `duty_unknown` and holds the same way (D-ORC71, ORC-W1):
//   until 2026-12-04 no seat, or a stale one, passed as "not driving" — the age was never read.
// Each check is asked only when the one before it said nothing, so a truck in the shop costs one read.
//
// ── D-ORC36: EACH FACT SOURCE'S FRESHNESS, FOR THE BREAKER ─────────────────────────────────────────────
// `sourceFreshness(orgId, now)` is lane S's feed-pulse reader (`readSamsaraFeedHealth`, D-ORC27) in the engine's
// words: feed `positions` is source `samsara_positions` (OPS_FACT_SOURCES is derived from the same feed ids, so a
// playbook cannot declare a source nobody reads). The runner derives each breaker from it and stores nothing.
// A read that failed throws: the feed reader returns an empty list WITH an error, and an empty list would read
// as "nothing is stale".
import { HOS_FRESH_MS, isInServiceVehicleStatus, normalizeHosStatus, samsaraFeedPulse, type OpsFactSource, type OpsSourceFreshness, type SamsaraFeedHealth, type SamsaraFeedPulse } from "@silvicom/shared";
import type { Env } from "../env.js";
import { getSupabaseAdmin } from "../lib/supabaseAdmin.js";
import { vehicleInShop } from "../modules/followups/index.js";
import type { OpsRunnerInputs, OpsSourceHealthReader, OpsSuppressionReader } from "../modules/ops/index.js";
import { readFleetIdentities, readSamsaraSubjects } from "../modules/roster/index.js";
import { readHosSeats, readSamsaraFeedHealth, samsaraDeferralOf } from "../modules/samsara/index.js";
import type { SupabaseClient } from "@supabase/supabase-js";

export function subjectSuppression(admin: SupabaseClient): OpsSuppressionReader {
  return async (orgId, { vehicleId, driverId }, now) => {
    if (vehicleId) {
      const shop = (await vehicleInShop(admin, orgId, [vehicleId], now)).get(vehicleId);
      if (shop) return { hold: "in_shop", detail: { until: shop.until, followUpId: shop.followUpId } };
      const truck = (await readFleetIdentities(admin, orgId)).byVehicleId.get(vehicleId);
      if (!truck || !isInServiceVehicleStatus(truck.status) || truck.windingDown) {
        return { hold: "inactive", detail: { status: truck?.status ?? null, windingDown: truck?.windingDown ?? null } };
      }
    }
    if (driverId) {
      const seats = await readHosSeats(admin, orgId);
      const subjects = await readSamsaraSubjects(admin, orgId, { vehicleSamsaraIds: [], trailerSamsaraIds: [], driverSamsaraIds: [...new Set(seats.map((s) => s.samsaraDriverId))] });
      const newest = seats
        .filter((s) => subjects.driversBySamsaraId.get(s.samsaraDriverId)?.id === driverId)
        .reduce<(typeof seats)[number] | null>((m, s) => (!m || s.fetchedAt > m.fetchedAt ? s : m), null);
      // D-ORC71: a status older than the idle gate's own bound, or none at all, is unknown — and unknown holds.
      if (!newest || now.getTime() - Date.parse(newest.fetchedAt) > HOS_FRESH_MS) return { hold: "duty_unknown", detail: { dutyStatusAt: newest?.fetchedAt ?? null } };
      if (normalizeHosStatus(newest.dutyStatus) === "driving") return { hold: "driving", detail: { dutyStatusAt: newest.fetchedAt } };
    }
    return null;
  };
}

/** One feed in the engine's words: feed `positions` is source `samsara_positions` (OPS_FACT_SOURCES' own rule). */
export const feedSourceFreshness = (f: SamsaraFeedHealth): OpsSourceFreshness => ({ source: `samsara_${f.id}` as OpsFactSource, label: f.label, lastSuccessAt: f.lastSuccessAt, targetMs: f.targetMs });

export function sourceFreshness(admin: SupabaseClient, env: Env): OpsSourceHealthReader {
  return async (orgId, now) => {
    const health = await readSamsaraFeedHealth(admin, env, orgId, now);
    if (health.error) throw new Error(`feed health: ${health.error}`);
    return health.feeds.map(feedSourceFreshness);
  };
}

/**
 * The Operations page's data feeds (ORC-R2, D-ORC27): ONE read of the feed health, each feed with the feed pulse's
 * words (`samsaraFeedPulse`, exactly `/samsara/feed-pulse`) beside the engine's view of it — the very mapping the
 * runner's breaker reads above — so the page and the breaker cannot describe one feed two ways. Throws on a failed
 * read, as `sourceFreshness` does: an empty list would read as "every feed is fine".
 */
export function feedConnectors(admin: SupabaseClient, env: Env): (orgId: string, now: Date) => Promise<Array<{ pulse: SamsaraFeedPulse; freshness: OpsSourceFreshness }>> {
  return async (orgId, now) => {
    const health = await readSamsaraFeedHealth(admin, env, orgId, now);
    if (health.error) throw new Error(`feed health: ${health.error}`);
    const pulses = samsaraFeedPulse(health.feeds);
    return health.feeds.map((f, i) => ({ pulse: pulses[i]!, freshness: feedSourceFreshness(f) }));
  };
}

/** The rails `startOrchestrator` hands the runner (opsRegistry.ts): the suppression, lane M's deferral reader, the sources' freshness. */
export function opsRails(env: Env): Pick<OpsRunnerInputs, "suppression" | "deferralOf" | "sourceHealth"> {
  const admin = getSupabaseAdmin(env);
  return { suppression: subjectSuppression(admin), deferralOf: samsaraDeferralOf, sourceHealth: sourceFreshness(admin, env) };
}
