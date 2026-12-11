import type { Env } from "./env.js";
import { getSupabaseAdmin } from "./lib/supabaseAdmin.js";
import { reclaimInterruptedJobs } from "./modules/org/index.js";
import { startSamsaraScheduler } from "./modules/samsara/index.js";
import { startRebuildOnBoot } from "./modules/anomalies/index.js";
import { startDigestScheduler } from "./modules/org/index.js";
import { startDqAlertScheduler } from "./modules/evidence/index.js";
import { startNightlyReconcileScheduler } from "./orchestration/nightlyReconcile.js";
import { startWarningDeskScheduler } from "./orchestration/warningDesk.js";
import { repairBillOrgsOn, startRepairSweeps } from "./orchestration/repairSweeps.js";
import { startBillIntakeScheduler } from "./modules/fleetpal/index.js";
import { startIdleTextsScheduler } from "./orchestration/idleTexts.js";
import { startTrainingHeldTextsScheduler } from "./orchestration/trainingHeldTexts.js";
import { startFollowUpLadder, startOpsBriefings, startOrchestrator } from "./orchestration/opsRegistry.js";
import { startEfsIngestScheduler } from "./modules/efs/services/efsIngestScheduler.js";
import { startEfsCardSyncScheduler } from "./modules/efs/services/efsCardSyncScheduler.js";
import { startEfsSoapPoller } from "./modules/efs/services/efsSoapPoller.js";
import { startEfsProcessingScheduler } from "./modules/efs/services/efsProcessingScheduler.js";
import { startEfsSoapCertExpiryWatcher } from "./modules/efs/services/efsSoapCertExpiry.js";
import { startPostedPriceScheduler, startPilotPriceMailScheduler, startPilotSftpScheduler } from "./modules/posted-prices/index.js";
import { startDutySessionSweeper } from "./modules/driver-app/index.js";
import { startStorageReconcileScheduler, startStorageBackupScheduler, storageBackupTarget, surfaceHolders } from "./modules/org/index.js";
import { startMemberMailUnblockScheduler } from "./modules/org/index.js";
import { startNotificationPushScheduler, startChatLedgerVerifyScheduler, startRealtimeProbeScheduler, startChatExportSweeper, startDriverMessageSettleScheduler } from "./modules/messaging/index.js";
import { startDqExportSweeper } from "./modules/evidence/index.js";
import { startPatternSweepScheduler } from "./modules/anomalies/index.js";
import { startFuelSpendRollupScheduler, startPilotBillMailScheduler } from "./modules/fuel-spend/index.js";
import { startFinancialProjectionScheduler, startFinancialFreshnessScheduler } from "./modules/financial/index.js";
import { startFleetpalScheduler } from "./modules/fleetpal/index.js";
import { startMedstopScheduler } from "./modules/medstop/index.js";
import { startOvertureScheduler } from "./modules/overture/index.js";
import { startApiTokenExpiryScheduler } from "./modules/org/index.js";
import { recruitingLeadQuality, startLeadUncontacted, startSmsOutboxScheduler } from "./modules/recruiting/index.js";
import { startBoardEtaRecorder, startHomeTimeScheduler } from "./modules/livemap/index.js";
import { startFmcsaFeedScheduler } from "./modules/inspections/index.js";
import { startTollGpsScheduler } from "./modules/tolls/index.js";
import { startLumperReminderScheduler, startMcleodRelinkScheduler } from "./modules/mcleod/index.js";
import { startAdsDailyBrief, startAdsInsights, startAdsLeadsBackfill, startAdsOrchestrator, startAdsOutcomeFeed, startAdsReconcile } from "./modules/ads/index.js";
import { startBrokerMailReadScheduler, startBrokerMailTextScheduler } from "./modules/broker-mail/index.js";
import { startInprocessJobDrain } from "./queue/inprocessDrain.js";
import { startDispatchLane } from "./queue/dispatchLane.js";
import type { SchedulerLane } from "./schedulerLanes.js";
import {
  startLaneLease,
  supabaseLeaseStore,
  processHolderId,
  processHolderMeta,
  type LaneLease,
} from "./lib/schedulerLease.js";

