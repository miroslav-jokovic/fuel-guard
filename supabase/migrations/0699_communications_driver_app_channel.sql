-- ORC-M2 (lane M), after the driver-channel ruling (owner, 2026-12-02; OPERATIONS-ORCHESTRATOR-PLAN D-ORC18
-- amended, orchestrator-log/2026-12-02-driver-channel-ruling.md): drivers are messaged through Silvicom 360's
-- OWN driver app (a message in the driver's thread plus a push), then consented SMS, then a call by a person.
-- Nothing is sent through Samsara, and Q-ORC3 (the Write Messages scope) is withdrawn.
--
-- 0694 wrote the ledger's channel list for the plan as it stood that morning, with `samsara_app` first. This
-- replaces it with `driver_app`: a message in our own driver thread (`messages`, 0096/0511), which has our
-- own id from the moment it is written, our own read marker (`thread_participants.last_read_at`) and the
-- driver's reply as the next row in the same thread (D-ORC15 amended).
--
-- · Replaced, not added beside: no row has ever held `samsara_app` (its only writer was ORC-M2's first
--   version, PR #2920, closed unmerged by the ruling), and a channel nothing may send on is a value a later
--   writer would pick by mistake. The ADD below validates every existing row, so if one did exist this
--   migration would stop rather than leave it unreadable.
-- · Deploy window (MIGRATION-DISCIPLINE §the-deploy-window): code on main before this names no
--   `driver_app` and writes no `samsara_app`, so it meets either constraint. The writer of `driver_app`
--   (ORC-M2's actions) merges only after migrate-staging applies this (process v2 R2: a changed CHECK waits).

alter table public.communications drop constraint communications_channel_check;
alter table public.communications add constraint communications_channel_check
  check (channel in ('driver_app', 'sms', 'push', 'email', 'call'));

comment on column public.communications.channel is
  'ORC-M1/M2 (D-ORC17, D-ORC18 amended 2026-12-02): driver_app (a message in the driver''s thread in our driver app) · sms (Telnyx) · push (Expo) · email (Brevo) · call (a person''s call, logged). Never a Samsara send.';

comment on function public.communication_events_ensure_partitions(date, int) is
  'ORC-M1: creates communication_events_default and the UTC month partitions from p_from through p_months_ahead (>= 1) after it, named by scripts/lib/partitions.mjs''s rule. Idempotent. Called by 0694 and once a UTC day by the driver-message settle tier (ORC-M2).';
