-- Silvicom 360 — 0689 notification category `api_token_expiring`
-- (docs/plans/architecture/INTEGRATION-API-PLAN.md D-API20, API-3c)
--
-- ── WHY ──────────────────────────────────────────────────────────────────────────────────────────
-- An API token lives at most 365 days (Q-API5 (a)), and an expired one answers the partner's system
-- with the same 401 a wrong one gets: the integration stops, and nothing in the product says a word.
-- D-API20: "Thirty days before a token expires, its creator and the org's admins get the notice
-- through the existing notifications path. Expiry is never silent." This is that notice's category —
-- `ads_token_expiring`'s twin for our own tokens.
--
-- ── WHY THE EMITTER FOLLOWS IN A SEPARATE MERGE ───────────────────────────────────────────────────
-- The CHECK widens here; the daily sweep that writes the category, and `NOTIFICATION_CATEGORIES` in
-- packages/shared/src/notificationsContract.ts, ship in the next merge (`lint:migration-ordering`; 0477's
-- reasoning: an emitter on a database not yet migrated would have its insert refused). The list below is
-- 0654's with `api_token_expiring` appended; no migration between 0654 and this one redefines the CHECK.
--
-- Rollback: restore 0654's CHECK (delete any `api_token_expiring` rows first).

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
  'api_token_expiring'
));