/**
 * Every background scheduler, and the lane it belongs to (schedulerLanes.ts). This list is the ONE
 * place a scheduler is registered; a lane's set is derived from it, never restated beside it.
 *
 * Run each lane in EXACTLY ONE process fleet-wide. Since D-RLY2 that is enforced by the lane's
 * database lease (0506), not only by `RUN_SCHEDULERS_IN_PROCESS`: a process starts a lane's
 * schedulers only after it holds the lease, so two replicas of one service — or a second service that
 * was never told to stay out — cannot both run them.
 */
export interface ScheduledTask {
  name: string;
  lane: SchedulerLane;
  start: (env: Env) => void;
}

export const SCHEDULERS: readonly ScheduledTask[] = [
  { name: "samsara", lane: "general", start: startSamsaraScheduler }, // background auto-refresh of Samsara data
  { name: "warning-desk", lane: "general", start: startWarningDeskScheduler }, // WARNING-DESK-PLAN WD2/WD3: Samsara warnings → follow-ups every 5m
  { name: "idle-texts", lane: "general", start: startIdleTextsScheduler }, // IDLE-TEXTS-PLAN IT3: every minute, idle episodes and the gate's decision; Watch records would-texts, nothing is sent
  { name: "ops-runner", lane: "general", start: startOrchestrator }, // OPERATIONS-ORCHESTRATOR ORC-K3: every 30 s, claims due playbook runs; kill switches read before every action; partitions hourly
  { name: "follow-up-ladder", lane: "general", start: startFollowUpLadder }, // ORC-C3 (D-ORC22): every minute, an open playbook case takes its next escalation rung; rings the rung's role (and on-call when critical) via follow_up_urgent
  { name: "rebuild-on-boot", lane: "general", start: startRebuildOnBoot }, // one-time anomaly rebuild with current rules (rules-only, idempotent)
  { name: "digest", lane: "general", start: startDigestScheduler }, // weekly AI theft digest email
  { name: "ops-briefings", lane: "general", start: startOpsBriefings }, // ORC-R1 (+R5: D-ORC58 worker figures): hourly 07:00–11:59 carrier time, daily + Monday weekly operations briefing email; once per period via the delivery ledger
  { name: "dq-alerts", lane: "general", start: startDqAlertScheduler }, // DQ expiry threshold alerts: ledger rows + one office email per run (C3)
  { name: "nightly-reconcile", lane: "general", start: startNightlyReconcileScheduler }, // per-org 03:00 self-heal: EFS repair (our own store, no SOAP) -> rescore -> rebuild
  { name: "efs-ingest", lane: "general", start: startEfsIngestScheduler }, // per-org auto-ingest of EFS reports (XLSX/CSV — Storage or the M365 mailbox, never WEX)
  { name: "efs-soap-poller", lane: "egress", start: startEfsSoapPoller }, // per-org EFS SOAP acquisition (posted + rejected feeds); gated on EFS_SOAP_ENABLED
  // inprocess mode only: executes queued-as-rows repair jobs — no-op in queue mode. Split by lane so the
  // EFS re-fetch dials WEX from the egress process and the rest stays off it.
  { name: "job-drain:egress", lane: "egress", start: (env) => startInprocessJobDrain(env, "egress") },
  { name: "job-drain:general", lane: "general", start: (env) => startInprocessJobDrain(env, "general") },
  { name: "efs-processing", lane: "general", start: startEfsProcessingScheduler }, // durable post-acquisition scoring + alert emission
  { name: "efs-soap-cert-expiry", lane: "egress", start: startEfsSoapCertExpiryWatcher }, // daily: warn before an mTLS client certificate takes the feed down
  // daily: refresh the EFS card mirror + the status poll. CARD MANAGEMENT — the one WEX operation group
  // that checks the source IP, so it can only run from the whitelisted service.
  { name: "efs-card-sync", lane: "egress", start: startEfsCardSyncScheduler },
  { name: "posted-prices", lane: "general", start: startPostedPriceScheduler }, // global posted-price refresh from Pilot's public table
  { name: "pilot-price-mail", lane: "general", start: startPilotPriceMailScheduler }, // PILOT-PRICE-MAIL-PLAN: every 20 min, load the emailed Pilot "Better Of" quote (48 h link) into fuel_prices; OFF without EFS_GRAPH_* + EFS_INGEST_ORG_ID
  { name: "pilot-bill-mail", lane: "general", start: startPilotBillMailScheduler }, // PILOT-INVOICE-FORMAT-ANALYSIS §4: hourly, record each weekly Pilot bill PDF from the Pilot-Bills folder and check it; OFF without EFS_GRAPH_* + EFS_INGEST_ORG_ID
  { name: "pilot-sftp", lane: "general", start: startPilotSftpScheduler }, // PILOT-SFTP-FEED-PLAN: every 30 min, keep each new file from Pilot's SFTP drop and load Price Quotes into fuel_prices (Transaction files held until their reader); OFF without PILOT_SFTP_* + EFS_INGEST_ORG_ID
  { name: "duty-session-sweeper", lane: "general", start: startDutySessionSweeper }, // close abandoned driver shifts so their truck is released (D44.5)
  { name: "storage-reconcile", lane: "general", start: startStorageReconcileScheduler }, // §13.5/M11 + DQF B7: nightly orphan sweep of every evidence bucket
  { name: "member-mail-unblock", lane: "general", start: startMemberMailUnblockScheduler }, // hourly: an office member's address on Brevo's blocklist is taken off and audited (memberMailUnblock.ts, 2026-11-28)
  { name: "storage-backup", lane: "general", start: startStorageBackupScheduler }, // D13: nightly copy of every evidence bucket to the off-provider S3 bucket; OFF unless STORAGE_BACKUP_* set
  { name: "notification-push", lane: "general", start: startNotificationPushScheduler }, // Expo Push delivery of pending notification_events (5N/Phase 6)

  { name: "driver-message-settle", lane: "general", start: startDriverMessageSettleScheduler }, // ORC-M2 D-ORC15: every 2 min, what became of the orchestrator's driver messages (push, read, reply), from our own tables
  { name: "dq-export-sweeper", lane: "general", start: startDqExportSweeper }, // D-BD4: a finished audit binder is a PII aggregate with a 7-day life
  { name: "pattern-sweep", lane: "general", start: startPatternSweepScheduler }, // durable enrichment requests survive queue dispatch outages
  { name: "fuel-spend-rollup", lane: "general", start: startFuelSpendRollupScheduler }, // 0244: nightly re-derivation of the daily fuel-spend rollup
  { name: "financial-projection", lane: "general", start: startFinancialProjectionScheduler }, // P3.4: nightly projection of staging into financial_entries
  { name: "fleetpal", lane: "general", start: startFleetpalScheduler }, // hourly per-org FleetPal sweep (F8); OFF unless FLEETPAL_SYNC_ENABLED
  { name: "medstop", lane: "general", start: startMedstopScheduler }, // hourly Med-Stop roster/pool/selection mirror (MEDSTOP MS1); OFF unless MEDSTOP_SYNC_ENABLED
  { name: "repair-sweeps", lane: "general", start: startRepairSweeps },
  { name: "repair-bill-intake", lane: "general", start: (env) => void startBillIntakeScheduler(env, { orgsOn: repairBillOrgsOn }) }, // RW-B3 + RW-B4w (D-RW18, D-RW54): every 2 min, move each stored repair bill into document intake + the bills ledger, only for orgs with an approved bills mailbox whose repair_bills worker is not off // RW-F1w (D-RW51): every 5 min, per org with FleetPal, start a run per 360 repair work order waiting or approved; the runner's mode gates every action
  { name: "overture", lane: "general", start: startOvertureScheduler }, // RW-S1a (REPAIR-SEARCH RS4): daily, load a newer monthly Overture extract from its GitHub release; OFF unless OVERTURE_LOAD_HOURS
  { name: "api-token-expiry", lane: "general", start: startApiTokenExpiryScheduler }, // INTEGRATION-API-PLAN D-API20: hourly, an API token 30/7/1 day(s) from expiry (or just expired) notifies its creator and the admins; deduped per threshold
  { name: "broker-mail-texts", lane: "mail", start: startBrokerMailTextScheduler }, // BROKER-MAIL-READER-PLAN P3: minute tick + its own text drain; texts OFF until an admin switches them on
  { name: "broker-mail-read", lane: "mail", start: startBrokerMailReadScheduler }, // BROKER-MAIL-WORKER-PLAN BMW-4: every minute, the AI reads each load email with stored text (asks, urgency, references); OFF unless BROKER_MAIL_READING, Shadow: nothing shows it yet
  { name: "training-held-texts", lane: "general", start: startTrainingHeldTextsScheduler }, // 0769: every 2 min, training texts held for texting hours go when the window opens at the person's truck
  { name: "sms-outbox", lane: "general", start: startSmsOutboxScheduler }, // A-11/C2d: five-minutely drain of texts queued for their recipient's civil hours
  { name: "board-eta-recorder", lane: "general", start: startBoardEtaRecorder }, // DB7: hourly sample of the dispatch board's ETAs, scored later against arrivals
  { name: "home-time", lane: "general", start: startHomeTimeScheduler }, // HOME-TIME D-HT13: every 15 min, ends finished home time and sends its three alerts

  { name: "lumper-reminders", lane: "general", start: startLumperReminderScheduler }, // LUMPER-REVISED-RC LRC4: weekdays 08:00 carrier time, only for carriers that switched it on (D-LRC9)
  { name: "toll-gps", lane: "general", start: startTollGpsScheduler }, // TOLLS TL8a (0636): learns toll plazas and stores what Samsara saw at each toll, oldest first
  { name: "fmcsa-feed", lane: "general", start: startFmcsaFeedScheduler }, // IC1 (0457): daily snapshot of FMCSA's public record of our roadside inspections
  { name: "mcleod-relink", lane: "general", start: startMcleodRelinkScheduler }, // D-LA3 via D-RLY12: every 10 min, re-make the links of loads whose codes resolve now
  { name: "financial-freshness", lane: "general", start: startFinancialFreshnessScheduler }, // D-FIN3: six-hourly — a stale McLeod financial sweep or a failed finance job becomes a finding
  // CHA1 (D-CHAT12): 05:00 Central, recompute each org's chat hash chain; a break alerts the holders of
  // `chat.compliance` (CHA2; admins by default). CHA4: the head is anchored nightly in the storage backup's
  // S3 bucket and checked against it first (null = no bucket, staging).
  {
    name: "chat-ledger-verify",
    lane: "general",
    start: (env) => startChatLedgerVerifyScheduler(env, storageBackupTarget(env), (admin, orgId) => surfaceHolders(admin, orgId, "chat.compliance")),
  },
  { name: "realtime-probe", lane: "general", start: startRealtimeProbeScheduler }, // CHA4 (0515): every 15 min, a broadcast from the database must reach a subscriber; /api/version → realtime
  { name: "chat-export-sweeper", lane: "general", start: startChatExportSweeper }, // CHA3b (0517): an office chat export's files have a 7-day life; the record stays
  { name: "ads-orchestrator", lane: "general", start: (env) => startAdsOrchestrator(env, recruitingLeadQuality) }, // A6 (D-AD16): every minute, one ads_step job per campaign with agent work; with ADS_ENABLED off it runs under the brake (pause only)
  { name: "ads-leads-backfill", lane: "general", start: startAdsLeadsBackfill }, // B4a2: hourly, one ads_leads_backfill job per connected Meta connection (48 h window → LeadSink); OFF unless ADS_ENABLED
  { name: "ads-insights", lane: "general", start: startAdsInsights }, // B5a: hourly, one ads_insights job per connected Meta connection (3 local days, hourly grain → ads_spend_hourly); OFF unless ADS_ENABLED
  { name: "ads-reconcile", lane: "general", start: startAdsReconcile }, // B5c: daily, one ads_reconcile job per connected Meta connection (28-day insights re-read + Meta vs our rows → external_change); OFF unless ADS_ENABLED
  { name: "ads-daily-brief", lane: "general", start: startAdsDailyBrief }, // F1b: hourly from 07:00 Central, one ads_daily_brief job per carrier with a connected Meta connection (yesterday's fold → analyst → ads_brief bell, once a day); OFF unless ADS_ENABLED
  { name: "ads-outcome-feed", lane: "general", start: startAdsOutcomeFeed }, // B6: daily, one ads_outcome_feed job per Meta/simulator connection whose carrier turned the feed on in Ads settings (Q-AD40); OFF unless ADS_ENABLED

  // DSW-R0 (D-DSW73): the dispatch workers' claim loop, alone in its lane and its container (worker-dispatch).
  { name: "dispatch-claim", lane: "dispatch", start: startDispatchLane },

  { name: "lead-uncontacted", lane: "general", start: startLeadUncontacted }, // D2c: every 5 min, one lead_uncontacted job per carrier with new leads; rings once per lead past alerts.uncontacted_lead_minutes; OFF unless ADS_ENABLED
];

