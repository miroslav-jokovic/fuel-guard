-- 0709 — the carrier's dispatch line: the one number a driver's app calls when the office is needed now
-- (LOAD-WIZARD-PLAN Q-LW7, ruled by the owner 2026-12-03: "one org-level dispatch line in Settings").
--
-- THE GAP. D-LW8 says a driver whose placards are not approved within ten minutes gets a one-tap call, and every
-- "call dispatch" in the driver app needs a number. 360 held none a driver may dial: McLeod's dispatcher rows carry
-- no phone, and the office mobiles in `notification_contacts` (0598) were consented for RECEIVING alerts, not for
-- being rung by drivers. One number the carrier already answers needs no new consent and works at night, when the
-- load's own dispatcher is off shift.
--
-- WHY ON `organizations`. It is a fact about the carrier of the same kind as `dot_number` and the address (0282),
-- edited on the same Settings › Organization form, and there is exactly one per carrier.
--
-- E.164 so the app dials it as stored (`tel:+1…`); the Settings form normalises what the office types. Nullable:
-- an org that has not set it shows no call button, never a wrong number. No reader ships in this merge
-- (lint:migration-ordering); the Settings form and the driver payload follow in the next.
alter table public.organizations
  add column dispatch_phone_e164 text
    check (dispatch_phone_e164 is null or dispatch_phone_e164 ~ '^\+[1-9][0-9]{7,14}$');

comment on column public.organizations.dispatch_phone_e164 is
  'LOAD-WIZARD-PLAN Q-LW7 (0709): the carrier''s dispatch line, E.164, the number a driver''s app calls. Null = no call button.';
