-- 0688 — equipment ITEMS: the saved "what we buy" between a type and a piece (EQUIPMENT-ITEMS-PLAN.md
-- step EI1; D-EI1–D-EI6; owner 2026-12-01: "when we click Add equipment we have the option to create a
-- new item — even for tablets, the same model should be in a list we can select. Now we have to create
-- this every time. Same for the other inventory items."). Truck inventory only
-- (DRIVER-EQUIPMENT-AND-UNIT-TAGS-PLAN.md §0): nothing here touches a shop part, which is FleetPal's.
--
-- ── THE GAP ─────────────────────────────────────────────────────────────────────────────────────
-- Equipment had two levels: a TYPE (`asset_types`, "Tablet" — which decides how a thing is tracked and
-- who may hold it) and a PIECE (`inventory_assets`, A-0412). Nothing named the product a shop buys over
-- and over, so every Add equipment form asked again for maker, model, cost and warranty, and the answers
-- drifted. Measured on production 2026-12-01, 44 assets, one physical product (one IMEI model code,
-- TAC 01679000): the model is spelled "TCL8189R" on 37 and "8189R" on 7, and the warranty was typed as
-- 365 days on 39, 396 on 4, 0 on one and −7 on one. A report by model, warranty or cost was already
-- wrong after 44 rows.
--
-- ── THE SHAPE, AND WHERE IT CAME FROM (EQUIPMENT-ITEMS-PLAN.md §1) ──────────────────────────────
-- Every asset system surveyed keeps this third level: Snipe-IT's Asset Model ("a template, not something
-- you check out"), ServiceNow's Hardware Model ("information common across all the assets for that
-- model"), Odoo's Product Template. So: Type → ITEM → piece. An item carries the facts every piece of it
-- shares — maker, model, default cost, warranty length, vendor, the IMEI model code — once.
--
-- What the item does NOT carry is how it is tracked or who holds it. Those are the TYPE's (`serialized`,
-- `held_by`), and an item names its type, so they are read through it (D-EI2). A second copy on the item
-- would be the restated fact this repo's rules forbid, and the two would disagree the first time a type
-- was edited.
--
-- ── A PIECE'S TYPE IS ITS ITEM'S TYPE, BY KEY (D-EI3) ───────────────────────────────────────────
-- `inventory_assets.item_id` references `(id, asset_type_id, org_id)`, not `id` alone. So a piece can
-- never be filed as an item of one type while being a piece of another, and never point at another org's
-- item — whatever writes it, the client policy on `inventory_assets` included. Changing an item's type
-- while pieces point at it is refused (23503) instead of leaving pieces whose type and item disagree;
-- the API words that refusal. `asset_types` gains the `(id, org_id)` key the item's own same-org
-- reference needs (0530 did the same for `fleetpal_purchase_orders`).
--
-- ── THE PIECE STILL CARRIES ITS OWN MAKER, MODEL, COST AND WARRANTY ─────────────────────────────
-- Copied from the item when the piece is added, and editable on the piece, deliberately: a piece is
-- evidence of what THIS one was (a tablet bought in a promo at a different price, one with an extended
-- warranty), and an item edited next year must not rewrite what last year's pieces cost. The item is the
-- default; the piece is the record. Snipe-IT and ServiceNow draw the same line (purchase cost and
-- warranty live on the asset there too).
--
-- ── NAMES ───────────────────────────────────────────────────────────────────────────────────────
-- One name per org, compared trimmed and case-blind (`idx_equipment_items_name`, mapped by NAME in the
-- API as 0527's index is). An archived item keeps its name: archiving hides it from the picker, it does
-- not free the name for a second item that the old pieces would then appear to belong to.
--
-- ── THE IMEI MODEL CODE (TAC) ───────────────────────────────────────────────────────────────────
-- An IMEI's first eight digits are the Type Allocation Code — the device model (3GPP TS 23.003). M9b
-- already used it to copy maker and model from a sibling tablet (`tacMatch.ts`); stored on the item, a
-- scanned IMEI picks the item outright. One item per TAC per org, so the pick is never a guess.
--
-- ── THE BACKFILL (owner 2026-12-01: "proceed as proposed", EQUIPMENT-ITEMS-PLAN.md Q-EI1) ─────────
-- Existing pieces that name a model are grouped by (org, type, maker, model) — the model compared with
-- the maker's prefix and every non-alphanumeric stripped, which is what makes "TCL8189R" and "8189R" one
-- product — and each group becomes one item:
--   · maker, model spelling, cost: the group's most common value;
--   · warranty months: the most common positive (warranty − bought) rounded to months;
--   · TAC: only when every IMEI in the group shares one (and no earlier group took it);
--   · name: "<maker> <model without the maker's prefix> <type>", e.g. "TCL 8189R Tablet" — the office
--     renames it ("… (AT&T)") on the Items list.
-- Each piece of the group is linked and its model spelling made the item's; and, as ruled, its warranty
-- becomes bought + the item's months — the −7 and 0-day rows were typing slips, the 396-day ones too.
-- Production 2026-12-01: one org, one group, 44 pieces → one item. Pieces with no model (none yet) stay
-- unlinked; the item is optional by design for them.
--
-- ── DEPLOY ORDER (lint:migration-ordering) ──────────────────────────────────────────────────────
-- The table is new (exempt). `inventory_assets.item_id` is a new nullable column with NO reader in this
-- merge: the API, the picker and the Items list are EI2, a later merge. Old code serving the new schema
-- never selects the column and inserts pieces without it, which is allowed. The backfill's rewritten
-- model spelling and warranty are values old code already reads, and reads correctly.
--
-- RLS on, no client policy: the API is the only reader and writer (deny-all on purpose), as for
-- `equipment_purchases`. Matrix: supabase/tests/equipment-items.test.mjs.

-- ── the key a same-org reference to a type needs ────────────────────────────────────────────────
alter table public.asset_types drop constraint if exists asset_types_id_org_key;
alter table public.asset_types add constraint asset_types_id_org_key unique (id, org_id);

-- ── the item ────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.equipment_items (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  asset_type_id uuid not null,
  -- What the office calls it in the picker: "TCL 8189R Tablet (AT&T)", "Ratchet strap 2in x 27ft".
  name text not null check (length(btrim(name)) between 1 and 120),
  -- Same widths as the piece's own columns (0333), so a copy always fits.
  manufacturer text check (manufacturer is null or length(btrim(manufacturer)) between 1 and 120),
  model text check (model is null or length(btrim(model)) between 1 and 64),
  default_cost numeric(12,2) check (default_cost >= 0),
  -- Months, not a date: a piece's warranty runs from the day IT was bought (D-EI4). Ten years is
  -- more than any fleet accessory carries; a bigger number is a typing slip.
  warranty_months integer check (warranty_months between 0 and 120),
  -- As the bill prints it; no vendor table, on 0530's reasoning.
  vendor text check (vendor is null or length(btrim(vendor)) between 1 and 120),
  tac text check (tac ~ '^[0-9]{8}$'),
  notes text check (notes is null or length(notes) <= 2000),
  archived_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint equipment_items_id_org_key unique (id, org_id),
  -- The key a piece's (item, type, org) reference meets — see the header.
  constraint equipment_items_id_type_org_key unique (id, asset_type_id, org_id),
  constraint equipment_items_type_fk foreign key (asset_type_id, org_id)
    references public.asset_types (id, org_id) on delete restrict
);

create unique index if not exists idx_equipment_items_name
  on public.equipment_items (org_id, lower(btrim(name)));
create unique index if not exists idx_equipment_items_tac
  on public.equipment_items (org_id, tac)
  where tac is not null;
create index if not exists idx_equipment_items_type
  on public.equipment_items (org_id, asset_type_id);

alter table public.equipment_items enable row level security;

comment on table public.equipment_items is
  'EI1 (0688): a saved item — the product the shop buys again and again (maker, model, default cost, warranty months, vendor, IMEI model code). A piece (inventory_assets) names one; how it is tracked and who holds it are its TYPE''s. Service role only.';
comment on column public.equipment_items.tac is
  'The IMEI''s first 8 digits (Type Allocation Code): a scanned IMEI with this prefix picks this item. One item per TAC per org.';
comment on column public.equipment_items.warranty_months is
  'Warranty length; a new piece''s warranty date is its purchase date plus this (D-EI4).';

-- ── the piece names its item ────────────────────────────────────────────────────────────────────
alter table public.inventory_assets add column if not exists item_id uuid;
alter table public.inventory_assets drop constraint if exists inventory_assets_item_fk;
alter table public.inventory_assets
  add constraint inventory_assets_item_fk foreign key (item_id, asset_type_id, org_id)
    references public.equipment_items (id, asset_type_id, org_id) on delete restrict;
create index if not exists idx_inventory_assets_item
  on public.inventory_assets (org_id, item_id)
  where item_id is not null;
comment on column public.inventory_assets.item_id is
  'EI1 (0688): the saved item this piece is one of. Optional. Its type must be the piece''s type (composite FK).';

-- ── the backfill (see the header) ───────────────────────────────────────────────────────────────
do $$
declare
  g record;
  v_base text;
  v_name text;
  v_n integer;
  v_id uuid;
  v_tac text;
begin
  for g in
    with src as (
      select a.id, a.org_id, a.asset_type_id, t.name as type_name,
             nullif(btrim(a.manufacturer), '') as maker,
             btrim(a.model) as model,
             a.purchase_cost, a.purchased_at, a.warranty_expires_at, a.imei
        from public.inventory_assets a
        join public.asset_types t on t.id = a.asset_type_id
       where a.item_id is null and nullif(btrim(a.model), '') is not null
    ),
    stripped as (
      -- The model without its maker's prefix: "TCL8189R" → "8189R", "TCL 8189R" → "8189R".
      select s.*,
             btrim(case
               when s.maker is not null and upper(s.model) like upper(s.maker) || '%'
                    and length(s.model) > length(s.maker)
                 then substr(s.model, length(s.maker) + 1)
               else s.model
             end) as model_shown
        from src s
    ),
    keyed as (
      select st.*,
             upper(coalesce(regexp_replace(st.maker, '[^A-Za-z0-9]', '', 'g'), '')) as maker_key,
             upper(regexp_replace(st.model_shown, '[^A-Za-z0-9]', '', 'g')) as model_key,
             case when st.purchased_at is not null and st.warranty_expires_at > st.purchased_at
                  then round((st.warranty_expires_at - st.purchased_at)::numeric / 30.4375)::integer end as months
        from stripped st
    )
    select k.org_id, k.asset_type_id,
           min(k.type_name) as type_name,
           mode() within group (order by k.maker) as maker,
           mode() within group (order by k.model) as model,
           mode() within group (order by k.model_shown) as model_shown,
           mode() within group (order by k.purchase_cost) as cost,
           mode() within group (order by k.months) as months,
           case when count(k.imei) > 0 and count(distinct substr(k.imei, 1, 8)) = 1
                then min(substr(k.imei, 1, 8)) end as tac,
           array_agg(k.id) as ids
      from keyed k
     where k.model_key <> ''
     group by k.org_id, k.asset_type_id, k.maker_key, k.model_key
  loop
    v_base := left(btrim(coalesce(g.maker || ' ', '') || g.model_shown || ' ' || g.type_name), 120);
    v_name := v_base;
    v_n := 1;
    while exists (select 1 from public.equipment_items i
                   where i.org_id = g.org_id and lower(btrim(i.name)) = lower(btrim(v_name))) loop
      v_n := v_n + 1;
      v_name := left(v_base, 112) || ' (' || v_n || ')';
    end loop;

    v_tac := g.tac;
    if v_tac is not null and exists (select 1 from public.equipment_items i
                                      where i.org_id = g.org_id and i.tac = v_tac) then
      v_tac := null;
    end if;

    insert into public.equipment_items
      (org_id, asset_type_id, name, manufacturer, model, default_cost, warranty_months, tac, notes)
    values
      (g.org_id, g.asset_type_id, v_name, g.maker, left(g.model, 64), g.cost, g.months, v_tac,
       'Created by migration 0688 from the pieces already on file.')
    returning id into v_id;

    update public.inventory_assets a
       set item_id = v_id,
           manufacturer = coalesce(g.maker, a.manufacturer),
           model = left(g.model, 64),
           warranty_expires_at = case
             when g.months is not null and a.purchased_at is not null
               then (a.purchased_at + make_interval(months => g.months))::date
             else a.warranty_expires_at
           end,
           updated_at = now()
     where a.id = any (g.ids);
  end loop;
end
$$;
