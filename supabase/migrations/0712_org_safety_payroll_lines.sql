-- 0712 — the carrier's safety and payroll lines: the other two numbers the driver app's one-tap call dials
-- (DRIVER-APP-ENTERPRISE-PLAN DF-8, S8c: "Messages plus one-tap call: dispatch, safety, payroll").
--
-- WHY BESIDE 0709's DISPATCH LINE, NOT IN `driver_app_features`. The plan's S8c text put safety and payroll in the
-- feature table's config. Q-LW7 (owner, 2026-12-03) then ruled that "call dispatch" dials ONE org-level number on
-- Settings › Organization (0709 `dispatch_phone_e164`). Three numbers a driver may call are one kind of fact about the
-- carrier — like `dot_number` and the address — so they live together, are edited on one form, and are validated by
-- one rule. A feature's config is how an app surface BEHAVES; a phone number is not that.
--
-- Same shape as 0709: E.164 so the app dials what is stored, nullable so an org that has not set one shows no button
-- (never a guessed number). Not office mobiles from `notification_contacts` (0598) — those were consented for
-- receiving alerts, not for being called by drivers. No reader ships in this merge (lint:migration-ordering): the
-- Settings form, the bootstrap and the app's call rows follow in the next.

alter table public.organizations
  add column if not exists safety_phone_e164 text
    check (safety_phone_e164 is null or safety_phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  add column if not exists payroll_phone_e164 text
    check (payroll_phone_e164 is null or payroll_phone_e164 ~ '^\+[1-9][0-9]{7,14}$');

comment on column public.organizations.safety_phone_e164 is
  'DRIVER-APP-ENTERPRISE-PLAN DF-8 (0712): the carrier''s safety line, E.164, one of the numbers the driver app calls. Null = no call row.';
comment on column public.organizations.payroll_phone_e164 is
  'DRIVER-APP-ENTERPRISE-PLAN DF-8 (0712): the carrier''s payroll line, E.164, one of the numbers the driver app calls. Null = no call row.';