/** A lane's schedulers, in registration order. Pure; exported for the partition test. */
export function schedulersInLane(lane: SchedulerLane): ScheduledTask[] {
  return SCHEDULERS.filter((s) => s.lane === lane);
}

/** Start one lane's schedulers in this process. The caller holds the lane's lease. */
export function startLane(env: Env, lane: SchedulerLane): void {
  const tasks = schedulersInLane(lane);
  for (const task of tasks) task.start(env);
  console.log(`[schedulers] lane ${lane} started: ${tasks.map((t) => t.name).join(", ")}`);
}

let reclaimed = false;
/**
 * Clear job slots left "running" by a dead process before this process's schedulers claim any. Safe
 * with other processes alive: it fails only rows whose heartbeat lease has EXPIRED (P0-4).
 */
function reclaimOnce(env: Env): void {
  if (reclaimed || !env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return;
  reclaimed = true;
  reclaimInterruptedJobs(getSupabaseAdmin(env))
    .then((n) => n > 0 && console.log(`[jobs] reclaimed ${n} interrupted job(s) from a previous process`))
    .catch((e) => console.error("[jobs] reclaim failed:", e instanceof Error ? e.message : e));
}

/**
 * Compete for each lane in `env.SCHEDULER_LANES`; start a lane's schedulers when its lease is held.
 * `onLost` is the process's answer to a lease taken away — production exits, so the platform restarts
 * it as a clean standby (lib/schedulerLease.ts says why a scheduler cannot be stopped in place).
 * Returns the leases so shutdown can release them for a fast hand-over.
 */
export function startSchedulerLanes(env: Env, onLost: (lane: SchedulerLane, reason: string) => void): LaneLease[] {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    // Local without a database: there is nothing to lease against, and nothing the schedulers could
    // reach either. One process by construction.
    console.warn("[schedulers] no Supabase configured — starting lanes without a lease (local only)");
    for (const lane of env.SCHEDULER_LANES) startLane(env, lane);
    return [];
  }
  const store = supabaseLeaseStore(getSupabaseAdmin(env));
  const holder = processHolderId();
  const meta = processHolderMeta();
  console.log(`[schedulers] competing for lane(s) ${env.SCHEDULER_LANES.join(", ")} as ${holder}`);
  return env.SCHEDULER_LANES.map((lane) =>
    startLaneLease({
      lane,
      holder,
      store,
      meta,
      onAcquired: () => {
        reclaimOnce(env);
        startLane(env, lane);
      },
      onLost: (reason) => onLost(lane, reason),
    }),
  );
}

