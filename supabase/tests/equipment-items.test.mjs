// Silvicom 360 — equipment items (migration 0688; EQUIPMENT-ITEMS-PLAN.md step EI1).
//
// 1. The backfill, on production's own shape (2026-12-01): one tablet spelled "TCL8189R" and
//    "8189R", warranties typed as 365/396/0/−7 days → ONE item "TCL 8189R Tablet" with the common
//    spelling, cost and 12 months; every piece linked, its spelling made the item's, its warranty
//    re-derived. A piece with no model stays unlinked; another org's pieces make their own item.
// 2. A piece's type is its item's type, by key: an item of another type, or another org's item, is
//    refused (23503); so is changing an item's type while pieces point at it.
// 3. One name per org (trimmed, case-blind; the refusal names `idx_equipment_items_name`), one TAC
//    per org (`idx_equipment_items_tac`), shapes checked.
// 4. Service role only: RLS on, no client policy.
//
// The matrix applies every migration BEFORE 0688, seeds the pieces, then applies 0688 and the rest —
// the only way to see a backfill run against rows.

import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const SUPA = join(HERE, "..");
const read = (rel) => readFileSync(join(SUPA, rel), "utf8");
const MIGRATIONS = readdirSync(join(SUPA, "migrations"))
  .filter((f) => f.endsWith(".sql"))
  .sort();
const SPLIT = MIGRATIONS.findIndex((f) => f.startsWith("0688_"));
if (SPLIT < 0) throw new Error("0688 not found");

const db = new PGlite({ extensions: { pg_trgm } });
let pass = 0,
  fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) {
    pass++;
    console.log(`  PASS  ${name}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name} ${extra}`);
  }
};
const one = async (q, p = []) => (await db.query(q, p)).rows[0];
const all = async (q, p = []) => (await db.query(q, p)).rows;
/** Run a statement and report the SQLSTATE and message it raised, or null when it succeeded. */
const attempt = async (q, p = []) => {
  try {
    await db.query(q, p);
    return null;
  } catch (e) {
    return { code: e.code ?? "unknown", message: e.message ?? "" };
  }
};

// Supabase-managed schemas, shimmed identically to inventory-imei.test.mjs.
await db.exec(`
  create schema if not exists auth;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text);
  create schema if not exists storage;
  create table storage.buckets (
    id text primary key, name text, public boolean default false, file_size_limit bigint,
    allowed_mime_types text[], owner uuid,
    created_at timestamptz default now(), updated_at timestamptz default now()
  );
  create table storage.objects (
    id uuid primary key default gen_random_uuid(),
    bucket_id text, name text, owner uuid, owner_id text, created_at timestamptz default now()
  );
  alter table storage.objects enable row level security;
  create or replace function storage.foldername(name text)
  returns text[] language sql immutable as $fn$
    select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1];
  $fn$;
  create schema supabase_migrations;
  create table supabase_migrations.schema_migrations (version text primary key, name text, statements text[]);
  create role supabase_auth_admin nologin;
  create role authenticated nologin;
  create role anon nologin;
  create role service_role nologin bypassrls;
`);
await db.exec(
  "grant usage on schema public, storage to anon, authenticated, service_role;" +
    "alter default privileges in schema public grant all on tables to anon, authenticated, service_role;" +
    "alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;" +
    "alter default privileges in schema storage grant all on tables to anon, authenticated, service_role;",
);
const apply = async (files) => {
  for (const f of files) await db.exec(read(join("migrations", f)).replace(/create extension if not exists pgcrypto;?/gi, ""));
};
await apply(MIGRATIONS.slice(0, SPLIT));

