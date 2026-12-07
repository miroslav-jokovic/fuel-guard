-- Silvicom 360 — 0730 D-ORC121: a driver's consent may be recorded as the owner's ATTESTATION of the consent a
-- company driver already gave (docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md D-ORC121; owner 2026-12-07).
--
-- ── WHAT GAP ─────────────────────────────────────────────────────────────────────────────────────────
-- Every company driver (W-2) gave the carrier their mobile number for their work and already takes work texts
-- and calls on it every day. That is prior express consent, which may be oral, for texts and calls about that
-- work — the TCPA's written-consent rule is for telemarketing (47 CFR §64.1200(a)(2)), and an AI voice needs the
-- same prior express consent, not a different kind (FCC 24-17). The send gates read `driver_contact_consents`
-- (0713) only, and production holds no row for any of them, so every automated text and call is refused for
-- drivers who agreed long ago. 0713's grant methods cannot say what happened: `verbal` claims the office read the
-- filed script to the driver, which nobody did, and `web_form` claims a signature.
--
-- ── THE METHOD ───────────────────────────────────────────────────────────────────────────────────────
-- `attested`: a GRANT, by the owner's word that the driver already agreed as part of their employment. Like
-- `verbal`, a person vouches for it, so `recorded_by` is required (the owner), and `words` + `words_version` are
-- the exact statement the owner confirmed (`DRIVER_EMPLOYMENT_ATTESTATION`, shared). It speaks for texts and for
-- calls, one row each, as every grant does (0713: a grant names one channel). Owner-operators' drivers (1099) are
-- never attested — the API plans them out and they get the signed form (CN1) — but that is the planner's rule,
-- read from the roster's driver type, not a CHECK: this table does not know who employs whom.
--
-- ⚠ DEPLOY WINDOW: the two CHECKs are WIDENED. Old code never writes `attested`, so it meets the new schema
-- unchanged, and no `attested` row exists for old code to read until the owner presses the button the same merge
-- ships. A release applies this before the code. On staging, `migrate-staging` may land minutes after the image:
-- an attestation pressed in that window is refused (23514) and nothing is written — pressed again, it records.
--
-- Rollback: restore 0713's two CHECKs and its recorded_by CHECK (refused while any `attested` row exists — which is
-- the point: those rows are evidence, RETENTION_FORBIDDEN, and the guard refuses their removal, DC011).

alter table public.driver_contact_consents drop constraint if exists driver_contact_consents_method_check;
alter table public.driver_contact_consents add constraint driver_contact_consents_method_check
  check (method in ('verbal', 'web_form', 'sms_start', 'attested', 'sms_stop', 'call', 'driver_app', 'reply', 'office'));

alter table public.driver_contact_consents drop constraint if exists driver_contact_consents_method_state;
alter table public.driver_contact_consents add constraint driver_contact_consents_method_state check (
  case state
    when 'granted' then method in ('verbal', 'web_form', 'sms_start', 'attested') and words_version is not null
    else method in ('sms_stop', 'call', 'driver_app', 'reply', 'office')
  end);

-- A person's word recorded by a person names that person — the owner, for an attestation.
alter table public.driver_contact_consents drop constraint if exists driver_contact_consents_recorded_by;
alter table public.driver_contact_consents add constraint driver_contact_consents_recorded_by
  check (method not in ('verbal', 'office', 'attested') or recorded_by is not null);

comment on table public.driver_contact_consents is
  'ORC-CN0 (D-ORC72b, D-ORC80/81), widened by 0730 (D-ORC121): a driver''s consent to texts and to automated calls — one append-only row per grant or revocation, per channel, with the exact words, the method and who recorded it. Grants: verbal (the filed script, read), web_form (signed), sms_start (their START), attested (the owner''s word that a company driver already agreed as part of their employment). The newest row per (driver, channel) decides. driver_text_numbers stays the line''s send state until its reader moves here (D-ORC72c). Retention-forbidden.';
