-- The load carries the broker's own load number: `loads.broker_ref` (BROKER-MAIL-WORKER-PLAN D-BMW3, BMW-1).
--
-- Brokers write THEIR load number ("C.H. Robinson Load# 576832035"), and McLeod keeps it in the order's
-- `blnum`. The mirror has it on 13,089 of 13,134 movements of the last 30 days, and no core table had it.
-- Broker mail matches on it from 0750; the dispatch workers' `load_booking` needs the same number to find an
-- order that already exists (DISPATCH-WORKERS-PLAN re-ruling, 2026-12-09).
--
-- WHY NOT `bol_number`. 0659 created `bol_number` as "McLeod's orders.blnum", and nothing fills it yet. At
-- Silvicom, `blnum` is the broker's number, not the bill of lading's (577366303 is a C.H. Robinson load).
-- `bolTieOut` (packages/shared/src/bolTieOut.ts) compares a scanned BOL's number with `bol_number`, so
-- filling it from `blnum` would mark nearly every driver's BOL "disagrees". `bol_number` stays empty until a
-- true BOL number has a source.
--
-- WHO WRITES IT. The McLeod projection (`projectMcleodMovement`) writes it from the next merge, beside
-- `consignee_ref`. That code ships separately (`lint:migration-ordering`). This migration fills it once for
-- loads touched in the last 45 days, the broker-mail matching window. A load joins its movements on
-- `loads.ref = order_id`: measured 2026-12-09, 13,475 of 13,475 recent loads (`external_id` is "TMS:<n>").
-- The index is spelled in built-ins, the normalisation broker mail compares by. An index calling
-- `mailgw_norm_token` is computed as the user saving the load, who may not run it (0748's lesson).
--
-- raw-access-waiver: one-time backfill of loads.broker_ref from mcleod_dispatch_movements.blnum, the
-- projection's own source column. After this, only the projection reads the raw mirror.

alter table public.loads add column if not exists broker_ref text; -- orders.blnum: the broker's own load number (D-BMW3)
comment on column public.loads.broker_ref is
  '0749 (BROKER-MAIL-WORKER-PLAN D-BMW3): McLeod orders.blnum, which at Silvicom is the broker''s own load number. Written by the McLeod projection. Not the bill of lading number (bol_number).';
create index if not exists idx_loads_org_norm_broker_ref on public.loads (org_id, (upper(regexp_replace(coalesce(broker_ref, ''), '[^A-Za-z0-9]', '', 'g'))));

update public.loads l
   set broker_ref = m.blnum
  from (select distinct on (org_id, order_id) org_id, order_id, blnum
          from public.mcleod_dispatch_movements
         where blnum is not null
         order by org_id, order_id, last_seen_at desc) m
 where m.org_id = l.org_id and m.order_id = l.ref and l.source = 'tms' and l.provider = 'mcleod'
   and l.updated_at > now() - interval '45 days' and l.broker_ref is distinct from m.blnum;
