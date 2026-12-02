-- Silvicom 360 — 0690 notification categories `ops_briefing_daily`, `ops_briefing_weekly`
-- (docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md D-ORC25, ORC-R1, Q-ORC11)
--
-- ── WHY ──────────────────────────────────────────────────────────────────────────────────────────
-- The operations briefings (daily 07:00 to admins and fleet managers, weekly Monday 07:00 to the owner)
-- are routed alerts (packages/shared/src/briefingAlerts.ts): an alert's key is also its bell category,
-- and `notification_events` checks the category. The bell carries two things: "your briefing is ready"
-- for a carrier that switches the bell on for a briefing, and — D-ORC25 — "the briefing was NOT sent",
-- because a figure failed to compute and a briefing with a hole in it is not mailed.
--
-- The email itself needs nothing here: its delivery row goes in `notification_deliveries` (0598), whose
-- `alert` column is free text checked by the API against the catalogue, not by a CHECK.
--
-- ── WHY THE SENDER FOLLOWS IN A SEPARATE MERGE ───────────────────────────────────────────────────
-- The CHECK widens here, and the two words join `NOTIFICATION_CATEGORIES` in the same merge (the contract
-- and the CHECK move together — `notificationCategoryCheck.test.ts`). The scheduler that WRITES them ships
-- in the next merge (ORC-R1b; 0477's reasoning: a sender on a database not yet migrated would have its
-- insert refused). The list below is 0689's with the two appended; no migration between 0689 and this
-- one redefines the CHECK.
--
-- Rollback: restore 0689's CHECK (delete any `ops_briefing_*` rows first).

alter table public.notification_events drop constraint if exists notification_events_category_check;
alter table public.notification_events add constraint notification_events_category_check check (category in (
  'load_offered', 'load_changed', 'load_canceled', 'message_received', 'duty_auto_closed',
  'performance_week', 'training_due', 'system', 'hazmat_review', 'hazmat_cleared', 'hazmat_rejected',
  'fuel_alert', 'declined_alert', 'efs_processing_failed', 'efs_feed_stale',
  'dq_expiring', 'dq_expired', 'dq_missing', 'dq_license_status', 'dq_mvr_received',
  'application_stalled', 'application_ready_to_screen', 'card_status_changed', 'drug_alcohol_result',
  'roadside_feed_stale', 'medstop_connection', 'roadside_repair_due', 'roadside_report_needs_review',
  'unit_file_expiring', 'unit_file_expired', 'chat_mention', 'chat_reply',
  'ads_overspend', 'ads_rejected', 'ads_no_leads', 'ads_external_change', 'ads_token_expiring', 'ads_brief',
  'ads_pause_failed', 'lead_new', 'lead_uncontacted', 'lead_intake_failing', 'ads_lead_quality',
  'ads_creative_retired', 'ai_assistant_budget', 'ads_creative_refresh', 'unit_note_mention',
  'home_time_return_due', 'home_time_overdue', 'home_time_truck_limit',
  'lumper_rc_waiting', 'lumper_rc_missing_billed', 'lumper_billing_gap',
  'broker_mail_waiting', 'broker_mail_backup',
  'follow_up_urgent',
  'api_token_expiring',
  'ops_briefing_daily', 'ops_briefing_weekly'
));
