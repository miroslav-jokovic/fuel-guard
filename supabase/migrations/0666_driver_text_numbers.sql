-- 0666 — the driver-operations texting line: which numbers agreed to texts, and which said STOP
-- (docs/plans/training/SAFETY-VIDEOS-AND-QUIZZES-ANALYSIS-2026-11-24.md D-TR11 / Q-TR9 (a), D-TR19).
--
-- ── WHAT GAP ─────────────────────────────────────────────────────────────────────────────────────
-- A training link could be texted only to an APPLICANT, on the applicants' toll-free number and the
-- consent the applicant gave on their own application page (SMS-OPT-IN-PLAN). That number's carrier
-- filing describes applicant texts and nothing else, so a hired driver, or a person the office sends
-- the films to by phone number (0663), got an email or a link the office had to copy into its own
-- phone. The owner ruled (2026-11-28, on D-TR11's (a)): a second number of its own, for driver
-- operations, verified for what it carries, and texts to anybody the office names.
--
-- ── THE SHAPE ────────────────────────────────────────────────────────────────────────────────────
-- · One row per (carrier, number). `agreed_*` is the consent: the office member who said the person
--   agreed, when, and the exact words they confirmed (`consent_text`, so a later rewording does not
--   rewrite what an old row means). There is no code-by-text confirmation as `notification_contacts`
--   has: the person is not at our page, they are on the other end of the office's phone call.
-- · `stopped_at` is the person's own STOP to the driver-operations number. Only their START lifts it;
--   the office ticking "they agreed" again does NOT (the API refuses), because the last word that
--   number sent us was STOP.
-- · No driver foreign key on purpose: consent and STOP belong to the NUMBER (that is what the carrier
--   blocks and what the person controls), and a driver merged, re-hired or removed must not carry a
--   STOP away with them. So `merge_driver` has nothing to move.
-- · Pinned in RETENTION_FORBIDDEN beside `sms_consents`: the TCPA limitation period runs four years
--   from a message, and this row is the only answer to "why did you text this person".
-- · RLS on, no client policies: the API reads and writes with the service role and filters on
--   `org_id` itself.
--
-- ⚠ DEPLOY WINDOW: a new table, nothing reads it before the code in the same merge. Exempt from the
-- column-then-reader rule (new tables are).
--
-- Rollback: drop the table (nothing else references it).

create table if not exists public.driver_text_numbers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  -- +1 and ten digits, the shape `normaliseUsPhone` writes and 0663's recipient_phone holds.
  phone text not null check (phone ~ '^\+1[2-9][0-9]{9}$'),
  agreed_at timestamptz not null,
  agreed_by uuid references auth.users(id) on delete set null,
  consent_text text not null check (length(consent_text) between 10 and 600),
  stopped_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, phone)
);

-- STOP arrives with a number and nothing else, and is honoured for every carrier holding it.
create index if not exists driver_text_numbers_phone_idx on public.driver_text_numbers (phone);

alter table public.driver_text_numbers enable row level security;

comment on table public.driver_text_numbers is
  'D-TR19 (0666): numbers that agreed to texts on the driver-operations line (who said so, when, the words), and their own STOP. Service-role only (RLS, no policies). Retention-forbidden.';
