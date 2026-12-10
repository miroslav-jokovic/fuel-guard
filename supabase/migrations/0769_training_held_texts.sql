-- Silvicom 360 — a training text sent outside texting hours waits and goes out when they open, instead of
-- being refused (owner 2026-12-10: "proceed as proposed").
--
-- What happened: the office sent a course to a phone-number recipient at 11:01 CT. The driver line texts
-- only 9 am–8 pm where the person's truck is, and a person with no truck gets the window that is civil in
-- every US zone at once, 1–6 pm Central (D-ORC74, `canSendSmsInZones`). The send was refused with a toast,
-- the office was handed the link to copy, and the person was never texted — the office read it as "the
-- SMS never went". The idle texts and the applicant outbox (A-11, 0376) already wait for the window; the
-- training Send was the one driver-line sender that did not.
--
-- One row per held text. The link is NOT stored: a plaintext bearer token in the database is what 0232
-- and Q-AX5 refused, and 0376 kept to it. The drain mints a fresh link at the moment it texts (rotating
-- the assignment's `token_hash`, as Send again does), so nothing held here is a working credential.
-- At most one open row per assignment: Send again settles the open one as `cancelled` before it sends.
--
-- `outcome`: sent = texted; refused = the line said no when the window opened (STOP since, consent gone,
-- the provider refused) with the office's sentence in `detail`; cancelled = the link was cancelled, the
-- course finished, or the office sent again. A row is settled once and never reopened, except by the
-- drain itself when the window it waited for turned out shut (the truck moved zones): it moves
-- `not_before` on the still-open row and never settles it.
--
-- A new table, so no deploy-window ordering applies (docs/MIGRATION-DISCIPLINE.md: new tables are
-- exempt) and its writer ships in this merge. No `drivers` reference: an assignment is never deleted
-- (0648 TR020), so the only cascade is an organisation's own.

create table if not exists public.training_held_texts (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references public.organizations(id) on delete cascade,
  assignment_id  uuid not null references public.training_assignments(id) on delete cascade,
  not_before     timestamptz not null,
  created_at     timestamptz not null default now(),
  -- The office member whose Send was held; null never happens today but a drain re-hold keeps the row's own.
  created_by     uuid,
  settled_at     timestamptz,
  outcome        text check (outcome in ('sent', 'refused', 'cancelled')),
  detail         text check (detail is null or char_length(detail) <= 500),
  constraint training_held_texts_settled_together check ((settled_at is null) = (outcome is null))
);

create unique index if not exists ux_training_held_texts_open
  on public.training_held_texts (assignment_id) where settled_at is null;
create index if not exists ix_training_held_texts_due
  on public.training_held_texts (org_id, not_before) where settled_at is null;
create index if not exists ix_training_held_texts_assignment
  on public.training_held_texts (org_id, assignment_id, created_at desc);

-- No client policies: the office reads it through the API (service role, org-filtered), deny-all otherwise.
alter table public.training_held_texts enable row level security;
