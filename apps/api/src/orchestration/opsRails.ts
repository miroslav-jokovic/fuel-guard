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
// - `duty_disagree` — the live clock and the driver's ELD log (`hos_duty_segments`, samsara's `readDutySegments`) say
//   different duty statuses now (D-ORC118, 2026-12-06). The log's word for now is the segment in force at `now`, else
//   its newest segment before `now` (the log syncs every few hours and closes its last segment at the sync). On 12-05
//   the live clock said on duty three times while the log said off duty — once 20 minutes into a break the fixed rule
//   would have excused (orchestrator-log/2026-12-05-ORC-I2-wrong-fact-check.md). Neither is trusted alone: the message
//   holds until they agree. A driver with no log segment in `ELD_LOOKBACK_MS` is `duty_unknown` — the log cannot
//   confirm the clock, and unknown holds.
// Each check is asked only when the one before it said nothing, so a truck in the shop costs one read.
//
// ── D-ORC36: EACH FACT SOURCE'S FRESHNESS, FOR THE BREAKER ─────────────────────────────────────────────
// `sourceFreshness(orgId, now)` is lane S's feed-pulse reader (`readSamsaraFeedHealth`, D-ORC27) in the engine's
// words: feed `positions` is source `samsara_positions` (OPS_FACT_SOURCES is derived from the same feed ids, so a
// playbook cannot declare a source nobody reads). The runner derives each breaker from it and stores nothing.
// A read that failed throws: the feed reader returns an empty list WITH an error, and an empty list would read
// as "nothing is stale".
import { FLEETPAL_PAPERWORK_FRESH_MS, HOS_FRESH_MS, isInServiceVehicleStatus, normalizeHosStatus, type OpsFactSource, type OpsSourceFreshness, type SamsaraFeedHealth } from "@silvicom/shared";
import type { Env } from "../env.js";
import { getSupabaseAdmin } from "../lib/supabaseAdmin.js";
import { readFleetpalPaperworkSyncedAt } from "../modules/fleetpal/index.js";
import { vehicleInShop } from "../modules/followups/index.js";
import type { OpsPositionReader, OpsRunnerInputs, OpsSourceHealthReader, OpsSuppressionReader } from "../modules/ops/index.js";
import { readFleetIdentities, readSamsaraSubjects } from "../modules/roster/index.js";
import { readDutySegments, readHosSeats, readVehiclePosition, readSamsaraFeedHealth, samsaraDeferralOf, type DutySegmentRead } from "../modules/samsara/index.js";
import type { SupabaseClient } from "@supabase/supabase-js";

/** How far back the ELD log is asked for the driver's newest segment: a day covers a sync tier's hours many times over. */
export const ELD_LOOKBACK_MS = 24 * 60 * 60_000;

/** The ELD log's duty status for `now`: the segment in force then, else the newest that began before it. Pure. */
export function eldStatusAt(segments: readonly DutySegmentRead[], now: Date): DutySegmentRead | null {
  const t = now.getTime();
  const began = segments.filter((s) => Date.parse(s.startedAt) <= t).sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  return began.find((s) => s.endedAt === null || Date.parse(s.endedAt) > t) ?? began[0] ?? null;
}

export function subjectSuppression(admin: SupabaseClient): OpsSuppressionReader {
  return async (orgId, { vehicleId, driverId, dutyUsed }, now) => {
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
      const live = normalizeHosStatus(newest.dutyStatus);
      if (live === "driving") return { hold: "driving", detail: { dutyStatusAt: newest.fetchedAt } };
      // D-ORC118: the clock alone is not enough — the log must say the same.
      const eld = eldStatusAt(await readDutySegments(admin, orgId, [driverId], new Date(now.getTime() - ELD_LOOKBACK_MS).toISOString(), now.toISOString()), now);
      if (!eld) return { hold: "duty_unknown", detail: { dutyStatusAt: newest.fetchedAt, eld: null } };
      const logged = normalizeHosStatus(eld.status);
      if (logged === "driving") return { hold: "driving", detail: { dutyStatusAt: newest.fetchedAt, eldSince: eld.startedAt } };
      if (logged !== live) {
        return { hold: "duty_disagree", detail: { live, liveAt: newest.fetchedAt, eld: logged, eldSince: eld.startedAt, eldUntil: eld.endedAt } };
      }
      // D-ORC118 (owner 2026-12-09): the status the action's words rest on must be the one both sources say NOW — a
      // turn reads the clock minutes before it acts, and a driver who left the sleeper meanwhile is not told he is in it.
      if (dutyUsed != null && normalizeHosStatus(dutyUsed) !== live) {
        return { hold: "duty_disagree", detail: { used: normalizeHosStatus(dutyUsed), live, liveAt: newest.fetchedAt, eld: logged, eldSince: eld.startedAt } };
      }
    }
    return null;
  };
}

/** One feed in the engine's words: feed `positions` is source `samsara_positions` (OPS_FACT_SOURCES' own rule). */
export const feedSourceFreshness = (f: SamsaraFeedHealth): OpsSourceFreshness => ({ source: `samsara_${f.id}` as OpsFactSource, label: f.label, lastSuccessAt: f.lastSuccessAt, targetMs: f.targetMs });

/**
 * FleetPal's paperwork as one engine source (lane B audit B#9): its last whole sweep against the bound the bills
 * matcher needs. Null (never swept, or failing) opens the breaker, as a feed that never delivered does.
 */
export const fleetpalSourceFreshness = (lastSuccessAt: string | null): OpsSourceFreshness =>
  ({ source: "fleetpal", label: "FleetPal work orders", lastSuccessAt, targetMs: FLEETPAL_PAPERWORK_FRESH_MS });

export function sourceFreshness(admin: SupabaseClient, env: Env): OpsSourceHealthReader {
  return async (orgId, now) => {
    const health = await readSamsaraFeedHealth(admin, env, orgId, now);
    if (health.error) throw new Error(`feed health: ${health.error}`);
    return [...health.feeds.map(feedSourceFreshness), fleetpalSourceFreshness(await readFleetpalPaperworkSyncedAt(admin, orgId))];
  };
}

/** The rails `startOrchestrator` hands the runner (opsRegistry.ts): the suppression, lane M's deferral reader, the sources' freshness. */
export function opsRails(env: Env): Pick<OpsRunnerInputs, "suppression" | "position" | "deferralOf" | "sourceHealth"> {
  const admin = getSupabaseAdmin(env);
  // D-ORC118: the position re-read is the live map's own row (samsara's `readVehiclePosition`), never a Samsara call.
  const position: OpsPositionReader = (orgId, vehicleId) => readVehiclePosition(admin, orgId, vehicleId);
  return { suppression: subjectSuppression(admin), position, deferralOf: samsaraDeferralOf, sourceHealth: sourceFreshness(admin, env) };
}
