-- Silvicom 360 — 0696 the orchestrator's global kill switch (ORC-K3,
-- docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md D-ORC11)
--
-- D-ORC11 names three kill switches, read before EVERY action, never at run start: the org × playbook mode
-- (ops_playbook_settings, 0691), the org cap row '*' (0691), and a global `ops.disabled`. 0691 stored the
-- first two; nothing stored the third — there is no platform settings table in this repo (searched
-- 2026-12-02: platform_* tables are admins, audit, alert recipients, release approvals, scheduler leases,
-- realtime health). An environment variable was rejected for the reason D-AIN11 gives: it needs a redeploy,
-- and a kill switch that takes the nine-minute deploy window to bite is not one.
--
-- One row, platform-wide (no org_id — it stops every carrier's playbooks at once; tenantIsolation.mjs
-- NO_ORG_COLUMN records why). `disabled = true` needs a reason, so the row explains itself. The runner reads
-- it before each action and treats an UNREADABLE row as disabled (fail closed).
--
-- Who flips it: today a platform admin in the SQL editor, which is instant. A console button is ORC-K4's
-- (platform-admin only), named in the K3 log entry.
--
-- ⚠ DEPLOY WINDOW: a new table, so its first reader ships in the same merge (docs/MIGRATION-DISCIPLINE.md:
-- new tables are exempt). Code that runs before this migration reads no row → fails closed → the runner
-- acts on nothing, which is the safe direction.
-- Rollback: drop table public.ops_global_switch.

create table if not exists public.ops_global_switch (
  id boolean primary key default true check (id),
  disabled boolean not null default false,
  reason text check (length(reason) <= 500),
  changed_by uuid references auth.users(id) on delete set null,
  changed_at timestamptz not null default now(),
  check (not disabled or reason is not null)
);
alter table public.ops_global_switch enable row level security;
comment on table public.ops_global_switch is
  'OPS D-ORC11 (0696): the one platform-wide orchestrator kill switch (ops.disabled). One row; read before every action; unreadable = disabled. Service-role only.';

insert into public.ops_global_switch (id) values (true) on conflict (id) do nothing;
