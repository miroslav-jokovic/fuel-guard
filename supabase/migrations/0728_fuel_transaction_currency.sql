-- 0727 — a fill's currency, derived from the EFS line it was made from (INTEGRATION-API-PLAN Q-API10 (a)).
--
-- WHY. `/v1` publishes money as a decimal string WITH its currency (D-API13). `fuel_transactions` carries
-- `total_cost` and `price_per_gal` but no currency, so `/v1/fuel-transactions` has shipped without its
-- money since API-4b. The currency is on the raw EFS line (`efs_transactions.currency`); the owner ruled
-- (a): record it on the fill, derived from that line — never a constant "USD" typed beside it.
--
-- MEASURED on production 2026-12-06 (read-only): 22,553 fills, all `source = 'fuel_card'`. 22,087 carry
-- `transaction_id`, and every one of them joins an `efs_transactions` line on (org_id, transaction_id);
-- every joined line says USD, and no transaction's lines disagree (16,075 join more than one line — the
-- fuel and the DEF of one purchase). The other 466 have no `transaction_id`: one week, 2026-02-04 → 02-11,
-- written before the ingest stored it. They stay NULL — not known — and `/v1` withholds money for a fill
-- whose currency it does not know rather than guess.
--
-- DERIVED, LIKE `business_date` (0287/0444): a BEFORE trigger sets it from the EFS lines on every insert,
-- and again when `transaction_id` changes; whatever a writer sends is overwritten. Both writers
-- (`efsIngest.ts`, `efsSync.ts`) store the EFS line BEFORE the fill it becomes, so the line is always
-- there to read, and neither writer needed to change — so no column-then-writer merge pair either.
-- A fill is given a currency only when its transaction's lines agree on exactly one; disagreeing or
-- currency-less lines leave it NULL. (The ingest already refuses non-USD lines — audit 2026-08-09,
-- finding G — so today every known value is USD; the column states that fact instead of assuming it.)
-- A manual or imported fill has no EFS line and so no currency; the form that first writes one decides
-- how it states its currency.
--
-- THE BACKFILL IS QUIET, as 0444's was: `trg_ftxn_updated` and the 0261 satellites are disabled around
-- it, so 22k fills do not all move their `updated_at` (every `/v1` partner would otherwise re-read the
-- whole table for a field `/v1` does not publish yet) and the recon/score satellites are not rewritten.
-- When `/v1` publishes the money, its changelog tells partners to re-read once.

-- raw-access-waiver: efs_transactions is read only to finish the EFS collector's own write — the fill
-- is produced from the EFS line by modules/efs (efsIngest.ts, efsSync.ts), the owner of both tables'
-- writes; the trigger copies one field of that line onto the row the collector derives from it, and no
-- harness feature reads the raw table through it.

alter table fuel_transactions add column if not exists currency text;

alter table fuel_transactions drop constraint if exists fuel_transactions_currency_check;
alter table fuel_transactions add constraint fuel_transactions_currency_check
  check (currency is null or currency ~ '^[A-Z]{3}$');

comment on column fuel_transactions.currency is
  'ISO 4217 code of total_cost / price_per_gal (0727, Q-API10). DERIVED by trg_ftxn_currency from the '
  'EFS lines sharing (org_id, transaction_id) when they agree on one; NULL when not known. No writer can assert it.';

-- The currency the EFS lines of one transaction agree on, or NULL. Reads idx_efs_txn_transaction_id.
create or replace function fuel_transaction_currency(p_org uuid, p_transaction_id text)
returns text
language sql
stable
parallel safe
as $$
  select case when count(distinct upper(e.currency)) = 1 and count(*) = count(e.currency)
              then min(upper(e.currency)) end
    from public.efs_transactions e
   where e.org_id = p_org
     and e.transaction_id = p_transaction_id
     and p_transaction_id is not null;
$$;

comment on function fuel_transaction_currency(uuid, text) is
  'The one currency the EFS lines of a transaction agree on, else NULL (0727). Every line must carry one.';

create or replace function set_fuel_transaction_currency()
returns trigger
language plpgsql
as $$
begin
  new.currency := public.fuel_transaction_currency(new.org_id, new.transaction_id);
  return new;
end;
$$;

drop trigger if exists trg_ftxn_currency on fuel_transactions;
create trigger trg_ftxn_currency
  before insert or update of transaction_id, currency on fuel_transactions
  for each row execute function set_fuel_transaction_currency();

revoke all on function fuel_transaction_currency(uuid, text) from public, anon;
grant execute on function fuel_transaction_currency(uuid, text) to authenticated, service_role;
revoke all on function set_fuel_transaction_currency() from public, anon, authenticated;

-- ── backfill, quietly ────────────────────────────────────────────────────────────────────────────
alter table fuel_transactions disable trigger trg_ftxn_updated;
alter table fuel_transactions disable trigger trg_fuel_txn_satellites;

-- Set-based, one pass over the EFS lines (not a per-row function call), and only rows that change.
with agreed as (
  select org_id, transaction_id, min(upper(currency)) as currency
    from efs_transactions
   where transaction_id is not null
   group by org_id, transaction_id
  having count(distinct upper(currency)) = 1 and count(*) = count(currency)
)
update fuel_transactions f
   set currency = a.currency
  from agreed a
 where a.org_id = f.org_id
   and a.transaction_id = f.transaction_id
   and f.currency is distinct from a.currency;

alter table fuel_transactions enable trigger trg_fuel_txn_satellites;
alter table fuel_transactions enable trigger trg_ftxn_updated;