// ── seed production's shape, before 0688 ────────────────────────────────────────────────────────
const ORG = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'Shop') returning id`)).id;
const OTHER = (await one(`insert into organizations (id,name) values (gen_random_uuid(),'Rival') returning id`)).id;
const TABLET = (await one(`insert into asset_types (org_id, name, serialized, held_by) values ($1,'Tablet',true,'driver') returning id`, [ORG])).id;
const STRAP = (await one(`insert into asset_types (org_id, name, serialized) values ($1,'Ratchet strap',false) returning id`, [ORG])).id;
const RTABLET = (await one(`insert into asset_types (org_id, name, serialized, held_by) values ($1,'Tablet',true,'driver') returning id`, [OTHER])).id;

let imeiSeq = 0;
const imei = () => `01679000${String(++imeiSeq).padStart(7, "0")}`;
const piece = (org, type, model, days, im = imei()) =>
  db.query(
    `insert into inventory_assets (org_id, asset_type_id, name, manufacturer, model, purchase_cost, purchased_at, warranty_expires_at, imei)
     values ($1,$2,'Cab tablet','TCL',$3,1.00,'2026-10-27',('2026-10-27'::date + $4::int),$5)`,
    [org, type, model, days, im],
  );
// 37 × "TCL8189R" (32 at 365 days, 4 at 396, 1 at 0) and 7 × "8189R" (6 at 365, 1 at −7).
for (let i = 0; i < 32; i++) await piece(ORG, TABLET, "TCL8189R", 365);
for (let i = 0; i < 4; i++) await piece(ORG, TABLET, "TCL8189R", 396);
await piece(ORG, TABLET, "TCL8189R", 0);
for (let i = 0; i < 6; i++) await piece(ORG, TABLET, " 8189R ", 365);
await piece(ORG, TABLET, "8189R", -7);
// A strap with no model: nothing to group it by.
await db.query(`insert into inventory_assets (org_id, asset_type_id, name) values ($1,$2,'Strap')`, [ORG, STRAP]);
// Another org's tablet of the same model: its own item, and the same TAC is fine there.
await piece(OTHER, RTABLET, "TCL 8189R", 365);

await apply(MIGRATIONS.slice(SPLIT));

// ── 1: the backfill ─────────────────────────────────────────────────────────────────────────────
const items = await all(`select * from equipment_items where org_id = $1`, [ORG]);
ok("one item for the 44 tablets", items.length === 1, JSON.stringify(items.map((i) => i.name)));
const item = items[0] ?? {};
ok("named <maker> <model without prefix> <type>", item.name === "TCL 8189R Tablet", item.name);
ok("the most common spelling wins", item.model === "TCL8189R", item.model);
ok("maker carried", item.manufacturer === "TCL");
ok("cost carried ($1.00 — the device with the AT&T plan)", Number(item.default_cost) === 1, item.default_cost);
ok("warranty months = the common length (12), not 13 or 0", item.warranty_months === 12, item.warranty_months);
ok("TAC carried when every IMEI shares one", item.tac === "01679000", item.tac);
ok("the item's type is the pieces' type", item.asset_type_id === TABLET);

const linked = await one(
  `select count(*)::int n, count(*) filter (where model = 'TCL8189R')::int spelled,
          count(*) filter (where warranty_expires_at = '2027-10-27')::int warranty
     from inventory_assets where org_id = $1 and item_id = $2`,
  [ORG, item.id],
);
ok("every tablet linked", linked.n === 44, String(linked.n));
ok("every tablet's model spelled as the item's", linked.spelled === 44, String(linked.spelled));
ok("every warranty re-derived as bought + 12 months (the 0, −7 and 396-day rows included)", linked.warranty === 44, String(linked.warranty));
ok(
  "the modelless strap stays unlinked",
  (await one(`select item_id from inventory_assets where org_id = $1 and asset_type_id = $2`, [ORG, STRAP])).item_id === null,
);
const rival = await all(`select name, tac from equipment_items where org_id = $1`, [OTHER]);
ok("another org's pieces make their own item, with the same TAC", rival.length === 1 && rival[0].tac === "01679000", JSON.stringify(rival));

// ── 2: type and org by key ──────────────────────────────────────────────────────────────────────
const STRAP_ITEM = (await one(`insert into equipment_items (org_id, asset_type_id, name) values ($1,$2,'Ratchet strap 2in x 27ft') returning id`, [ORG, STRAP])).id;
const RITEM = rival.length ? (await one(`select id from equipment_items where org_id = $1`, [OTHER])).id : null;
ok(
  "a piece of one type cannot name an item of another",
  (await attempt(`insert into inventory_assets (org_id, asset_type_id, name, item_id) values ($1,$2,'x',$3)`, [ORG, TABLET, STRAP_ITEM]))?.code === "23503",
);
ok(
  "a piece cannot name another org's item",
  (await attempt(`insert into inventory_assets (org_id, asset_type_id, name, item_id) values ($1,$2,'x',$3)`, [ORG, TABLET, RITEM]))?.code === "23503",
);
ok(
  "a piece of the item's type is accepted",
  (await attempt(`insert into inventory_assets (org_id, asset_type_id, name, item_id) values ($1,$2,'Strap',$3)`, [ORG, STRAP, STRAP_ITEM])) === null,
);
ok(
  "an item's type cannot change while pieces point at it",
  (await attempt(`update equipment_items set asset_type_id = $1 where id = $2`, [STRAP, item.id]))?.code === "23503",
);
ok(
  "an item cannot name another org's type",
  (await attempt(`insert into equipment_items (org_id, asset_type_id, name) values ($1,$2,'Cross')`, [ORG, RTABLET]))?.code === "23503",
);
// `on delete restrict` raises 23001 (restrict_violation), not 23503 — measured on 0531.
ok(
  "an item in use cannot be deleted",
  (await attempt(`delete from equipment_items where id = $1`, [item.id]))?.code === "23001",
);

// ── 3: names, TAC, shapes ───────────────────────────────────────────────────────────────────────
const dupe = await attempt(`insert into equipment_items (org_id, asset_type_id, name) values ($1,$2,'  tcl 8189r TABLET ')`, [ORG, TABLET]);
ok("one name per org, trimmed and case-blind", dupe?.code === "23505");
ok("the refusal names the index the API reads it by", /idx_equipment_items_name/.test(dupe?.message ?? ""), dupe?.message);
const tacDupe = await attempt(`insert into equipment_items (org_id, asset_type_id, name, tac) values ($1,$2,'Other tablet','01679000')`, [ORG, TABLET]);
ok("one item per TAC per org", tacDupe?.code === "23505" && /idx_equipment_items_tac/.test(tacDupe.message), tacDupe?.message);
ok("a TAC is 8 digits", (await attempt(`insert into equipment_items (org_id, asset_type_id, name, tac) values ($1,$2,'T7','0167900')`, [ORG, TABLET]))?.code === "23514");
ok("a blank name is refused", (await attempt(`insert into equipment_items (org_id, asset_type_id, name) values ($1,$2,'   ')`, [ORG, TABLET]))?.code === "23514");
ok("a negative cost is refused", (await attempt(`insert into equipment_items (org_id, asset_type_id, name, default_cost) values ($1,$2,'Neg',-1)`, [ORG, TABLET]))?.code === "23514");
ok("warranty over 120 months is refused", (await attempt(`insert into equipment_items (org_id, asset_type_id, name, warranty_months) values ($1,$2,'Long',121)`, [ORG, TABLET]))?.code === "23514");

// ── 4: service role only ────────────────────────────────────────────────────────────────────────
const rls = await one(
  `select c.relrowsecurity on_, (select count(*)::int from pg_policies p where p.tablename = 'equipment_items') policies
     from pg_class c where c.relname = 'equipment_items'`,
);
ok("RLS on, no client policy (API only)", rls.on_ === true && rls.policies === 0, JSON.stringify(rls));

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
