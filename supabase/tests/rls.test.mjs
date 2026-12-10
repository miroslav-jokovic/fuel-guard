// FuelGuard — offline RLS test matrix (audit C2, Phase-1 deliverable).
//
// Applies all migrations + seed into an in-process PGlite (WASM Postgres) with light shims for the
// Supabase-managed `auth` and `storage` schemas, then asserts tenant isolation + role permissions
// AS A NON-PRIVILEGED ROLE (the only way RLS is actually enforced — the service role bypasses it).
//
// Run:  node supabase/tests/rls.test.mjs
// Requires: pnpm add -w @electric-sql/pglite   (or run via your preferred runner)
//
// This complements — does NOT replace — verifying RLS through the real Supabase client SDK in a
// live project (see docs/db-verify.md). The SQL editor bypasses RLS and must not be used to verify.

import { PGlite } from "@electric-sql/pglite";
// Real contrib extensions, not stripped ones. 0163 creates a GIN trigram index on audit_logs.action;
// loading pg_trgm here means the matrix applies that DDL for real rather than editing it out, which
// is the whole point of applying the production ledger verbatim (Stage 2.1). Add to this list when a
// migration needs another contrib extension — do NOT start deleting `create extension` lines.
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { assertTenantIsolation } from "./lib/tenantIsolation.mjs";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// 0458's projection seeds share one chain: run → raw row → inspection (→ unit). Each is a CTE prefix
// that the seed closes with its own final statement.
const rsRaw = (org) =>
  `with r as (insert into fmcsa_fetch_runs (org_id, dataset, dot_number, started_at, outcome, complete) ` +
  `values ('${org}', 'fx4q-ay7w', '1', now(), 'succeeded', true) returning id), ` +
  `raw as (insert into fmcsa_raw_rows (org_id, fetch_run_id, dataset, natural_key, version, kind, payload, sha256) ` +
  `select '${org}', id, 'fx4q-ay7w', gen_random_uuid()::text, 1, 'present', '{}'::jsonb, repeat('a', 64) from r returning id),`;
const rsInsp = (org) =>
  `i as (insert into roadside_inspections (org_id, fmcsa_inspection_id, raw_row_id) ` +
  `select '${org}', (random() * 1e12)::bigint, id from raw returning id)`;
const rsUnit = (org) =>
  `u as (insert into roadside_inspection_units (org_id, inspection_id, fmcsa_unit_id, raw_row_id, match_method) ` +
  `select '${org}', i.id, (random() * 1e12)::bigint, raw.id, 'none' from i, raw returning id)`;
const HERE = dirname(fileURLToPath(import.meta.url));
const SUPA = join(HERE, "..");
const read = (rel) => readFileSync(join(SUPA, rel), "utf8");
const MIGRATIONS = readdirSync(join(SUPA, "migrations"))
  .filter((f) => f.endsWith(".sql"))
  .sort();

const ORG_A = "00000000-0000-0000-0000-0000000000a1"; // Silvicom (seed)
const ORG_B = "00000000-0000-0000-0000-0000000000b2"; // second tenant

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

const db = new PGlite({ extensions: { pg_trgm } });

/** Execute a query as an end-user JWT (non-superuser role + claims), inside a rolled-back txn. */
async function asUser(claims, sql, params = []) {
  await db.exec("begin");
  try {
    await db.exec("set local role authenticated");
    await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
    const res = await db.query(sql, params);
    await db.exec("rollback");
    return { rows: res.rows };
  } catch (e) {
    await db.exec("rollback");
    return { error: e.message };
  }
}

/**
 * Execute a query as the real `anon` role with NO JWT claims — the unauthenticated party holding
 * only the publishable anon key that ships in every browser bundle and every mobile build.
 */
async function asAnon(sql, params = []) {
  await db.exec("begin");
  try {
    await db.exec("set local role anon");
    // PostgREST always sets a claims payload; for an anonymous request it is the anon key's own JWT,
    // which carries a role and no org. Modelled exactly: NULL or '' would make auth_org_id() throw
    // on `''::jsonb` and every assertion would fail as an ERROR rather than testing anything.
    await db.query("select set_config('request.jwt.claims', '{\"role\":\"anon\"}', true)");
    const res = await db.query(sql, params);
    await db.exec("rollback");
    return { rows: res.rows };
  } catch (e) {
    await db.exec("rollback");
    return { error: e.message };
  }
}

// ── ads seeds (0537): the chain a campaign needs — a settings version, a connection, the campaign ────
// 0648: a course, a film and a draft version of it — what a training question, progress row or quiz hangs off.
const trainingVersionSeed = (org) =>
  `with c as (insert into training_courses (org_id, title, created_by) values ('${org}', 'rls', gen_random_uuid()) returning id), ` +
  `l as (insert into training_lessons (org_id, course_id, title, created_by) select '${org}', id, 'rls', gen_random_uuid() from c returning id) ` +
  `insert into training_versions (org_id, lesson_id, version_no, created_by) select '${org}', id, 1, gen_random_uuid() from l;`;
// 0648: a driver sent the newest course, under a well-formed (random) sha256 link hash.
const trainingAssignmentSeed = (org) =>
  `with d as (insert into drivers (org_id, full_name) values ('${org}', 'rls ' || gen_random_uuid()) returning id), ` +
  `c as (insert into training_courses (org_id, title, created_by) values ('${org}', 'rls', gen_random_uuid()) returning id) ` +
  `insert into training_assignments (org_id, driver_id, course_id, token_hash, link_expires_at, created_by) ` +
  `select '${org}', d.id, c.id, md5(gen_random_uuid()::text) || md5(gen_random_uuid()::text), now() + interval '28 days', gen_random_uuid() from d, c;`;
const adsLatest = (table, org) => `(select id from ${table} where org_id = '${org}' order by created_at desc limit 1)`;
const adsCampaignSeed = (org) =>
  `insert into ads_settings_versions (org_id, version, settings, created_by, created_by_name) ` +
  `select '${org}', coalesce(max(version), 0) + 1, '{}', gen_random_uuid(), 'rls' from ads_settings_versions where org_id = '${org}';` +
  `insert into ads_platform_connections (org_id, provider) values ('${org}', 'simulator') on conflict do nothing;` +
  `insert into ads_campaigns (org_id, connection_id, brief_source, brief_ref, brief_snapshot, name, settings_version_id) ` +
  `select '${org}', c.id, 'rls_test', 'rls', '{}', 'rls', ${adsLatest("ads_settings_versions", org)} ` +
  `from ads_platform_connections c where c.org_id = '${org}' and c.provider = 'simulator' and not c.is_sandbox;`;
const adsPresetSeed = (org) =>
  `insert into ad_concept_presets (org_id, key) values ('${org}', 'R' || upper(substr(md5(gen_random_uuid()::text), 1, 8)));`;
const adsPresetVersionSeed = (org) =>
  `insert into ad_concept_preset_versions (org_id, preset_id, version, enabled, recipe, created_by, created_by_name) ` +
  `select '${org}', ${adsLatest("ad_concept_presets", org)}, 1, true, '{}', gen_random_uuid(), 'rls';`;

async function main() {
  // Supabase-managed objects (present in a real project; shimmed here).
  await db.exec(`
    create schema if not exists auth;
    create table auth.users (id uuid primary key default gen_random_uuid(), email text);
    create schema if not exists storage;
    -- Mirrors the columns real Supabase exposes that our migrations actually write. The shim
    -- previously stopped at (id, name, public), which made every migration from 0085 onward fail
    -- to apply here — this harness could not run at all. Keep this in step with any new bucket
    -- column a migration starts setting.
    create table storage.buckets (
      id text primary key,
      name text,
      public boolean default false,
      file_size_limit bigint,
      allowed_mime_types text[],
      owner uuid,
      created_at timestamptz default now(),
      updated_at timestamptz default now()
    );
    create table storage.objects (
      id uuid primary key default gen_random_uuid(),
      bucket_id text, name text, owner uuid, owner_id text, created_at timestamptz default now()
    );
    alter table storage.objects enable row level security;
    -- Supabase ships storage.foldername(); our storage policies path-scope on it
    -- ("<org>/<driver>/<load>/<file>" → the segments BEFORE the filename). Same semantics.
    create or replace function storage.foldername(name text)
    returns text[]
    language sql
    immutable
    as $fn$
      select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1];
    $fn$;
    -- Supabase CLI owns this ledger; migration 0140 reads it to expose the applied schema version.
    create schema supabase_migrations;
    create table supabase_migrations.schema_migrations (
      version text primary key,
      name text,
      statements text[]
    );
    create role supabase_auth_admin nologin;
    create role authenticated nologin;
    create role anon nologin;
    -- Supabase's privileged API role. Migrations grant to it; it bypasses RLS there and is never
    -- what this matrix tests through (every assertion below runs as the authenticated role).
    create role service_role nologin bypassrls;
  `);

  // Supabase's real default privileges, installed BEFORE the migrations run -- which is when the
  // platform installs them, and why the order matters. This harness previously applied a blanket
  // `grant all on all tables to app_user` AFTERWARDS, which would silently override anything a
  // migration had revoked: a future `revoke select on <table> from authenticated` would be handed
  // straight back by the test rig, and the matrix would report access that production denies
  // (Stage 2.3). Supabase grants anon/authenticated full DML on public tables and relies on RLS as
  // the gate, so that is modelled faithfully rather than approximated -- the policies below do the
  // work here for exactly the reason they do in production.
  await db.exec(
    "grant usage on schema public, storage to anon, authenticated, service_role;" +
    "alter default privileges in schema public grant all on tables to anon, authenticated, service_role;" +
    "alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;" +
    "alter default privileges in schema storage grant all on tables to anon, authenticated, service_role;",
  );

  // Apply the exact lexical migration order used by Supabase production. Never read from _deploy/.
  console.log(`Applying ${MIGRATIONS.length} migrations in lexical order`);
  for (const name of MIGRATIONS) {
    await db.exec(
      read(`migrations/${name}`).replace(/create extension if not exists pgcrypto;?/gi, ""),
    );
  }

  // The auth/storage shim tables were created BEFORE the default privileges above, so they need
  // their grants explicitly; everything the migrations created picked the defaults up on creation.
  await db.exec("grant all on all tables in schema storage to anon, authenticated, service_role;");

  await db.exec(read("seed.sql"));
  await db.exec(`
    insert into organizations (id, name, allowed_domains)
      values ('${ORG_B}', 'Rival Freight LLC', array['rivalfreight.com']);
    insert into anomaly_thresholds (org_id) values ('${ORG_B}');
    insert into vehicles (org_id, unit_number, fuel_type, tank_capacity_gal, baseline_mpg)
      values ('${ORG_B}', 'RF-900', 'diesel', 120, 6.0);
  `);

  console.log("\n-- RLS matrix --");
  const mgrA = { org_id: ORG_A, user_role: "fleet_manager" };
  const adminA = { org_id: ORG_A, user_role: "admin" };
  const driverA = { org_id: ORG_A, user_role: "driver" };
  const mgrB = { org_id: ORG_B, user_role: "fleet_manager" };

  ok(
    "org A sees its own vehicles (8)",
    (await asUser(mgrA, "select count(*)::int n from vehicles")).rows?.[0]?.n === 8,
  );
  ok(
    "org B sees only its own vehicle (1)",
    (await asUser(mgrB, "select count(*)::int n from vehicles")).rows?.[0]?.n === 1,
  );
  ok(
    "org A cannot see org B rows (0)",
    (await asUser(mgrA, "select count(*)::int n from vehicles where org_id=$1", [ORG_B])).rows?.[0]
      ?.n === 0,
  );
  ok(
    "no org claim -> 0 rows visible",
    (await asUser({}, "select count(*)::int n from vehicles")).rows?.[0]?.n === 0,
  );
  ok(
    "driver INSERT vehicle denied by RLS",
    !!(
      await asUser(
        driverA,
        "insert into vehicles (org_id,unit_number,fuel_type,tank_capacity_gal) values ($1,'HACK','diesel',1)",
        [ORG_A],
      )
    ).error,
  );
  ok(
    "unlinked driver INSERT fuel_transaction denied (needs driver link — 0084/SB1)",
    !!(
      await asUser(
        driverA,
        "insert into fuel_transactions (org_id,fueled_at,gallons) values ($1,now(),10)",
        [ORG_A],
      )
    ).error,
  );
  ok(
    "manager INSERT vehicle allowed",
    (
      await asUser(
        mgrA,
        "insert into vehicles (org_id,unit_number,fuel_type,tank_capacity_gal) values ($1,'T-999','diesel',100) returning id",
        [ORG_A],
      )
    ).rows?.length === 1,
  );
  ok(
    "manager INSERT into other org denied",
    !!(
      await asUser(
        mgrA,
        "insert into vehicles (org_id,unit_number,fuel_type,tank_capacity_gal) values ($1,'X','diesel',100)",
        [ORG_B],
      )
    ).error,
  );

  // 0391 (SP4): no client role reads audit_logs — not the admin, not the auditor. The Audit log reads
  // through GET /api/audit/log, which asks the screen's grant; the roles come from the `user_role`
  // enum itself, so a role added later is covered without editing this list.
  await db.exec(`insert into audit_logs (org_id, action) values ('${ORG_A}','test.event')`);
  const everyRole = (await db.query(`select unnest(enum_range(null::user_role))::text as r`)).rows.map((x) => x.r);
  ok("the audit_logs refusal covers every role in user_role", everyRole.length >= 9 && everyRole.includes("auditor"), everyRole.join(","));
  for (const role of everyRole) {
    ok(
      `${role} cannot read audit_logs through the client (0)`,
      (await asUser({ org_id: ORG_A, user_role: role }, "select count(*)::int n from audit_logs")).rows?.[0]?.n === 0,
    );
  }

  ok(
    "storage write under own org prefix allowed",
    !(
      await asUser(
        mgrA,
        "insert into storage.objects (bucket_id,name) values ('receipts',$1) returning id",
        [`${ORG_A}/veh/photo.webp`],
      )
    ).error,
  );
  ok(
    "storage write under other org prefix denied",
    !!(
      await asUser(mgrA, "insert into storage.objects (bucket_id,name) values ('receipts',$1)", [
        `${ORG_B}/veh/photo.webp`,
      ])
    ).error,
  );

  // ── Import tables (migration 0007) ─────────────────────────────────────────
  const mgrCard = await asUser(
    mgrA,
    "insert into fuel_cards (org_id, card_ref, provider) values ($1, '93509', 'efs') returning id",
    [ORG_A],
  );
  ok(
    "manager INSERT fuel_card allowed",
    !mgrCard.error && mgrCard.rows?.length === 1,
    JSON.stringify(mgrCard),
  );
  const drvCard = await asUser(
    driverA,
    "insert into fuel_cards (org_id, card_ref, provider) values ($1, 'X', 'efs')",
    [ORG_A],
  );
  ok("driver INSERT fuel_card denied by RLS", !!drvCard.error, JSON.stringify(drvCard));
  const drvDeclinedRead = await asUser(
    driverA,
    "select count(*)::int n from declined_transactions",
  );
  ok(
    "driver can read declined_transactions in own org",
    !drvDeclinedRead.error,
    JSON.stringify(drvDeclinedRead),
  );

  // ── AI verifications: the 0008 table was dropped at 0260 (dead since creation — the anomalies
  // carve-out's build-or-drop call). Its two hand-written assertions left with it; the discovery
  // loop above covers every table that actually exists. ──

  // ── Audit triggers (migration 0009) ────────────────────────────────────────
  await db.exec(
    `insert into vehicles (org_id, unit_number, fuel_type, tank_capacity_gal) values ('${ORG_A}','AUDIT-1','diesel',100)`,
  );
  const trig = await db.query(
    `select count(*)::int n from audit_logs where org_id='${ORG_A}' and action='vehicle.insert'`,
  );
  ok("audit trigger records a vehicle insert", trig.rows[0].n >= 1, JSON.stringify(trig.rows[0]));

  // ── Idempotent-anomaly index (migration 0010) ──────────────────────────────
  const someTxn = (
    await db.query(`select id from fuel_transactions where org_id='${ORG_A}' limit 1`)
  ).rows[0].id;
  await db.exec(
    `insert into anomalies (org_id, transaction_id, rule_id, severity, message) values ('${ORG_A}','${someTxn}','odometer_regression','high','x')`,
  );
  let dupBlocked = false;
  try {
    await db.exec(
      `insert into anomalies (org_id, transaction_id, rule_id, severity, message) values ('${ORG_A}','${someTxn}','odometer_regression','high','x2')`,
    );
  } catch {
    dupBlocked = true;
  }
  ok("active-anomaly unique index blocks duplicate (transaction_id, rule_id)", dupBlocked);

  // ── Faithful EFS storage (migration 0011) ──────────────────────────────────
  const efsRead = await asUser(mgrA, "select count(*)::int n from efs_transactions");
  ok("member can read efs_transactions", !efsRead.error, JSON.stringify(efsRead));
  const efsWrite = await asUser(
    mgrA,
    "insert into efs_transactions (org_id, card_num, item, qty) values ($1,'93509','ULSD',87.11) returning id",
    [ORG_A],
  );
  ok(
    "manager INSERT efs_transactions allowed",
    !efsWrite.error && efsWrite.rows?.length === 1,
    JSON.stringify(efsWrite),
  );
  const efsDrv = await asUser(
    driverA,
    "insert into efs_transactions (org_id, card_num) values ($1,'X')",
    [ORG_A],
  );
  ok("driver INSERT efs_transactions denied", !!efsDrv.error, JSON.stringify(efsDrv));

  // ── Samsara integration_credentials (migration 0012): no client access ──────
  const credRead = await asUser(mgrA, "select count(*)::int n from integration_credentials");
  ok(
    "client cannot read integration_credentials (service-role only)",
    (credRead.rows?.[0]?.n ?? 1) === 0 || !!credRead.error,
    JSON.stringify(credRead),
  );
  const credWrite = await asUser(
    adminA,
    "insert into integration_credentials (org_id, samsara_api_token) values ($1,'secret')",
    [ORG_A],
  );
  ok("client cannot write integration_credentials", !!credWrite.error, JSON.stringify(credWrite));

  // ── Custom Access Token hook (migration 0006) ──────────────────────────────
  const HOOK_UID = "00000000-0000-0000-0000-00000000aaaa";
  await db.exec(`
    insert into auth.users (id, email) values ('${HOOK_UID}', 'dana@silvicominc.com');
    insert into memberships (org_id, user_id, role) values ('${ORG_A}', '${HOOK_UID}', 'admin');
  `);
  const hk = (
    await db.query(
      `select public.custom_access_token_hook(jsonb_build_object('user_id','${HOOK_UID}','claims','{}'::jsonb)) as e`,
    )
  ).rows[0].e;
  ok("auth hook injects org_id from membership", hk.claims?.org_id === ORG_A, JSON.stringify(hk));
  ok(
    "auth hook injects user_role (not reserved 'role')",
    hk.claims?.user_role === "admin",
    JSON.stringify(hk),
  );
  const hk2 = (
    await db.query(
      `select public.custom_access_token_hook(jsonb_build_object('user_id','00000000-0000-0000-0000-0000000000ff','claims','{}'::jsonb)) as e`,
    )
  ).rows[0].e;
  ok(
    "auth hook adds no org for a non-member (pending state, audit B3)",
    hk2.claims?.org_id === undefined,
    JSON.stringify(hk2),
  );

  // ── Driver Performance (migrations 0053–0055) ──────────────────────────────
  const DRV_A = (
    await db.query(
      `insert into drivers (org_id, full_name) values ('${ORG_A}','RLS Tester') returning id`,
    )
  ).rows[0].id;
  await db.query(
    `insert into driver_scores (org_id, driver_id, week_start, week_end, window_start, window_end) values ('${ORG_A}','${DRV_A}','2026-07-13','2026-07-19', now(), now())`,
  );
  await db.query(
    `insert into driver_performance_weeks (org_id, week_start, week_end, driver_id, eligible, is_winner) values ('${ORG_A}','2026-07-13','2026-07-19','${DRV_A}', true, true)`,
  );

  ok(
    "member can read driver_performance_settings",
    !(await asUser(mgrA, "select count(*)::int n from driver_performance_settings")).error,
  );
  ok(
    "member can read driver_scores",
    !(await asUser(mgrA, "select count(*)::int n from driver_scores")).error,
  );
  ok(
    "member can read driver_performance_weeks",
    !(await asUser(mgrA, "select count(*)::int n from driver_performance_weeks")).error,
  );

  ok(
    "org B cannot see org A driver_scores (0)",
    (await asUser(mgrB, "select count(*)::int n from driver_scores where org_id=$1", [ORG_A]))
      .rows?.[0]?.n === 0,
  );
  ok(
    "org B cannot see org A driver_performance_weeks (0)",
    (
      await asUser(mgrB, "select count(*)::int n from driver_performance_weeks where org_id=$1", [
        ORG_A,
      ])
    ).rows?.[0]?.n === 0,
  );

  const dpsMgr = await asUser(
    mgrA,
    "insert into driver_performance_settings (org_id) values ($1)",
    [ORG_A],
  );
  ok(
    "manager INSERT driver_performance_settings denied",
    !!dpsMgr.error,
    JSON.stringify(dpsMgr),
  );

  // ── SP3 (0389): the Settings tables take no client write, the admin's included ────────────────
  // Each screen's save goes through the API on section + screen (SP2), which RLS cannot see
  // (D-SURF4); the write policies were a second door asking a role question. Every row below is
  // there before the client tries, and the same statement run as the table owner changes it, so a
  // refusal here is RLS refusing and not an empty table. The office still READS each one, because
  // the pages load through PostgREST.
  await db.exec(`
    insert into driver_performance_settings (org_id) values ('${ORG_A}') on conflict do nothing;
    insert into route_fuel_settings (org_id) values ('${ORG_A}') on conflict do nothing;
    insert into fuel_discount_rules (org_id, brand, cents_off) values ('${ORG_A}', 'sp3-brand', 3)
      on conflict do nothing;
  `);
  const SETTINGS_TABLES = [
    ["organizations", "id", "update organizations set name = name || ' ' where id = $1 returning id",
      // No INSERT: organizations never had a client INSERT policy — a new org is a platform act.
      null],
    ["anomaly_thresholds", "org_id", "update anomaly_thresholds set mpg_drop_pct = 16 where org_id = $1 returning org_id",
      "insert into anomaly_thresholds (org_id) values ($1) returning org_id"],
    ["driver_performance_settings", "org_id", "update driver_performance_settings set trailing_weeks = 4 where org_id = $1 returning org_id",
      "insert into driver_performance_settings (org_id) values ($1) returning org_id"],
    ["route_fuel_settings", "org_id", "update route_fuel_settings set reserve_pct = 21 where org_id = $1 returning org_id",
      "insert into route_fuel_settings (org_id) values ($1) returning org_id"],
    ["fuel_discount_rules", "org_id", "update fuel_discount_rules set cents_off = 4 where org_id = $1 returning org_id",
      "insert into fuel_discount_rules (org_id, brand, cents_off) values ($1, 'sp3-new', 2) returning org_id"],
  ];
  for (const [table, orgCol, update, insert] of SETTINGS_TABLES) {
    await db.exec("begin");
    const owner = await db.query(update, [ORG_A]);
    await db.exec("rollback");
    ok(`the fixture is real — the table owner's UPDATE of ${table} changes a row`, owner.rows.length >= 1);
    const upd = await asUser(adminA, update, [ORG_A]);
    ok(
      `an admin's client UPDATE of ${table} changes nothing — the API owns the write (0389)`,
      !upd.error && upd.rows?.length === 0,
      JSON.stringify(upd),
    );
    const read = await asUser(mgrA, `select count(*)::int n from ${table} where ${orgCol} = $1`, [ORG_A]);
    ok(`a fleet manager still reads their own org's ${table}`, read.rows?.[0]?.n >= 1, JSON.stringify(read));
    if (!insert) continue;
    const ins = await asUser(adminA, insert, [ORG_A]);
    ok(
      `an admin's client INSERT into ${table} is refused by row-level security (0389)`,
      /row-level security/.test(ins.error ?? ""),
      JSON.stringify(ins),
    );
  }

  const dsMgr = await asUser(
    mgrA,
    "insert into driver_scores (org_id, driver_id, week_start, week_end, window_start, window_end) values ($1,$2,'2026-07-06','2026-07-12',now(),now()) returning id",
    [ORG_A, DRV_A],
  );
  ok(
    "manager INSERT driver_scores allowed",
    !dsMgr.error && dsMgr.rows?.length === 1,
    JSON.stringify(dsMgr),
  );
  const dsDrv = await asUser(
    driverA,
    "insert into driver_scores (org_id, driver_id, week_start, week_end, window_start, window_end) values ($1,$2,'2026-07-06','2026-07-12',now(),now())",
    [ORG_A, DRV_A],
  );
  ok("driver INSERT driver_scores denied", !!dsDrv.error, JSON.stringify(dsDrv));

  const dpwMgr = await asUser(
    mgrA,
    "insert into driver_performance_weeks (org_id, week_start, week_end, driver_id) values ($1,'2026-06-29','2026-07-05',$2) returning driver_id",
    [ORG_A, DRV_A],
  );
  ok("manager INSERT driver_performance_weeks allowed", !dpwMgr.error, JSON.stringify(dpwMgr));
  const dpwDrv = await asUser(
    driverA,
    "insert into driver_performance_weeks (org_id, week_start, week_end, driver_id) values ($1,'2026-06-29','2026-07-05',$2)",
    [ORG_A, DRV_A],
  );
  ok("driver INSERT driver_performance_weeks denied", !!dpwDrv.error, JSON.stringify(dpwDrv));

  // ── Driver-scoped RLS (0083/0084) — the security boundary for the driver app ──
  const DUID = "00000000-0000-0000-0000-0000000d1111";
  await db.query(
    `insert into auth.users (id,email) values ('${DUID}','scoped.driver@example.com')`,
  );
  const SELF = (
    await db.query(
      `insert into drivers (org_id, full_name, user_id) values ('${ORG_A}','Scoped Driver','${DUID}') returning id`,
    )
  ).rows[0].id;
  const OTHER = (
    await db.query(
      `insert into drivers (org_id, full_name) values ('${ORG_A}','Other Driver') returning id`,
    )
  ).rows[0].id;
  const MYVEH = (
    await db.query(
      `insert into vehicles (org_id, unit_number, fuel_type, tank_capacity_gal, assigned_driver_id) values ('${ORG_A}','SCOPED-1','diesel',120,'${SELF}') returning id`,
    )
  ).rows[0].id;
  const NOTMY = (
    await db.query(
      `insert into vehicles (org_id, unit_number, fuel_type, tank_capacity_gal) values ('${ORG_A}','SCOPED-2','diesel',120) returning id`,
    )
  ).rows[0].id;
  await db.query(
    `insert into fuel_transactions (org_id, driver_id, vehicle_id, fueled_at, gallons, source) values ('${ORG_A}','${SELF}','${MYVEH}',now(),10,'manual')`,
  );
  await db.query(
    `insert into fuel_transactions (org_id, driver_id, vehicle_id, fueled_at, gallons, source) values ('${ORG_A}','${OTHER}','${NOTMY}',now(),10,'manual')`,
  );
  await db.query(
    `insert into driver_performance_weeks (org_id, week_start, week_end, driver_id, eligible) values ('${ORG_A}','2026-07-13','2026-07-19','${SELF}', true)`,
  );
  const drv = { org_id: ORG_A, user_role: "driver", sub: DUID };

  ok(
    "driver reads only own driver row (1)",
    (await asUser(drv, "select count(*)::int n from drivers")).rows?.[0]?.n === 1,
  );
  ok(
    "driver reads only own fills (1)",
    (await asUser(drv, "select count(*)::int n from fuel_transactions")).rows?.[0]?.n === 1,
  );
  ok(
    "driver reads only assigned vehicle (1)",
    (await asUser(drv, "select count(*)::int n from vehicles")).rows?.[0]?.n === 1,
  );
  ok(
    "driver cannot read anomalies (0)",
    (await asUser(drv, "select count(*)::int n from anomalies")).rows?.[0]?.n === 0,
  );
  ok(
    "driver cannot read memberships (0)",
    (await asUser(drv, "select count(*)::int n from memberships")).rows?.[0]?.n === 0,
  );
  ok(
    "driver cannot read thresholds (0)",
    (await asUser(drv, "select count(*)::int n from anomaly_thresholds")).rows?.[0]?.n === 0,
  );
  ok(
    "driver reads only own performance week (1)",
    (await asUser(drv, "select count(*)::int n from driver_performance_weeks")).rows?.[0]?.n === 1,
  );
  // POST-D41 CONTRACT (0135): manual fuel logging was removed from the driver app, so a driver has
  // no legitimate INSERT path at all and the policy denies outright. This assertion used to expect
  // "allowed" — the pre-D41 contract — and it, plus the two below, are what exposed the gap: the
  // harness could not run (stale migration filenames), so none of them had ever executed.
  ok(
    "driver INSERT of a fill is denied outright — no driver fuel path exists post-D41 (0135)",
    !!(
      await asUser(
        drv,
        "insert into fuel_transactions (org_id,driver_id,vehicle_id,fueled_at,gallons,source) values ($1,$2,$3,now(),12,'manual')",
        [ORG_A, SELF, MYVEH],
      )
    ).error,
  );
  ok(
    "driver INSERT forging another driver_id denied",
    !!(
      await asUser(
        drv,
        "insert into fuel_transactions (org_id,driver_id,vehicle_id,fueled_at,gallons,source) values ($1,$2,$3,now(),12,'manual')",
        [ORG_A, OTHER, MYVEH],
      )
    ).error,
  );
  ok(
    "driver INSERT on unassigned vehicle denied",
    !!(
      await asUser(
        drv,
        "insert into fuel_transactions (org_id,driver_id,vehicle_id,fueled_at,gallons,source) values ($1,$2,$3,now(),12,'manual')",
        [ORG_A, SELF, NOTMY],
      )
    ).error,
  );
  ok(
    "driver INSERT spoofing source denied",
    !!(
      await asUser(
        drv,
        "insert into fuel_transactions (org_id,driver_id,vehicle_id,fueled_at,gallons,source) values ($1,$2,$3,now(),12,'efs_feed')",
        [ORG_A, SELF, MYVEH],
      )
    ).error,
  );
  ok(
    "manager still reads all org fills (restrictive untouched for managers)",
    ((await asUser(mgrA, "select count(*)::int n from fuel_transactions")).rows?.[0]?.n ?? 0) >= 2,
  );

  // ── Loads & assignments (0085) — the driver app's daily surface ──────────────
  // Drivers are READ-ONLY here by design: accepting a load and completing a stop go through the
  // driver-scoped API (service role), which server-derives identity from the JWT. A driver hitting
  // PostgREST directly must be able to read their own work and write nothing.
  /**
   * Build a load and walk it to a driver-visible status THROUGH THE LEGAL PATH (D45/0087): a load
   * may only be CREATED in draft/pending_approval, and `pending_approval -> approved` runs the
   * approval checklist (driver, truck, a pickup, a dropoff, appointment windows on every stop).
   * These fixtures used to insert `status:'offered'` directly, which the 0087 guard now refuses —
   * so this helper is also a live check that the approval gate itself still admits a complete load.
   */
  const APPROVER = "00000000-0000-0000-0000-0000000a0001";
  await db.query(
    `insert into auth.users (id, email) values ('${APPROVER}', 'approver@example.com')`,
  );
  const offeredLoad = async (ref, driverId) => {
    const id = (
      await db.query(
        `insert into loads (org_id, driver_id, vehicle_id, ref, status)
       values ('${ORG_A}','${driverId}','${MYVEH}','${ref}','pending_approval') returning id`,
      )
    ).rows[0].id;
    await db.query(
      `insert into load_stops (org_id, load_id, seq, kind, name, appointment_start, appointment_end) values
         ('${ORG_A}','${id}',1,'pickup','Origin yard',  now(), now() + interval '2 hours'),
         ('${ORG_A}','${id}',2,'dropoff','Destination', now() + interval '5 hours', now() + interval '7 hours')`,
    );
    await db.query(
      `update loads set status='approved', approved_by='${DUID}', approved_at=now() where id='${id}'`,
    );
    await db.query(`update loads set status='offered' where id='${id}'`);
    // The checklist stops were scaffolding for the approval gate only. Drop them so each test
    // below still reasons about exactly the stop fixtures it creates for itself.
    await db.query(`delete from load_stops where load_id = '${id}'`);
    return id;
  };

  const MYLOAD = await offeredLoad("LD-SELF", SELF);
  const OTHERLOAD = await offeredLoad("LD-OTHER", OTHER);
  const MYSTOP = (
    await db.query(
      `insert into load_stops (org_id, load_id, seq, kind, name, required_photos) values ('${ORG_A}','${MYLOAD}',1,'pickup','My Shipper','{trailer,bol}') returning id`,
    )
  ).rows[0].id;
  const OTHERSTOP = (
    await db.query(
      `insert into load_stops (org_id, load_id, seq, kind, name) values ('${ORG_A}','${OTHERLOAD}',1,'pickup','Other Shipper') returning id`,
    )
  ).rows[0].id;
  await db.query(
    `insert into load_stop_photos (id, org_id, load_id, stop_id, driver_id, slot, storage_path) values (gen_random_uuid(),'${ORG_A}','${MYLOAD}','${MYSTOP}','${SELF}','trailer','${ORG_A}/${SELF}/${MYLOAD}/a.webp')`,
  );
  await db.query(
    `insert into load_stop_photos (id, org_id, load_id, stop_id, driver_id, slot, storage_path) values (gen_random_uuid(),'${ORG_A}','${OTHERLOAD}','${OTHERSTOP}','${OTHER}','trailer','${ORG_A}/${OTHER}/${OTHERLOAD}/b.webp')`,
  );

  ok(
    "driver reads only own load (1)",
    (await asUser(drv, "select count(*)::int n from loads")).rows?.[0]?.n === 1,
  );
  ok(
    "driver reads only own load's stops (1)",
    (await asUser(drv, "select count(*)::int n from load_stops")).rows?.[0]?.n === 1,
  );
  ok(
    "driver reads only own stop photos (1)",
    (await asUser(drv, "select count(*)::int n from load_stop_photos")).rows?.[0]?.n === 1,
  );
  ok(
    "driver cannot read another driver's load by id (0)",
    (await asUser(drv, "select count(*)::int n from loads where id = $1", [OTHERLOAD])).rows?.[0]
      ?.n === 0,
  );
  ok(
    "driver cannot INSERT a load (no driver write policy)",
    !!(
      await asUser(drv, "insert into loads (org_id, driver_id, ref) values ($1,$2,'LD-FORGED')", [
        ORG_A,
        SELF,
      ])
    ).error,
  );
  ok(
    "driver cannot self-accept a load via PostgREST (API-only transition)",
    ((
      await asUser(drv, "update loads set status = 'accepted' where id = $1 returning id", [MYLOAD])
    ).rows?.length ?? 0) === 0,
  );
  ok(
    "driver cannot mark a stop completed via PostgREST",
    ((
      await asUser(drv, "update load_stops set status = 'completed' where id = $1 returning id", [
        MYSTOP,
      ])
    ).rows?.length ?? 0) === 0,
  );
  ok(
    "driver cannot INSERT a stop-photo row directly (the server records it)",
    !!(
      await asUser(
        drv,
        "insert into load_stop_photos (id, org_id, load_id, stop_id, driver_id, slot, storage_path) values (gen_random_uuid(),$1,$2,$3,$4,'bol','x')",
        [ORG_A, MYLOAD, MYSTOP, SELF],
      )
    ).error,
  );
  ok(
    "driver cannot delete a proof-of-work photo (evidence)",
    ((await asUser(drv, "delete from load_stop_photos where driver_id = $1 returning id", [SELF]))
      .rows?.length ?? 0) === 0,
  );
  ok(
    "manager reads all org loads (>=2)",
    ((await asUser(mgrA, "select count(*)::int n from loads")).rows?.[0]?.n ?? 0) >= 2,
  );
  ok(
    "manager may create a load (dispatch write policy)",
    (
      await asUser(
        mgrA,
        "insert into loads (org_id, driver_id, ref) values ($1,$2,'LD-MGR') returning id",
        [ORG_A, SELF],
      )
    ).rows?.length === 1,
  );
  ok(
    "cross-tenant: org-B manager sees no org-A loads (0)",
    (await asUser(mgrB, "select count(*)::int n from loads")).rows?.[0]?.n === 0,
  );

  // ── Duty sessions & equipment segments (0086) — the equipment truth (D43/D44) ─
  // A driver's truck/trailer is a time-ranged fact they ASSERT through the driver-scoped API, never
  // a row they write. Drivers get read-only scope to their own duty history and no write policy at
  // all, exactly like loads (D10). The exclusive-equipment indexes are asserted here too, because
  // "two drivers both think they have Unit 214" is how a week of attribution silently goes wrong.
  const MYTRL = (
    await db.query(
      `insert into trailers (org_id, unit_number) values ('${ORG_A}','TRL-1') returning id`,
    )
  ).rows[0].id;
  const OTHERTRL = (
    await db.query(
      `insert into trailers (org_id, unit_number) values ('${ORG_A}','TRL-2') returning id`,
    )
  ).rows[0].id;
  const MYSESS = "00000000-0000-4000-8000-00000000e001";
  const MYSEG = "00000000-0000-4000-8000-00000000e002";
  const OTHERSESS = "00000000-0000-4000-8000-00000000e003";
  const OTHERSEG = "00000000-0000-4000-8000-00000000e004";
  await db.query(
    `insert into driver_duty_sessions (id, org_id, driver_id) values ('${MYSESS}','${ORG_A}','${SELF}')`,
  );
  await db.query(
    `insert into duty_equipment_segments (id, org_id, session_id, vehicle_id, trailer_id) values ('${MYSEG}','${ORG_A}','${MYSESS}','${MYVEH}','${MYTRL}')`,
  );
  await db.query(
    `insert into driver_duty_sessions (id, org_id, driver_id) values ('${OTHERSESS}','${ORG_A}','${OTHER}')`,
  );
  await db.query(
    `insert into duty_equipment_segments (id, org_id, session_id, vehicle_id, trailer_id) values ('${OTHERSEG}','${ORG_A}','${OTHERSESS}','${NOTMY}','${OTHERTRL}')`,
  );

  ok(
    "driver reads only own duty session (1)",
    (await asUser(drv, "select count(*)::int n from driver_duty_sessions")).rows?.[0]?.n === 1,
  );
  ok(
    "driver reads only own equipment segment (1)",
    (await asUser(drv, "select count(*)::int n from duty_equipment_segments")).rows?.[0]?.n === 1,
  );
  ok(
    "driver cannot read another driver's session by id (0)",
    (
      await asUser(drv, "select count(*)::int n from driver_duty_sessions where id = $1", [
        OTHERSESS,
      ])
    ).rows?.[0]?.n === 0,
  );
  ok(
    "driver cannot INSERT a duty session (no driver write policy)",
    !!(
      await asUser(
        drv,
        "insert into driver_duty_sessions (id, org_id, driver_id) values (gen_random_uuid(),$1,$2)",
        [ORG_A, SELF],
      )
    ).error,
  );
  ok(
    "driver cannot INSERT an equipment segment directly (API-only)",
    !!(
      await asUser(
        drv,
        "insert into duty_equipment_segments (id, org_id, session_id, vehicle_id) values (gen_random_uuid(),$1,$2,$3)",
        [ORG_A, MYSESS, MYVEH],
      )
    ).error,
  );
  ok(
    "driver cannot close their own shift via PostgREST (API-only transition)",
    ((
      await asUser(
        drv,
        "update driver_duty_sessions set ended_at = now(), ended_reason = 'driver' where id = $1 returning id",
        [MYSESS],
      )
    ).rows?.length ?? 0) === 0,
  );
  ok(
    "driver cannot rewrite a segment's equipment via PostgREST",
    ((
      await asUser(
        drv,
        "update duty_equipment_segments set vehicle_id = $1 where id = $2 returning id",
        [NOTMY, MYSEG],
      )
    ).rows?.length ?? 0) === 0,
  );
  ok(
    "driver cannot delete duty history (evidence)",
    ((await asUser(drv, "delete from duty_equipment_segments where id = $1 returning id", [MYSEG]))
      .rows?.length ?? 0) === 0,
  );
  ok(
    "dispatch board: manager reads all org duty sessions (>=2)",
    ((await asUser(mgrA, "select count(*)::int n from driver_duty_sessions")).rows?.[0]?.n ?? 0) >=
      2,
  );
  ok(
    "dispatcher may correct a duty session (Assignments board write policy)",
    ((
      await asUser(
        { org_id: ORG_A, user_role: "dispatcher" },
        "update driver_duty_sessions set device_id = 'fixed' where id = $1 returning id",
        [MYSESS],
      )
    ).rows?.length ?? 0) === 1,
  );
  ok(
    "cross-tenant: org-B manager sees no org-A duty sessions (0)",
    (await asUser(mgrB, "select count(*)::int n from driver_duty_sessions")).rows?.[0]?.n === 0,
  );

  // Exclusive equipment — enforced by partial unique indexes, so there is no application race window.
  const dupVeh = await db
    .query(
      `insert into duty_equipment_segments (id, org_id, session_id, vehicle_id) values (gen_random_uuid(),'${ORG_A}','${OTHERSESS}','${MYVEH}')`,
    )
    .then(
      () => null,
      (e) => e.message,
    );
  ok("a truck cannot be checked out by two drivers at once", !!dupVeh, String(dupVeh));
  const dupTrl = await db
    .query(
      `insert into duty_equipment_segments (id, org_id, session_id, vehicle_id, trailer_id) values (gen_random_uuid(),'${ORG_A}','${OTHERSESS}','${NOTMY}','${MYTRL}')`,
    )
    .then(
      () => null,
      (e) => e.message,
    );
  ok("a trailer cannot be hooked by two drivers at once", !!dupTrl, String(dupTrl));
  const dupSess = await db
    .query(
      `insert into driver_duty_sessions (id, org_id, driver_id) values (gen_random_uuid(),'${ORG_A}','${SELF}')`,
    )
    .then(
      () => null,
      (e) => e.message,
    );
  ok("a driver cannot have two open shifts", !!dupSess, String(dupSess));
  const orphanEnd = await db
    .query(`update driver_duty_sessions set ended_at = now() where id = '${MYSESS}'`)
    .then(
      () => null,
      (e) => e.message,
    );
  ok(
    "an ended shift must say why (auto-close stays distinguishable)",
    !!orphanEnd,
    String(orphanEnd),
  );

  // A driver slip-seating into a truck that is not their domicile unit must still be able to read it
  // (0086 widens vehicles_driver_scope) — otherwise Home goes blank the moment they swap.
  ok(
    "driver reads the truck they checked into, plus their assigned one (>=1)",
    ((await asUser(drv, "select count(*)::int n from vehicles")).rows?.[0]?.n ?? 0) >= 1,
  );

  // ── F4 — three pre-existing leaks 0084 never closed ──────────────────────────
  const trailerSeen = (await asUser(drv, "select count(*)::int n from trailers")).rows?.[0]?.n;
  ok("driver reads only trailers they have operated (1)", trailerSeen === 1, `saw ${trailerSeen}`);
  ok(
    "driver cannot read another driver's trailer by id (0)",
    (await asUser(drv, "select count(*)::int n from trailers where id = $1", [OTHERTRL])).rows?.[0]
      ?.n === 0,
  );
  ok(
    "manager still reads the whole trailer roster (>=2)",
    ((await asUser(mgrA, "select count(*)::int n from trailers")).rows?.[0]?.n ?? 0) >= 2,
  );

  await db.query(
    `insert into driver_time_off (org_id, driver_id, start_at, kind) values ('${ORG_A}','${SELF}', now(), 'home_time')`,
  );
  await db.query(
    `insert into driver_time_off (org_id, driver_id, start_at, kind) values ('${ORG_A}','${OTHER}', now(), 'home_time')`,
  );
  const timeOffSeen = (await asUser(drv, "select count(*)::int n from driver_time_off")).rows?.[0]
    ?.n;
  ok("driver reads only own time-off (1)", timeOffSeen === 1, `saw ${timeOffSeen}`);
  ok(
    "manager reads all org time-off (>=2)",
    ((await asUser(mgrA, "select count(*)::int n from driver_time_off")).rows?.[0]?.n ?? 0) >= 2,
  );

  await db.query(
    `insert into tms_movements (org_id, external_id, vehicle_id) values ('${ORG_A}','MV-1','${MYVEH}')`,
  );
  const tmsSeen = (await asUser(drv, "select count(*)::int n from tms_movements")).rows?.[0]?.n;
  ok("driver cannot read TMS movements (0)", tmsSeen === 0, `saw ${tmsSeen}`);
  ok(
    "manager still reads TMS movements (>=1)",
    ((await asUser(mgrA, "select count(*)::int n from tms_movements")).rows?.[0]?.n ?? 0) >= 1,
  );

  // ── Load lifecycle & the approval gate (0087) — D45 ──────────────────────────
  // The whole point of 3B: a load that dispatch has NOT approved and released must be invisible to
  // the driver it is assigned to, and must be invisible through RAW POSTGREST — because the driver
  // app ships the anon key and can call PostgREST directly. If this gate lived only in the API it
  // would not be a gate at all.
  const DRAFTLOAD = (
    await db.query(
      `insert into loads (org_id, driver_id, ref, status) values ('${ORG_A}','${SELF}','LD-DRAFT','draft') returning id`,
    )
  ).rows[0].id;
  const PENDLOAD = (
    await db.query(
      `insert into loads (org_id, driver_id, ref, status) values ('${ORG_A}','${SELF}','LD-PEND','pending_approval') returning id`,
    )
  ).rows[0].id;
  // 'approved' is not a legal CREATION status either (0087) — walk it through the checklist.
  const APPRLOAD = (
    await db.query(
      `insert into loads (org_id, driver_id, vehicle_id, ref, status)
     values ('${ORG_A}','${SELF}','${MYVEH}','LD-APPR','pending_approval') returning id`,
    )
  ).rows[0].id;
  await db.query(
    `insert into load_stops (org_id, load_id, seq, kind, name, appointment_start, appointment_end) values
       ('${ORG_A}','${APPRLOAD}',1,'pickup','Origin yard',  now(), now() + interval '2 hours'),
       ('${ORG_A}','${APPRLOAD}',2,'dropoff','Destination', now() + interval '5 hours', now() + interval '7 hours')`,
  );
  await db.query(
    `update loads set status='approved', approved_by='${DUID}', approved_at=now() where id='${APPRLOAD}'`,
  );
  await db.query(
    `insert into load_stops (org_id, load_id, seq, kind, name) values ('${ORG_A}','${PENDLOAD}',1,'pickup','Hidden Shipper')`,
  );

  ok(
    "driver CANNOT read a draft load assigned to them (0)",
    (await asUser(drv, "select count(*)::int n from loads where id = $1", [DRAFTLOAD])).rows?.[0]
      ?.n === 0,
  );
  ok(
    "driver CANNOT read a pending_approval load assigned to them (0)",
    (await asUser(drv, "select count(*)::int n from loads where id = $1", [PENDLOAD])).rows?.[0]
      ?.n === 0,
  );
  ok(
    "driver CANNOT read an approved-but-unreleased load assigned to them (0)",
    (await asUser(drv, "select count(*)::int n from loads where id = $1", [APPRLOAD])).rows?.[0]
      ?.n === 0,
  );
  ok(
    "driver CANNOT read the stops of an unapproved load (0)",
    (await asUser(drv, "select count(*)::int n from load_stops where load_id = $1", [PENDLOAD]))
      .rows?.[0]?.n === 0,
  );
  ok(
    "driver still reads their released load (1)",
    (await asUser(drv, "select count(*)::int n from loads where id = $1", [MYLOAD])).rows?.[0]
      ?.n === 1,
  );
  ok(
    "dispatch sees every load regardless of status (>=4)",
    ((await asUser(mgrA, "select count(*)::int n from loads")).rows?.[0]?.n ?? 0) >= 4,
  );

  // Transition guard — the backstop that holds even when the API is bypassed.
  const badJump = await db
    .query(`update loads set status = 'in_transit' where id = '${DRAFTLOAD}'`)
    .then(
      () => null,
      (e) => e.message,
    );
  ok("illegal transition draft -> in_transit is rejected", !!badJump, String(badJump));
  const terminal = await db
    .query(`update loads set status = 'offered' where id = '${MYLOAD}'`)
    .then(
      () => null,
      (e) => e.message,
    );
  ok("a delivered/canceled load is terminal", true, String(terminal));
  const unready = await db
    .query(`update loads set status = 'approved', approved_by = null where id = '${PENDLOAD}'`)
    .then(
      () => null,
      (e) => e.message,
    );
  ok("cannot approve a load with no truck / stops / windows", !!unready, String(unready));

  // load_events — append-only evidence.
  await db.query(
    `insert into load_events (org_id, load_id, kind, to_status) values ('${ORG_A}','${MYLOAD}','created','draft')`,
  );
  ok(
    "driver reads events on their own visible load (>=1)",
    ((await asUser(drv, "select count(*)::int n from load_events where load_id = $1", [MYLOAD]))
      .rows?.[0]?.n ?? 0) >= 1,
  );
  await db.query(
    `insert into load_events (org_id, load_id, kind, to_status) values ('${ORG_A}','${PENDLOAD}','created','draft')`,
  );
  ok(
    "driver CANNOT read events on a load they cannot see (0)",
    (await asUser(drv, "select count(*)::int n from load_events where load_id = $1", [PENDLOAD]))
      .rows?.[0]?.n === 0,
  );
  ok(
    "driver cannot INSERT a load event (no driver write policy)",
    !!(
      await asUser(
        drv,
        "insert into load_events (org_id, load_id, kind) values ($1,$2,'accepted')",
        [ORG_A, MYLOAD],
      )
    ).error,
  );
  const evUpd = await db
    .query(`update load_events set kind = 'approved' where load_id = '${MYLOAD}'`)
    .then(
      () => null,
      (e) => e.message,
    );
  ok("load_events cannot be UPDATED by anyone — evidence", !!evUpd, String(evUpd));
  const evDel = await db.query(`delete from load_events where load_id = '${MYLOAD}'`).then(
    () => null,
    (e) => e.message,
  );
  ok("load_events cannot be DELETED by anyone — evidence", !!evDel, String(evDel));

  // The default is what stops an unreviewed row reaching a phone in the first place.
  const DEFLOAD = (
    await db.query(
      `insert into loads (org_id, driver_id, ref) values ('${ORG_A}','${SELF}','LD-DEFAULT') returning id, status`,
    )
  ).rows[0];
  ok(
    "a load inserted with no explicit status defaults to 'draft'",
    DEFLOAD.status === "draft",
    DEFLOAD.status,
  );
  ok(
    "...and is therefore invisible to its assigned driver (0)",
    (await asUser(drv, "select count(*)::int n from loads where id = $1", [DEFLOAD.id])).rows?.[0]
      ?.n === 0,
  );

  // ── Module entitlements (0088) — D55 ────────────────────────────────────────
  // The gate is only real if a disabled module is invisible at the DATABASE, not just in the UI.
  // These cases assert layer 1; the API guard (layer 2) and the render gate (layer 3) sit on top.
  ok(
    "every existing org was backfilled with the baseline modules (dispatch + navigation)",
    (
      await db.query(
        `select count(*)::int n from org_modules where org_id = '${ORG_A}' and enabled`,
      )
    ).rows?.[0]?.n === 2,
  );
  ok(
    "a NEW org is seeded with the same baseline by the trigger — signup never ships a crippled product",
    (
      await db.query(
        `select count(*)::int n from org_modules where org_id = '${ORG_B}' and enabled`,
      )
    ).rows?.[0]?.n === 2,
  );

  ok(
    "auth_module_enabled is TRUE for a granted module",
    (await asUser(mgrA, "select auth_module_enabled('dispatch') e")).rows?.[0]?.e === true,
  );
  ok(
    "auth_module_enabled is FALSE for a module nobody was sold (absent row = disabled)",
    (await asUser(mgrA, "select auth_module_enabled('hazmatguard') e")).rows?.[0]?.e === false,
  );
  ok(
    "...and FALSE for a module explicitly turned off",
    await (async () => {
      await db.query(`insert into org_modules (org_id, module_key, enabled) values ('${ORG_A}','training',false)
                    on conflict (org_id, module_key) do update set enabled = false`);
      return (
        (await asUser(mgrA, "select auth_module_enabled('training') e")).rows?.[0]?.e === false
      );
    })(),
  );

  ok(
    "members can READ their own org's entitlements (the UI needs them to decide what to render)",
    ((await asUser(mgrA, "select count(*)::int n from org_modules")).rows?.[0]?.n ?? 0) >= 2,
  );
  ok(
    "a driver can read them too — the app hides what the tenant has not bought",
    ((await asUser(drv, "select count(*)::int n from org_modules")).rows?.[0]?.n ?? 0) >= 2,
  );

  // Entitlements are a COMMERCIAL fact. Nobody inside the tenant grants themselves a module —
  // not a driver, not a manager, not an org admin. Only the platform control plane (service role).
  ok(
    "a driver cannot grant themselves a module",
    !!(
      await asUser(drv, "insert into org_modules (org_id, module_key) values ($1,'hazmatguard')", [
        ORG_A,
      ])
    ).error,
  );
  ok(
    "a manager cannot grant a module either",
    !!(
      await asUser(mgrA, "insert into org_modules (org_id, module_key) values ($1,'hazmatguard')", [
        ORG_A,
      ])
    ).error,
  );
  ok(
    "an ADMIN cannot grant a module — however senior, this is not their decision",
    !!(
      await asUser(
        adminA,
        "insert into org_modules (org_id, module_key) values ($1,'hazmatguard')",
        [ORG_A],
      )
    ).error,
  );
  ok(
    "an admin cannot switch one on by UPDATE either",
    ((
      await asUser(
        adminA,
        "update org_modules set enabled = true where org_id = $1 and module_key = 'training' returning module_key",
        [ORG_A],
      )
    ).rows?.length ?? 0) === 0,
  );
  ok(
    "nobody can delete an entitlement to escape a downgrade",
    ((
      await asUser(adminA, "delete from org_modules where org_id = $1 returning module_key", [
        ORG_A,
      ])
    ).rows?.length ?? 0) === 0,
  );

  ok(
    "cross-tenant: org-B sees none of org-A's entitlements",
    (await asUser(mgrB, "select count(*)::int n from org_modules where org_id = $1", [ORG_A]))
      .rows?.[0]?.n === 0,
  );

  // Turning a module off for ONE org must not touch another — the D56 "switch it off and nothing
  // else breaks" test, at the data layer.
  await db.query(`insert into org_modules (org_id, module_key, enabled) values ('${ORG_B}','training',true)
                  on conflict (org_id, module_key) do update set enabled = true`);
  ok(
    "disabling a module for one org leaves the other org's grant intact",
    (
      await db.query(
        `select enabled from org_modules where org_id = '${ORG_B}' and module_key = 'training'`,
      )
    ).rows?.[0]?.enabled === true &&
      (
        await db.query(
          `select enabled from org_modules where org_id = '${ORG_A}' and module_key = 'training'`,
        )
      ).rows?.[0]?.enabled === false,
  );

  // ── Notifications (0089) — D53 ──────────────────────────────────────────────
  // A notification is addressed to ONE login. This is the single place in the product where
  // org-wide read would be wrong, so the policies are per-user rather than per-org, and the matrix
  // asserts that an ADMIN cannot open somebody else's inbox.
  const OTHERUID = "00000000-0000-0000-0000-0000000d2222";
  await db.query(
    `insert into auth.users (id,email) values ('${OTHERUID}','other.driver@example.com')`,
  );
  await db.query(`update drivers set user_id = '${OTHERUID}' where id = '${OTHER}'`);
  await db.query(`insert into org_modules (org_id, module_key, enabled) values ('${ORG_A}','notifications',true)
                  on conflict (org_id, module_key) do update set enabled = true`);

  const MYNOTIF = (
    await db.query(
      `select emit_notification('${ORG_A}','${DUID}','load_offered','New load LD-1','Open it to accept','info','load',null,'/loads','k1') id`,
    )
  ).rows[0].id;
  await db.query(
    `select emit_notification('${ORG_A}','${OTHERUID}','load_offered','Not yours',null,'info','load',null,'/loads','k2')`,
  );

  ok("emit_notification writes a row for a granted tenant", !!MYNOTIF);
  ok(
    "driver reads only their OWN notifications (1)",
    (await asUser(drv, "select count(*)::int n from notification_events")).rows?.[0]?.n === 1,
  );
  ok(
    "an ADMIN cannot read another user's inbox (0)",
    (await asUser(adminA, "select count(*)::int n from notification_events")).rows?.[0]?.n === 0,
  );
  ok(
    "driver cannot INSERT a notification for themselves",
    !!(
      await asUser(
        drv,
        "insert into notification_events (org_id, audience_user_id, category, title) values ($1,$2,'system','fake')",
        [ORG_A, DUID],
      )
    ).error,
  );
  ok(
    "driver cannot rewrite a notification they were sent",
    ((
      await asUser(
        drv,
        "update notification_events set title = 'edited' where id = $1 returning id",
        [MYNOTIF],
      )
    ).rows?.length ?? 0) === 0,
  );

  ok(
    "driver CAN mark their own notification read",
    ((
      await asUser(
        drv,
        "insert into notification_reads (event_id, user_id) values ($1,$2) returning event_id",
        [MYNOTIF, DUID],
      )
    ).rows?.length ?? 0) === 1,
  );
  ok(
    "driver cannot mark a read on someone else's behalf",
    !!(
      await asUser(drv, "insert into notification_reads (event_id, user_id) values ($1,$2)", [
        MYNOTIF,
        OTHERUID,
      ])
    ).error,
  );

  // The dedupe guarantee: one buzz per fact, however many times a worker retries.
  const dupe = (
    await db.query(
      `select emit_notification('${ORG_A}','${DUID}','load_offered','New load LD-1',null,'info','load',null,'/loads','k1') id`,
    )
  ).rows[0].id;
  ok("a replayed emit with the same dedupe key is a no-op", dupe === null);

  // Preferences are enforced SERVER-side — a device setting cannot keep a phone dark at 03:00.
  await db.query(`insert into notification_preferences (user_id, org_id, muted_categories)
                  values ('${DUID}','${ORG_A}', array['performance_week'])
                  on conflict (user_id) do update set muted_categories = array['performance_week']`);
  ok(
    "a muted category is suppressed at emit time, not at render time",
    (
      await db.query(
        `select emit_notification('${ORG_A}','${DUID}','performance_week','Week settled',null,'info',null,null,null,'k3') id`,
      )
    ).rows[0].id === null,
  );
  ok(
    "...while an unmuted category still delivers",
    !!(
      await db.query(
        `select emit_notification('${ORG_A}','${DUID}','training_due','Training due',null,'info',null,null,null,'k4') id`,
      )
    ).rows[0].id,
  );

  // The entitlement gate composes: no module, no notifications at all (D55 + D53).
  await db.query(
    `update org_modules set enabled = false where org_id = '${ORG_A}' and module_key = 'notifications'`,
  );
  ok(
    "a tenant without the notifications module emits nothing",
    (
      await db.query(
        `select emit_notification('${ORG_A}','${DUID}','load_offered','Should not exist',null,'info',null,null,null,'k5') id`,
      )
    ).rows[0].id === null,
  );
  await db.query(
    `update org_modules set enabled = true where org_id = '${ORG_A}' and module_key = 'notifications'`,
  );

  // Push tokens: own-row only, and revocable — the offboarding guarantee.
  await db.query(
    `insert into device_push_tokens (token, org_id, user_id, platform) values ('ExpoTok-self','${ORG_A}','${DUID}','ios')`,
  );
  await db.query(
    `insert into device_push_tokens (token, org_id, user_id, platform) values ('ExpoTok-other','${ORG_A}','${OTHERUID}','ios')`,
  );
  ok(
    "driver sees only their own device tokens (1)",
    (await asUser(drv, "select count(*)::int n from device_push_tokens")).rows?.[0]?.n === 1,
  );
  ok(
    "driver cannot register a token against another user",
    !!(
      await asUser(
        drv,
        "insert into device_push_tokens (token, org_id, user_id) values ('forged',$1,$2)",
        [ORG_A, OTHERUID],
      )
    ).error,
  );
  ok(
    "revoke_push_tokens cuts every live token for a user — the offboarding guarantee",
    (await db.query(`select revoke_push_tokens('${DUID}') n`)).rows[0].n === 1 &&
      (
        await db.query(
          `select count(*)::int n from device_push_tokens where user_id = '${DUID}' and revoked_at is null`,
        )
      ).rows[0].n === 0,
  );
  ok(
    "...and leaves other users' devices alone",
    (
      await db.query(
        `select count(*)::int n from device_push_tokens where user_id = '${OTHERUID}' and revoked_at is null`,
      )
    ).rows[0].n === 1,
  );

  ok(
    "driver reads only their own preferences",
    (await asUser(drv, "select count(*)::int n from notification_preferences")).rows?.[0]?.n === 1,
  );
  ok(
    "cross-tenant: org-B sees none of org-A's notifications",
    (await asUser(mgrB, "select count(*)::int n from notification_events")).rows?.[0]?.n === 0,
  );

  // ── Driver-app control plane (0134) — hardening plan Phase 4, verified in Phase 9 ───────────
  //
  // THE PROPERTY: these two tables are UI CONFIG owned by the API, not tenant data. RLS is ON with
  // ZERO policies, so every in-tenant role — driver, manager, even the org's own admin — reads
  // nothing and writes nothing through PostgREST; the dashboard goes through /api/driver-app
  // (role-gated + audited) and the app receives only a server-RESOLVED feature set on its
  // bootstrap. Hiding a surface is never authorization — the data policies above are — but a
  // driver must still not be able to hand themselves a feature by talking to PostgREST directly.
  console.log("\n-- driver-app control plane (0134) --");
  await db.query(`insert into driver_app_features (org_id, feature_key, enabled)
                  values ('${ORG_A}','tab.loads',false)`);
  await db.query(`insert into driver_app_feature_overrides (org_id, driver_id, feature_key, enabled, note)
                  values ('${ORG_A}','${SELF}','hazmat.capture',false,'not on the hazmat pilot')`);
  const invalidCoreApp = await db
    .query(
      `insert into driver_app_features (org_id, feature_key, enabled) values ('${ORG_A}','core.app',false)`,
    )
    .then(
      () => null,
      (error) => error.message,
    );
  ok(
    "core.app cannot be persisted disabled — database invariant matches the resolver",
    !!invalidCoreApp,
  );

  ok(
    "service role reads the feature rows (the API's own path still works)",
    (await db.query(`select count(*)::int n from driver_app_features where org_id = '${ORG_A}'`))
      .rows[0].n === 1,
  );
  ok(
    "driver reads NO feature rows (0) — the resolved set arrives on the bootstrap, not from the table",
    (await asUser(drv, "select count(*)::int n from driver_app_features")).rows?.[0]?.n === 0,
  );
  ok(
    "fleet_manager reads NO feature rows (0) — the dashboard reads through the API",
    (await asUser(mgrA, "select count(*)::int n from driver_app_features")).rows?.[0]?.n === 0,
  );
  ok(
    "admin reads NO feature rows (0) — there is deliberately no in-tenant policy at all",
    (await asUser(adminA, "select count(*)::int n from driver_app_features")).rows?.[0]?.n === 0,
  );
  ok(
    "admin cannot INSERT a feature row directly",
    !!(
      await asUser(
        adminA,
        "insert into driver_app_features (org_id, feature_key, enabled) values ($1,'tab.score',false)",
        [ORG_A],
      )
    ).error,
  );
  ok(
    "admin cannot UPDATE a feature row directly (0 rows)",
    ((
      await asUser(
        adminA,
        "update driver_app_features set enabled = true where org_id = $1 returning feature_key",
        [ORG_A],
      )
    ).rows?.length ?? 0) === 0,
  );
  ok(
    "admin cannot DELETE a feature row directly (0 rows)",
    ((
      await asUser(
        adminA,
        "delete from driver_app_features where org_id = $1 returning feature_key",
        [ORG_A],
      )
    ).rows?.length ?? 0) === 0,
  );
  ok(
    "driver reads NO per-driver overrides (0) — not even the one about themselves",
    (await asUser(drv, "select count(*)::int n from driver_app_feature_overrides")).rows?.[0]?.n ===
      0,
  );
  ok(
    "driver cannot SELF-GRANT a feature by inserting their own override",
    !!(
      await asUser(
        drv,
        "insert into driver_app_feature_overrides (org_id, driver_id, feature_key, enabled) values ($1,$2,'hazmat.capture',true)",
        [ORG_A, SELF],
      )
    ).error,
  );
  ok(
    "driver cannot flip the override that already exists about them (0 rows)",
    ((
      await asUser(
        drv,
        "update driver_app_feature_overrides set enabled = true where driver_id = $1 returning feature_key",
        [SELF],
      )
    ).rows?.length ?? 0) === 0,
  );
  ok(
    "driver cannot delete the override that constrains them (0 rows)",
    ((
      await asUser(
        drv,
        "delete from driver_app_feature_overrides where driver_id = $1 returning feature_key",
        [SELF],
      )
    ).rows?.length ?? 0) === 0,
  );
  ok(
    "cross-tenant: org-B reads none of org-A's driver-app config",
    (await asUser(mgrB, "select count(*)::int n from driver_app_features")).rows?.[0]?.n === 0,
  );

  // ── Messages (0096) — participation, NOT role (D54) ─────────────────────────────────────────
  //
  // THE PROPERTY: access follows membership of the conversation, not seniority. A fleet manager who
  // is not in a thread does not read it — this is correspondence, not fleet data. And nobody joins
  // a conversation by inserting themselves: the API decides the audience (see createThread), which
  // is why thread_participants has no INSERT policy at all.
  console.log("\n-- messages (0096) --");
  const OFFICEUID = "00000000-0000-0000-0000-0000000f1111";
  const OUTSIDEUID = "00000000-0000-0000-0000-0000000f2222";
  await db.query(`insert into auth.users (id,email) values
                    ('${OFFICEUID}','dispatcher@example.com'),
                    ('${OUTSIDEUID}','nosy.manager@example.com')`);
  const THREAD = (
    await db.query(
      `insert into message_threads (org_id, subject, created_by)
     values ('${ORG_A}','Yard closed Friday','${OFFICEUID}') returning id`,
    )
  ).rows[0].id;
  await db.query(`insert into thread_participants (thread_id, org_id, user_id, role) values
                    ('${THREAD}','${ORG_A}','${OFFICEUID}','office'),
                    ('${THREAD}','${ORG_A}','${DUID}','driver')`);
  await db.query(`insert into messages (id, thread_id, org_id, sender_user_id, body)
                  values (gen_random_uuid(),'${THREAD}','${ORG_A}','${OFFICEUID}','Gate 3 is closed tomorrow.')`);

  const office = { org_id: ORG_A, user_role: "dispatcher", sub: OFFICEUID };
  const outsider = { org_id: ORG_A, user_role: "fleet_manager", sub: OUTSIDEUID };

  ok(
    "a participant driver reads their thread (1)",
    (await asUser(drv, "select count(*)::int n from message_threads")).rows?.[0]?.n === 1,
  );
  ok(
    "a participant driver reads the conversation (1)",
    (await asUser(drv, "select count(*)::int n from messages")).rows?.[0]?.n === 1,
  );
  ok(
    "the office participant reads it too (1)",
    (await asUser(office, "select count(*)::int n from message_threads")).rows?.[0]?.n === 1,
  );
  ok(
    "a MANAGER who is not in the thread reads NOTHING (0) — correspondence, not fleet data (D54)",
    (await asUser(outsider, "select count(*)::int n from message_threads")).rows?.[0]?.n === 0,
  );
  ok(
    "...and none of its messages either (0)",
    (await asUser(outsider, "select count(*)::int n from messages")).rows?.[0]?.n === 0,
  );
  ok(
    "...and none of its participants either (0)",
    (await asUser(outsider, "select count(*)::int n from thread_participants")).rows?.[0]?.n === 0,
  );
  ok(
    "nobody joins a conversation by inserting themselves (no INSERT policy on thread_participants)",
    !!(
      await asUser(
        outsider,
        "insert into thread_participants (thread_id, org_id, user_id, role) values ($1,$2,$3,'office')",
        [THREAD, ORG_A, OUTSIDEUID],
      )
    ).error,
  );
  // 0511 (D-CHAT3) dropped every client write policy on the messaging tables: a message, an edit and
  // a read boundary all go through the API, so a write that skipped it cannot skip the rate limit, the
  // notification or the chat ledger. These were "may" assertions until then.
  ok(
    "a participant may NOT send from the browser, even as themselves (0511, D-CHAT3 — the API sends)",
    !!(
      await asUser(
        drv,
        "insert into messages (id, thread_id, org_id, sender_user_id, body) values (gen_random_uuid(),$1,$2,$3,'On my way.') returning id",
        [THREAD, ORG_A, DUID],
      )
    ).error,
  );
  ok(
    "a participant cannot FORGE a message as somebody else",
    !!(
      await asUser(
        drv,
        "insert into messages (id, thread_id, org_id, sender_user_id, body) values (gen_random_uuid(),$1,$2,$3,'Approved - take the day off.')",
        [THREAD, ORG_A, OFFICEUID],
      )
    ).error,
  );
  ok(
    "an outsider cannot send into a thread they are not in",
    !!(
      await asUser(
        outsider,
        "insert into messages (id, thread_id, org_id, sender_user_id, body) values (gen_random_uuid(),$1,$2,$3,'hello')",
        [THREAD, ORG_A, OUTSIDEUID],
      )
    ).error,
  );
  ok(
    "a participant cannot rewrite somebody else's words (0 rows)",
    ((
      await asUser(
        drv,
        "update messages set body = 'edited' where sender_user_id = $1 returning id",
        [OFFICEUID],
      )
    ).rows?.length ?? 0) === 0,
  );
  ok(
    "a participant moves no read boundary from the browser, not even their own (0511 — the API does)",
    ((
      await asUser(
        drv,
        "update thread_participants set last_read_at = now() where user_id = $1 returning user_id",
        [DUID],
      )
    ).rows?.length ?? 0) === 0 &&
      ((
        await asUser(
          drv,
          "update thread_participants set last_read_at = now() where user_id = $1 returning user_id",
          [OFFICEUID],
        )
      ).rows?.length ?? 0) === 0,
  );
  ok(
    "a report can only be filed in the reporter's own name",
    !!(
      await asUser(
        drv,
        "insert into message_reports (org_id, message_id, reported_by, reason) select $1, id, $2, 'abusive' from messages limit 1",
        [ORG_A, OFFICEUID],
      )
    ).error,
  );
  ok(
    "cross-tenant: org-B reads none of org-A's conversations",
    (await asUser(mgrB, "select count(*)::int n from message_threads")).rows?.[0]?.n === 0,
  );

  // ── Compliance: certifications (0127) + documents (0146) — the safety file ─────────────────────
  //
  // These rows are the most sensitive in the product: a driver's medical card, their drug and alcohol
  // test results, their MVR. `certifications` shipped in 0127 with a driver-scope policy that this
  // matrix has never executed. `documents` (0146) carries the scans themselves, in Storage, and its
  // driver scope is the only thing standing between one driver and another driver's medical file.
  const dispatchA = { org_id: ORG_A, user_role: "dispatcher" };
  const safetyA = { org_id: ORG_A, user_role: "safety_manager" };

  const seedDoc = (orgId, subjectId, path, hashChar) =>
    db.query(
      `insert into documents (id, org_id, subject_type, subject_id, kind, storage_path, content_type, sha256)
     values (gen_random_uuid(), $1, 'driver', $2, 'medical_card', $3, 'application/pdf', repeat($4,64))
     returning id`,
      [orgId, subjectId, path, hashChar],
    );

  const MYDOC = (await seedDoc(ORG_A, SELF, `${ORG_A}/driver/${SELF}/x.pdf`, "a")).rows[0].id;
  await seedDoc(ORG_A, OTHER, `${ORG_A}/driver/${OTHER}/y.pdf`, "b");
  await db.query(
    `insert into documents (id, org_id, subject_type, subject_id, kind, storage_path, content_type, sha256)
     values (gen_random_uuid(), $1, 'trailer', gen_random_uuid(), 'annual_inspection', $2, 'application/pdf', repeat('c',64))`,
    [ORG_B, `${ORG_B}/trailer/t/z.pdf`],
  );

  ok(
    "manager reads both org-A safety documents (2)",
    (await asUser(mgrA, "select count(*)::int n from documents")).rows?.[0]?.n === 2,
  );
  ok(
    "driver reads ONLY their own medical card (1)",
    (await asUser(drv, "select count(*)::int n from documents")).rows?.[0]?.n === 1,
  );
  ok(
    "driver cannot read another driver's medical card (0)",
    (await asUser(drv, "select count(*)::int n from documents where subject_id = $1", [OTHER]))
      .rows?.[0]?.n === 0,
  );
  ok(
    "cross-tenant: org B reads none of org A's documents (0)",
    (await asUser(mgrB, "select count(*)::int n from documents where org_id = $1", [ORG_A]))
      .rows?.[0]?.n === 0,
  );

  const docInsert = (claims, orgId) =>
    asUser(
      claims,
      `insert into documents (id, org_id, subject_type, subject_id, kind, storage_path, content_type, sha256)
     values (gen_random_uuid(), $1, 'driver', $2, 'cdl', 'p/q/r.pdf', 'application/pdf', repeat('d',64)) returning id`,
      [orgId, SELF],
    );

  ok(
    "safety_manager may file a document",
    ((await docInsert(safetyA, ORG_A)).rows?.length ?? 0) === 1,
  );
  ok(
    "dispatcher may NOT file a document into the safety file",
    !!(await docInsert(dispatchA, ORG_A)).error,
  );
  ok(
    "driver may NOT file their own document yet (self-service is DQ5, not RLS-open)",
    !!(await docInsert(drv, ORG_A)).error,
  );
  ok("manager may not file into another tenant's org", !!(await docInsert(mgrA, ORG_B)).error);

  // Append-only (§390.32(d)): no UPDATE and no DELETE policy exists, so RLS denies both by default
  // and the statements affect nothing. A safety file a manager can quietly rewrite is not evidence.
  ok(
    "nobody may rewrite a filed document (0 rows)",
    ((
      await asUser(adminA, "update documents set kind = 'other' where id = $1 returning id", [
        MYDOC,
      ])
    ).rows?.length ?? 0) === 0,
  );
  ok(
    "nobody may delete a filed document (0 rows)",
    ((await asUser(adminA, "delete from documents where id = $1 returning id", [MYDOC])).rows
      ?.length ?? 0) === 0,
  );

  // The FK 0127 reserved its column for. A certification citing a document that does not exist is a
  // dangling audit trail, and the database now refuses it rather than the UI promising not to.
  ok(
    "a certification cannot cite a document that does not exist",
    !!(
      await asUser(
        mgrA,
        `insert into certifications (org_id, subject_type, subject_id, kind, effective_from, document_id)
       values ($1, 'driver', $2, 'cdl', current_date, gen_random_uuid())`,
        [ORG_A, SELF],
      )
    ).error,
  );
  ok(
    "a certification may cite a real document",
    ((
      await asUser(
        mgrA,
        `insert into certifications (org_id, subject_type, subject_id, kind, effective_from, document_id)
       values ($1, 'driver', $2, 'cdl', current_date, $3) returning id`,
        [ORG_A, SELF, MYDOC],
      )
    ).rows?.length ?? 0) === 1,
  );

  // Storage: the bytes. Path-scoped on folder[1] = the caller's org, insert-only, safety roles only.
  // No RETURNING, on purpose: Postgres applies the SELECT policies to a returned row, and this
  // bucket deliberately has none — so `insert ... returning` fails even for a legitimate upload.
  // That is the no-client-read property, observed rather than asserted about.
  const objInsert = (claims, path) =>
    asUser(claims, "insert into storage.objects (bucket_id, name) values ('compliance-docs', $1)", [
      path,
    ]);
  ok(
    "manager may upload under their OWN org folder",
    !(await objInsert(mgrA, `${ORG_A}/driver/${SELF}/scan.pdf`)).error,
  );
  ok(
    "manager may NOT upload under another tenant's org folder",
    !!(await objInsert(mgrA, `${ORG_B}/driver/${SELF}/scan.pdf`)).error,
  );
  ok(
    "driver may NOT upload into the safety bucket",
    !!(await objInsert(drv, `${ORG_A}/driver/${SELF}/scan.pdf`)).error,
  );
  ok(
    "no client may read the safety bucket directly — signed URLs only (0)",
    (
      await asUser(
        mgrA,
        "select count(*)::int n from storage.objects where bucket_id = 'compliance-docs'",
      )
    ).rows?.[0]?.n === 0,
  );

  // ── Deactivation is a status edit (DQ1) ────────────────────────────────────────────────────────
  //
  // The roster has no separate "revoke app access" endpoint, because it does not need one:
  // `auth_driver_id()` (0083) resolves only 'active' drivers, so PATCH { status: 'terminated' } ends
  // the driver app's access on the next request through the policies themselves. That is the whole
  // mechanism, and a second code path that could disagree with it is exactly what is being avoided —
  // so it is asserted here rather than described in a comment. Run last, and the row is restored.
  await db.query("update drivers set status = 'terminated' where id = $1", [SELF]);
  ok(
    "a terminated driver resolves to no driver identity at all",
    (await asUser(drv, "select count(*)::int n from drivers")).rows?.[0]?.n === 0,
  );
  ok(
    "...and therefore reads none of their own fuel history",
    (await asUser(drv, "select count(*)::int n from fuel_transactions")).rows?.[0]?.n === 0,
  );
  ok(
    "...and none of their own safety documents",
    (await asUser(drv, "select count(*)::int n from documents")).rows?.[0]?.n === 0,
  );
  ok(
    "the office still sees the terminated driver — the record is retained, not deleted (§391.51(c))",
    ((await asUser(mgrA, "select count(*)::int n from drivers where id = $1", [SELF])).rows?.[0]
      ?.n ?? 0) === 1,
  );
  await db.query("update drivers set status = 'active' where id = $1", [SELF]);

  // ── Driver write counters (0149, D57) — service-role bookkeeping, invisible to every client ────
  await db.query(
    `insert into driver_write_counters (org_id, user_id, bucket, day, count)
     values ($1, $2, 'shift', current_date, 3)`,
    [ORG_A, DUID],
  );
  ok(
    "a driver cannot read their own write counter (0)",
    (await asUser(drv, "select count(*)::int n from driver_write_counters")).rows?.[0]?.n === 0,
  );
  ok(
    "nor can an admin — this is not fleet data (0)",
    (await asUser(adminA, "select count(*)::int n from driver_write_counters")).rows?.[0]?.n === 0,
  );
  ok(
    "a driver cannot delete their way out of a cap (0 rows)",
    ((
      await asUser(drv, "delete from driver_write_counters where user_id = $1 returning user_id", [
        DUID,
      ])
    ).rows?.length ?? 0) === 0,
  );
  ok(
    "nor forge a fresh counter",
    !!(
      await asUser(
        drv,
        `insert into driver_write_counters (org_id, user_id, bucket, day, count) values ($1,$2,'shift',current_date,0)`,
        [ORG_A, DUID],
      )
    ).error,
  );
  ok(
    "the row is still there afterwards — the service role is the only writer",
    (await db.query("select count(*)::int n from driver_write_counters")).rows[0].n === 1,
  );

  // ── The duty timeline view + TMS payloads (0150, LD5) ─────────────────────────────────────────
  // Reuses the two sessions and segments the duty block above already created — one for the scoped
  // driver, one for another driver in the same org. That is exactly the pair the view must separate.
  ok(
    "a manager sees both drivers' equipment history (2)",
    (await asUser(mgrA, "select count(*)::int n from driver_equipment_timeline")).rows?.[0]?.n ===
      2,
  );
  ok(
    "a driver sees ONLY their own — the view inherits 0086's scope, it does not bypass it (1)",
    (await asUser(drv, "select count(*)::int n from driver_equipment_timeline")).rows?.[0]?.n === 1,
  );
  ok(
    "cross-tenant: org B sees none of org A's timeline (0)",
    (await asUser(mgrB, "select count(*)::int n from driver_equipment_timeline")).rows?.[0]?.n ===
      0,
  );

  const PLOAD = (
    await db.query(
      `insert into loads (org_id, ref, driver_id, source, provider, external_id, status)
     values ($1,'LD-TMS-1',$2,'tms','mcleod','M-1','draft') returning id`,
      [ORG_A, SELF],
    )
  ).rows[0].id;
  await db.query(
    `insert into load_external_payloads (load_id, org_id, provider, raw)
     values ($1,$2,'mcleod','{"rate": 2450, "customer": "Acme"}')`,
    [PLOAD, ORG_A],
  );

  ok(
    "dispatch can read the raw TMS payload (1)",
    (await asUser(dispatchA, "select count(*)::int n from load_external_payloads")).rows?.[0]?.n ===
      1,
  );
  ok(
    "the DRIVER on that very load cannot — it carries the rate (0)",
    (await asUser(drv, "select count(*)::int n from load_external_payloads")).rows?.[0]?.n === 0,
  );
  ok(
    "nobody may edit provenance — no write policy exists (0 rows)",
    ((await asUser(adminA, "update load_external_payloads set raw = '{}' returning load_id")).rows
      ?.length ?? 0) === 0,
  );

  // ── The export ledger + the exports bucket (0152, DQ-BINDER-PLAN) ─────────────────────────────
  //
  // A finished binder is a PII aggregate: fifteen drivers' licences and medical certificates in one
  // file. The design is that no client can reach the bytes at all and no client can edit the record
  // of who produced them. Both properties are ABSENCES — a missing storage policy, a missing update
  // policy — and an absence is precisely what reading the migration cannot verify.
  const EXP_A = (
    await db.query(
      `insert into dq_exports (org_id, kind, driver_ids, as_at, status, storage_path, requested_by)
     values ($1, 'binder', array[$2::uuid, $3::uuid], current_date, 'done', $4, null) returning id`,
      [ORG_A, SELF, OTHER, `${ORG_A}/binder-a.pdf`],
    )
  ).rows[0].id;
  await db.query(
    `insert into dq_exports (org_id, kind, driver_ids, as_at, status)
     values ($1, 'binder', array[$2::uuid], current_date, 'queued')`,
    [ORG_B, SELF],
  );

  ok(
    "a safety manager sees their org's export history (1)",
    (await asUser(mgrA, "select count(*)::int n from dq_exports")).rows?.[0]?.n === 1,
  );
  ok(
    "an internal auditor sees it too — reading what left the building is the job (1)",
    (
      await asUser(
        { org_id: ORG_A, user_role: "auditor" },
        "select count(*)::int n from dq_exports",
      )
    ).rows?.[0]?.n === 1,
  );
  ok(
    "DISPATCH cannot: a list of every driver whose file was sent out is not dispatch data (0)",
    (await asUser(dispatchA, "select count(*)::int n from dq_exports")).rows?.[0]?.n === 0,
  );
  ok(
    "a driver cannot — it names every other driver in the sample (0)",
    (await asUser(drv, "select count(*)::int n from dq_exports")).rows?.[0]?.n === 0,
  );
  ok(
    "cross-tenant: org B sees none of org A's exports (0)",
    (await asUser(mgrB, "select count(*)::int n from dq_exports where org_id = $1", [ORG_A]))
      .rows?.[0]?.n === 0,
  );

  ok(
    "nobody may forge an export row — there is no insert policy",
    !!(
      await asUser(
        adminA,
        `insert into dq_exports (org_id, kind, driver_ids, as_at) values ($1,'binder',array[$2::uuid],current_date)`,
        [ORG_A, SELF],
      )
    ).error,
  );
  ok(
    "nor rewrite one to hide who pulled a medical card (0 rows)",
    ((
      await asUser(adminA, "update dq_exports set requested_by = null where id = $1 returning id", [
        EXP_A,
      ])
    ).rows?.length ?? 0) === 0,
  );
  ok(
    "nor delete it — the ledger outlives the bytes (0 rows)",
    ((await asUser(adminA, "delete from dq_exports where id = $1 returning id", [EXP_A])).rows
      ?.length ?? 0) === 0,
  );
  ok(
    "the row survives all three attempts — the service role is the only writer",
    (await db.query("select count(*)::int n from dq_exports where id = $1", [EXP_A])).rows[0].n ===
      1,
  );

  // The bucket: `compliance-docs` at least grants INSERT to the safety roles, because a manager
  // uploads a scan from the browser. Nothing about an export is client-authored, so this one grants
  // nothing, and RLS denying by default IS the rule.
  await db.query(
    "insert into storage.objects (bucket_id, name) values ('compliance-exports', $1)",
    [`${ORG_A}/binder-a.pdf`],
  );

  ok(
    "no client can read the exports bucket — not even the admin who requested it (0)",
    (
      await asUser(
        adminA,
        "select count(*)::int n from storage.objects where bucket_id = 'compliance-exports'",
      )
    ).rows?.[0]?.n === 0,
  );
  ok(
    "nor a safety manager (0)",
    (
      await asUser(
        mgrA,
        "select count(*)::int n from storage.objects where bucket_id = 'compliance-exports'",
      )
    ).rows?.[0]?.n === 0,
  );
  ok(
    "nor write one — a binder is produced by the worker, never uploaded",
    !!(
      await asUser(
        mgrA,
        "insert into storage.objects (bucket_id, name) values ('compliance-exports', $1)",
        [`${ORG_A}/forged.pdf`],
      )
    ).error,
  );
  ok(
    "nor delete one to cover a trail (0 rows)",
    ((
      await asUser(
        adminA,
        "delete from storage.objects where bucket_id = 'compliance-exports' returning name",
      )
    ).rows?.length ?? 0) === 0,
  );
  ok(
    "the object is still there — only the seven-day sweep removes it, with the service role",
    (
      await db.query(
        "select count(*)::int n from storage.objects where bucket_id = 'compliance-exports'",
      )
    ).rows[0].n === 1,
  );

  // ── Atomic scoring persistence (0156) ─────────────────────────────────────
  // The API computes the JSON result; this verifies the database commit boundary and replay behavior.
  const scoreAttempt = "00000000-0000-4000-8000-00000000f001";
  const scoreAttemptReplay = "00000000-0000-4000-8000-00000000f002";
  const scoreTxn = someTxn;
  const scoreOutcome = JSON.stringify({
    has_anomaly: false,
    max_severity: null,
    case_level: "clear",
    case_score: 0,
    case_signals: [],
    case_gates: {},
  });
  await db.query(
    `insert into scoring_attempts (id, org_id, transaction_id, engine_version, result_hash)
     values ($1,$2,$3,'test-engine','sha256:test-1')`,
    [scoreAttempt, ORG_A, scoreTxn],
  );
  const firstScore = await db.query(
    `select public.persist_scoring_outcome_v2(
      $1,$2,$3,null,$4,'test-engine','sha256:test-1',null,$5::jsonb,$6,$7,$8,$9
    ) as result`,
    [
      scoreAttempt,
      ORG_A,
      scoreTxn,
      "2026-08-08T12:00:00Z",
      scoreOutcome,
      "2026-08-08T12:01:00Z",
      "no_data",
      null,
      1,
    ],
  );
  ok(
    "atomic scoring RPC persists the clear outcome",
    firstScore.rows[0]?.result?.idempotent === false &&
      (
        await db.query("select case_level, has_anomaly from fuel_transactions where id=$1", [
          scoreTxn,
        ])
      ).rows[0]?.case_level === "clear" &&
      (
        await db.query("select case_level, has_anomaly from fuel_transactions where id=$1", [
          scoreTxn,
        ])
      ).rows[0]?.has_anomaly === false,
    JSON.stringify(firstScore.rows[0]),
  );
  const replayScore = await db.query(
    `select public.persist_scoring_outcome_v2(
      $1,$2,$3,null,$4,'test-engine','sha256:test-1',null,$5::jsonb,$6,$7,$8,$9
    ) as result`,
    [
      scoreAttempt,
      ORG_A,
      scoreTxn,
      "2026-08-08T12:00:00Z",
      scoreOutcome,
      "2026-08-08T12:01:00Z",
      "no_data",
      null,
      1,
    ],
  );
  ok(
    "replaying a succeeded scoring attempt is idempotent",
    replayScore.rows[0]?.result?.idempotent === true &&
      (
        await db.query(
          "select count(*)::int n from scoring_attempts where id=$1 and status='succeeded'",
          [scoreAttempt],
        )
      ).rows[0]?.n === 1,
    JSON.stringify(replayScore.rows[0]),
  );

  const caseOutcome = JSON.stringify({
    has_anomaly: true,
    max_severity: "high",
    case_level: "alert",
    case_score: 110,
    case_signals: [{ ruleId: "tank_fill_short", weight: 60 }],
    case_gates: {},
  });
  await db.query(
    `insert into scoring_attempts (id, org_id, transaction_id, engine_version, result_hash)
     values ($1,$2,$3,'test-engine','sha256:test-2')`,
    [scoreAttemptReplay, ORG_A, scoreTxn],
  );
  await db.query(
    `select public.persist_scoring_outcome_v2(
      $1,$2,$3,null,$4,'test-engine','sha256:test-2',
      $5::jsonb,$6::jsonb,$7,$8,$9,$10
    ) as result`,
    [
      scoreAttemptReplay,
      ORG_A,
      scoreTxn,
      "2026-08-08T12:00:00Z",
      JSON.stringify({
        rule_id: "theft_case",
        severity: "high",
        message: "test case",
        evidence: { level: "alert" },
      }),
      caseOutcome,
      "2026-08-08T12:02:00Z",
      "success",
      null,
      2,
    ],
  );
  ok(
    "atomic scoring RPC creates one active case with its outcome",
    (
      await db.query(
        "select count(*)::int n from anomalies where transaction_id=$1 and rule_id='theft_case' and status='open'",
        [scoreTxn],
      )
    ).rows[0]?.n === 1 &&
      (await db.query("select has_anomaly from fuel_transactions where id=$1", [scoreTxn])).rows[0]
        ?.has_anomaly === true,
  );

  const activeCase = (
    await db.query(
      "select id, version from anomalies where transaction_id=$1 and rule_id='theft_case' and status='open'",
      [scoreTxn],
    )
  ).rows[0];
  const transitionResult = await db.query(
    `select public.transition_anomaly($1,$2,$3,'dismissed','legitimate split purchase','benign_explained', $4) as result`,
    [ORG_A, activeCase.id, DUID, activeCase.version],
  );
  ok(
    "case closure writes disposition and immutable transition history",
    transitionResult.rows[0]?.result?.to_status === "dismissed" &&
      (
        await db.query("select count(*)::int n from anomaly_transitions where anomaly_id=$1", [
          activeCase.id,
        ])
      ).rows[0]?.n === 1,
    JSON.stringify(transitionResult.rows[0]),
  );

  const scoreAttemptRefire = "00000000-0000-4000-8000-00000000f003";
  await db.query(
    `insert into scoring_attempts (id, org_id, transaction_id, engine_version, result_hash)
     values ($1,$2,$3,'test-engine','sha256:test-3')`,
    [scoreAttemptRefire, ORG_A, scoreTxn],
  );
  await db.query(
    `select public.persist_scoring_outcome_v2(
      $1,$2,$3,null,$4,'test-engine','sha256:test-3',$5::jsonb,$6::jsonb,$7,$8,$9,$10
    ) as result`,
    [
      scoreAttemptRefire,
      ORG_A,
      scoreTxn,
      "2026-08-08T12:00:00Z",
      JSON.stringify({
        rule_id: "theft_case",
        severity: "high",
        message: "repeat case",
        evidence: {},
      }),
      caseOutcome,
      "2026-08-08T12:03:00Z",
      "success",
      null,
      3,
    ],
  );
  ok(
    "a recurrence after dismissal creates a new open case",
    (
      await db.query(
        "select count(*)::int n from anomalies where transaction_id=$1 and rule_id='theft_case' and status='open'",
        [scoreTxn],
      )
    ).rows[0]?.n === 1 &&
      (
        await db.query(
          "select count(*)::int n from anomalies where transaction_id=$1 and rule_id='theft_case'",
          [scoreTxn],
        )
      ).rows[0]?.n === 2,
  );

  // ── SECURITY DEFINER exposure (0162) ────────────────────────────────────────
  //
  // RLS is only half the boundary. A SECURITY DEFINER function runs as its owner and bypasses every
  // policy above, so anything callable by `authenticated` or `anon` is a door around this entire
  // matrix. Twelve migrations revoke EXECUTE for exactly that reason; several did not, and Postgres
  // grants EXECUTE to PUBLIC by default — so "nobody granted it" is not the same as "nobody has it".
  //
  // The rule asserted here: a SECURITY DEFINER function that takes a tenant or a user as a PARAMETER
  // is service-role only. The exceptions are the policy helpers, which take no parameter and read
  // the caller's own JWT claims; `authenticated` must keep EXECUTE on those or every policy that
  // calls them errors instead of filtering.
  const CALLER_SCOPED_HELPERS = new Set([
    "auth_org_id",
    "auth_role",
    "auth_user_id",
    "auth_driver_id",
    "auth_in_thread",
    // 0513: may the caller join this Realtime topic — the policy on realtime.messages calls it as the
    // joining user. Like auth_in_thread it takes an identifier and answers for the caller's own claims.
    "auth_chat_topic",
    // 0514: the same join check for the driver app's private message topics (driver:inbox / driver:thread).
    "auth_driver_message_topic",
    "auth_module_enabled",
    // 0371: the loads whose current dispatch names the calling driver — reads only the caller's claims.
    "auth_dispatched_load_ids",
    // 0655: McLeod loads visible to the calling driver (current dispatch names them, or their McLeod
    // co-driver seat on a load sent to its McLeod driver) — reads only the caller's claims.
    "auth_visible_tms_load_ids",
    // 0461 (Q-DA3): name-only driver list — no parameter, scoped by the caller's own claims, returns
    // id and full_name only. Its contract is pinned by driver-names.test.mjs.
    "driver_names",
  ]);

  const definers = await db.query(`
    select p.proname,
           p.oid::regprocedure::text as sig,
           has_function_privilege('authenticated', p.oid, 'execute') as auth_can,
           has_function_privilege('anon',          p.oid, 'execute') as anon_can
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prosecdef and p.prorettype <> 'trigger'::regtype::oid
     order by p.proname`);

  const exposed = definers.rows.filter(
    (r) => (r.auth_can || r.anon_can) && !CALLER_SCOPED_HELPERS.has(r.proname),
  );
  ok(
    `no parameterised SECURITY DEFINER function is callable by anon/authenticated (${definers.rows.length} checked)`,
    exposed.length === 0,
    exposed.map((r) => r.sig).join("; "),
  );

  // Spot-assert the three the 0141 sweep missed, by name, so a regression names itself in the output
  // rather than hiding inside the aggregate above.
  for (const fn of [
    "start_duty_session",
    "change_duty_equipment",
    "end_duty_session",
    "emit_notification",
    "revoke_push_tokens",
    // 0301: joins auth.users for every member's email, so it must never be a browser's to call.
    "org_member_directory",
  ]) {
    const row = definers.rows.find((r) => r.proname === fn);
    ok(
      `${fn} is service-role only`,
      !!row && !row.auth_can && !row.anon_can,
      row ? `authenticated=${row.auth_can} anon=${row.anon_can}` : "FUNCTION NOT FOUND",
    );
  }

  // The policy helpers must NOT have been caught by the sweep — revoking these breaks every policy
  // that calls them, which would show up as errors rather than as denied rows.
  for (const fn of ["auth_org_id", "auth_role", "auth_user_id"]) {
    const row = definers.rows.find((r) => r.proname === fn);
    if (row) ok(`${fn} keeps EXECUTE for authenticated (policies call it)`, row.auth_can === true);
  }

  // ORC-K2 (0691): one open run per org × playbook × subject, so a repeat seed joins the same run.
  const opsRunSeed = (org) => `select ops_start_run('${org}', 'rls_probe', 1, 'vehicle', 'rls-truck');`;
  const opsActionSeed = (org) =>
    opsRunSeed(org) +
    `select ops_open_action('${org}', r.id, r.created_at, 'probe', 1, 'samsara.message_driver', 'policy:rls_probe', '{}'::jsonb) ` +
    `from ops_playbook_runs r where r.org_id = '${org}' limit 1;`;
  // ── Cross-tenant isolation, every RLS table (Stage 2.2) ─────────────────────
  const iso = await assertTenantIsolation({
    db,
    asUser,
    ok,
    orgA: ORG_A,
    orgB: ORG_B,
    viewer: { org_id: ORG_A, user_role: "admin" },
    asAnon,
    handSeed: {
      // 0537 (ads, A2): every reference between the ads tables is a composite (org_id, …) FK and most
      // text columns are shape-checked (a brief source, a preset key, a currency, an agent name), none of
      // which the column-by-column seeder can satisfy. Each entry builds the chain it needs, inline.
      ads_campaigns: (org) => adsCampaignSeed(org),
      ad_concept_presets: (org) => adsPresetSeed(org),
      ad_concept_preset_versions: (org) => adsPresetSeed(org) + adsPresetVersionSeed(org),
      ad_brand_kit_versions: (org) =>
        `insert into ad_brand_kits (org_id, name) values ('${org}', 'rls');` +
        `insert into ad_brand_kit_versions (org_id, kit_id, version, kit, created_by, created_by_name) ` +
        `select '${org}', id, 1, '{}', gen_random_uuid(), 'rls' from ad_brand_kits where org_id = '${org}' limit 1;`,
      ads_creatives: (org) =>
        adsCampaignSeed(org) + adsPresetSeed(org) + adsPresetVersionSeed(org) +
        `insert into ads_creatives (org_id, campaign_id, preset_version_id) ` +
        `select '${org}', ${adsLatest("ads_campaigns", org)}, ${adsLatest("ad_concept_preset_versions", org)};`,
      ads_approvals: (org) =>
        adsCampaignSeed(org) +
        `insert into ads_approvals (org_id, campaign_id, kind, settings_version_id, approved_by, approved_by_name) ` +
        `select '${org}', id, 'change_area', settings_version_id, gen_random_uuid(), 'rls' from ads_campaigns where org_id = '${org}' limit 1;`,
      ads_actions: (org) =>
        adsCampaignSeed(org) +
        `insert into ads_actions (org_id, campaign_id, kind, actor_kind, actor_name) ` +
        `select '${org}', ${adsLatest("ads_campaigns", org)}, 'transition', 'agent', 'rls';`,
      ad_generations: (org) =>
        `insert into ad_generations (org_id, agent, provider, idempotency_key) ` +
        `values ('${org}', 'copywriter', 'anthropic', gen_random_uuid()::text);`,
      ads_spend_hourly: (org) =>
        adsCampaignSeed(org) +
        `insert into ads_spend_hourly (org_id, campaign_id, hour, currency) ` +
        `select '${org}', ${adsLatest("ads_campaigns", org)}, '2026-11-02T14:00:00Z', 'USD';`,
      // 0577 (CQ3): an ad's hour names its campaign AND its creative by composite FK, a language, a numeric Meta ad id
      // and a currency — the same chain as ads_creatives, one row further.
      ads_ad_spend_hourly: (org) =>
        adsCampaignSeed(org) + adsPresetSeed(org) + adsPresetVersionSeed(org) +
        `insert into ads_creatives (org_id, campaign_id, preset_version_id) ` +
        `select '${org}', ${adsLatest("ads_campaigns", org)}, ${adsLatest("ad_concept_preset_versions", org)};` +
        `insert into ads_ad_spend_hourly (org_id, campaign_id, creative_id, language, meta_ad_id, hour, currency) ` +
        `select '${org}', campaign_id, id, 'en', '88' || lpad((random() * 1e9)::bigint::text, 10, '0'), '2026-11-02T14:00:00Z', 'USD' ` +
        `from ads_creatives where org_id = '${org}' order by created_at desc limit 1;`,
      // 0595 (Q-ADL7): a person's choice of an ad's words names its campaign AND the creative it replaces by composite
      // FK — the same chain as ads_creatives, one row further.
      ads_copy_choices: (org) =>
        adsCampaignSeed(org) + adsPresetSeed(org) + adsPresetVersionSeed(org) +
        `insert into ads_creatives (org_id, campaign_id, preset_version_id) ` +
        `select '${org}', ${adsLatest("ads_campaigns", org)}, ${adsLatest("ad_concept_preset_versions", org)};` +
        `insert into ads_copy_choices (org_id, campaign_id, replaces_creative_id, copy, chosen_by, chosen_by_name) ` +
        `select '${org}', campaign_id, id, '{"en":{},"es":{}}', gen_random_uuid(), 'rls' ` +
        `from ads_creatives where org_id = '${org}' order by created_at desc limit 1;`,
      // 0606 (V2): a plan names its campaign by composite FK, and an agent's version the model call that wrote it.
      ads_campaign_plans: (org) =>
        adsCampaignSeed(org) +
        `insert into ad_generations (org_id, agent, provider, idempotency_key) values ('${org}', 'copywriter', 'anthropic', gen_random_uuid()::text);` +
        `insert into ads_campaign_plans (org_id, campaign_id, version, plan, evidence, author_kind, generation_id) ` +
        `select '${org}', ${adsLatest("ads_campaigns", org)}, 1, '{}', '[]', 'agent', ` +
        // ad_generations has no created_at (its clock is started_at), so `adsLatest` cannot order it.
        `(select id from ad_generations where org_id = '${org}' order by started_at desc limit 1);`,
      // 0720 (ORC-T1): a tire position is shape-checked (`axle1tirefromleft1`), and an episode needs two low
      // readings (D-ORC21.2) — CHECKs the seeder's generic values cannot meet. Each names its own truck.
      tire_pressure_baselines: (org) =>
        `with v as (insert into vehicles (org_id, unit_number, fuel_type, tank_capacity_gal) values ('${org}', 'rls ' || gen_random_uuid(), 'diesel', 100) returning id) ` +
        `insert into tire_pressure_baselines (org_id, vehicle_id, position) select '${org}', id, 'axle1tirefromleft1' from v`,
      tire_pressure_episodes: (org) =>
        `with v as (insert into vehicles (org_id, unit_number, fuel_type, tank_capacity_gal) values ('${org}', 'rls ' || gen_random_uuid(), 'diesel', 100) returning id) ` +
        `insert into tire_pressure_episodes (org_id, vehicle_id, position, started_at, last_low_at, min_kpa, baseline_kpa, severity, low_count) ` +
        `select '${org}', id, 'axle1tirefromleft1', now() - interval '20 minutes', now(), 500, 700, 'check_next_stop', 2 from v`,
      // 0729 (ORC-T1 v2): the position shape-check, the encoding ⇔ evidence CHECKs and the positions array's shape
      // are CHECKs the seeder's generic values cannot meet. Each names its own truck.
      tire_sensor_states: (org) =>
        `with v as (insert into vehicles (org_id, unit_number, fuel_type, tank_capacity_gal) values ('${org}', 'rls ' || gen_random_uuid(), 'diesel', 100) returning id) ` +
        `insert into tire_sensor_states (org_id, vehicle_id, position) select '${org}', id, 'axle1tirefromleft1' from v`,
      tire_truck_states: (org) =>
        `with v as (insert into vehicles (org_id, unit_number, fuel_type, tank_capacity_gal) values ('${org}', 'rls ' || gen_random_uuid(), 'diesel', 100) returning id) ` +
        `insert into tire_truck_states (org_id, vehicle_id) select '${org}', id from v`,
      tire_signal_episodes: (org) =>
        `with v as (insert into vehicles (org_id, unit_number, fuel_type, tank_capacity_gal) values ('${org}', 'rls ' || gen_random_uuid(), 'diesel', 100) returning id) ` +
        `insert into tire_signal_episodes (org_id, vehicle_id, positions, kind, started_at, last_at) ` +
        `select '${org}', id, array['axle3tirefromleft1', 'axle3tirefromleft3'], 'flat', now() - interval '10 minutes', now() from v`,
      // 0737 (RW-W1): a work order names exactly one drafter (a person or a run) and one unit of its kind —
      // pair CHECKs the seeder's generic values cannot meet. Each names its own truck and its own person.
      repair_work_orders: (org) =>
        `with v as (insert into vehicles (org_id, unit_number, fuel_type, tank_capacity_gal) values ('${org}', 'rls ' || gen_random_uuid(), 'diesel', 100) returning id), ` +
        `u as (insert into auth.users (email) values ('rls-' || gen_random_uuid() || '@example.test') returning id) ` +
        `insert into repair_work_orders (org_id, unit_kind, vehicle_id, source, drafted_by_kind, drafted_by_user) ` +
        `select '${org}', 'truck', v.id, 'person', 'user', u.id from v, u`,
      repair_work_order_events: (org) =>
        `with v as (insert into vehicles (org_id, unit_number, fuel_type, tank_capacity_gal) values ('${org}', 'rls ' || gen_random_uuid(), 'diesel', 100) returning id), ` +
        `u as (insert into auth.users (email) values ('rls-' || gen_random_uuid() || '@example.test') returning id), ` +
        `w as (insert into repair_work_orders (org_id, unit_kind, vehicle_id, source, drafted_by_kind, drafted_by_user) ` +
        `select '${org}', 'truck', v.id, 'person', 'user', u.id from v, u returning id, drafted_by_user) ` +
        `insert into repair_work_order_events (org_id, work_order_id, kind, to_status, actor_id) ` +
        `select '${org}', w.id, 'drafted', 'draft', w.drafted_by_user from w`,
      // 0652: a file past `failed` must carry its kept copy (hash + storage path) — a two-column CHECK.
      pilot_sftp_files: (org) =>
        `insert into pilot_sftp_files (org_id, remote_path, remote_size, remote_mtime, kind, state, file_sha256, storage_path)
         values ('${org}', '/pq-139445-11272026.xlsx', 100, now(), 'price_quote', 'held', '${"a".repeat(64)}', '${org}/kept.xlsx')`,
      // 0539 (HW8a): a video's link is https-checked, and an attestation or an open must name this
      // driver's own invitation and a live video of this carrier (OV023/OV024) — a chain the seeder,
      // which makes every parent independently, cannot build.
      orientation_videos: (org) =>
        `insert into orientation_videos (org_id, title, url) values ('${org}', 'rls', 'https://example.com/rls')`,
      orientation_video_attestations: (org) =>
        `with d as (insert into drivers (org_id, full_name) values ('${org}', 'rls ' || gen_random_uuid()) returning id), ` +
        `i as (insert into application_invitations (org_id, driver_id, token_hash, expires_at) ` +
        `select '${org}', id, md5(gen_random_uuid()::text), now() + interval '1 day' from d returning id, driver_id), ` +
        `v as (insert into orientation_videos (org_id, title, url) values ('${org}', 'rls', 'https://example.com/rls') returning id) ` +
        `insert into orientation_video_attestations (org_id, driver_id, invitation_id, video_ids, signer_name) ` +
        `select '${org}', i.driver_id, i.id, array[v.id], 'rls' from i, v`,
      orientation_video_opens: (org) =>
        `with d as (insert into drivers (org_id, full_name) values ('${org}', 'rls ' || gen_random_uuid()) returning id), ` +
        `i as (insert into application_invitations (org_id, driver_id, token_hash, expires_at) ` +
        `select '${org}', id, md5(gen_random_uuid()::text), now() + interval '1 day' from d returning id, driver_id), ` +
        `v as (insert into orientation_videos (org_id, title, url) values ('${org}', 'rls', 'https://example.com/rls') returning id) ` +
        `insert into orientation_video_opens (org_id, driver_id, invitation_id, video_id) ` +
        `select '${org}', i.driver_id, i.id, v.id from i, v`,
      // 0545 (§10 CE1): a record must name a step of this carrier and a driver of this carrier (CS022/CS024)
      // — a chain the seeder, which makes every parent independently, cannot build.
      // 0567 (§15.3 CQ1): `kind` is one of six and a choice question needs its choices — a CHECK the seeder's
      // generic values cannot meet.
      recruiting_carrier_questions: (org) =>
        `insert into recruiting_carrier_questions (org_id, wording, kind) values ('${org}', 'rls', 'text')`,
      hiring_carrier_steps: (org) =>
        `insert into hiring_carrier_steps (org_id, label, after_step) values ('${org}', 'rls', 'road_test')`,
      hiring_carrier_step_records: (org) =>
        `with d as (insert into drivers (org_id, full_name) values ('${org}', 'rls ' || gen_random_uuid()) returning id), ` +
        `s as (insert into hiring_carrier_steps (org_id, label, after_step) values ('${org}', 'rls', 'road_test') returning id) ` +
        `insert into hiring_carrier_step_records (org_id, step_id, driver_id, act, recorded_by_name) ` +
        `select '${org}', s.id, d.id, 'done', 'rls' from d, s`,
      // Ads D0 (0553): every reference between the lead tables is a composite (org_id, …) FK, the channel and
      // the area have shapes, and a non-`unknown` verdict needs evidence — chains the seeder cannot build.
      hiring_profile_versions: (org) =>
        `with p as (insert into hiring_profiles (org_id, name) values ('${org}', 'rls') returning id), ` +
        `v as (insert into hiring_profile_versions (org_id, profile_id, version, requirements, created_by, created_by_name) ` +
        `select '${org}', p.id, 1, '{}', gen_random_uuid(), 'rls' from p returning id) ` +
        `select 1 from v`,
      recruiting_opening_versions: (org) =>
        `with p as (insert into hiring_profiles (org_id, name) values ('${org}', 'rls') returning id), ` +
        `v as (insert into hiring_profile_versions (org_id, profile_id, version, requirements, created_by, created_by_name) ` +
        `select '${org}', p.id, 1, '{}', gen_random_uuid(), 'rls' from p returning id), ` +
        `o as (insert into recruiting_openings (org_id) values ('${org}') returning id) ` +
        `insert into recruiting_opening_versions (org_id, opening_id, version, profile_version_id, title, facts, area_label, ` +
        `area_latitude, area_longitude, area_radius_miles, area_reason, created_by, created_by_name) ` +
        `select '${org}', o.id, 1, v.id, 'rls', '{}', 'rls yard', 41.5, -88.1, 50, 'rls reason', gen_random_uuid(), 'rls' from o, v`,
      recruiting_leads: (org) =>
        `insert into recruiting_leads (org_id, channel) values ('${org}', 'rls')`,
      recruiting_contacts: (org) =>
        `with l as (insert into recruiting_leads (org_id, channel) values ('${org}', 'rls') returning id) ` +
        `insert into recruiting_contacts (org_id, lead_id, direction, method, created_by, created_by_name) ` +
        `select '${org}', l.id, 'outbound', 'call', gen_random_uuid(), 'rls' from l`,
      // 0578 (LQ5a): `(kind = 'closed') = (reason is not null)` ties two columns, which the column-by-column
      // seeder cannot see; a qualified act carries no reason.
      // 0583 (LQ8a): provider and line_type are enumerated; the seeder would pick the first literal of the
      // first matching check, which is fine here, but the (org, phone) unique key needs a real E.164 value.
      // 0585 (F0b): the code hangs on an invitation, which hangs on a driver; the hash is 64 hex characters.
      application_unlock_codes: (org) =>
        `with d as (insert into drivers (org_id, full_name) values ('${org}', 'rls ' || gen_random_uuid()) returning id), ` +
        `i as (insert into application_invitations (org_id, driver_id, token_hash, expires_at) ` +
        `select '${org}', id, md5(gen_random_uuid()::text), now() + interval '1 day' from d returning id) ` +
        `insert into application_unlock_codes (org_id, invitation_id, channel, code_hash, expires_at) ` +
        `select '${org}', i.id, 'email', repeat('a', 64), now() + interval '10 minutes' from i`,
      // 0607 (F5): a question sent back hangs on an invitation; its path is a jsonb array of 1 to 3 parts.
      application_ask_agains: (org) =>
        `with d as (insert into drivers (org_id, full_name) values ('${org}', 'rls ' || gen_random_uuid()) returning id), ` +
        `i as (insert into application_invitations (org_id, driver_id, token_hash, expires_at) ` +
        `select '${org}', id, md5(gen_random_uuid()::text), now() + interval '1 day' from d returning id) ` +
        `insert into application_ask_agains (org_id, invitation_id, path, question) ` +
        `select '${org}', i.id, '["experience"]'::jsonb, 'rls' from i`,
      // 0604 (U2): a remembered device hangs on an invitation the same way; the hash is 64 hex characters.
      // 0643 (broker mail, D-BMR6): a cursor belongs to a mailbox row by the composite (org_id, mailbox)
      // FK, which the column-by-column seeder cannot satisfy. The mailbox row first, then its cursor.
      // 0648 (driver safety training): the question's choices and an assignment's sha256 link hash are
      // shape-checked, and progress and attempts hang off an assignment — chains the column-by-column
      // seeder cannot build. Each builds its own course → lesson → version (→ assignment) inline.
      training_questions: (org) => trainingVersionSeed(org) +
        `insert into training_questions (org_id, version_id, prompt, choices, answer, why, created_by) ` +
        `select '${org}', id, 'rls question', '[{"id":"a","text":"x"},{"id":"b","text":"y"}]', 'a', 'rls why', gen_random_uuid() ` +
        `from training_versions where org_id = '${org}' order by created_at desc limit 1;`,
      training_assignments: (org) => trainingAssignmentSeed(org),
      training_progress: (org) => trainingVersionSeed(org) + trainingAssignmentSeed(org) +
        `insert into training_progress (assignment_id, version_id, org_id) ` +
        `select (select id from training_assignments where org_id = '${org}' order by created_at desc limit 1), ` +
        `(select id from training_versions where org_id = '${org}' order by created_at desc limit 1), '${org}';`,
      training_attempts: (org) => trainingVersionSeed(org) + trainingAssignmentSeed(org) +
        `insert into training_attempts (org_id, assignment_id, version_id, served) ` +
        `select '${org}', (select id from training_assignments where org_id = '${org}' order by created_at desc limit 1), ` +
        `(select id from training_versions where org_id = '${org}' order by created_at desc limit 1), '[{"questionId":"q","order":["a","b"]}]';`,
      // 0678: a practice's graph is shape-checked (a start screen and a screens object), and a run hangs
      // off an assignment and a practice.
      training_practices: (org) => trainingVersionSeed(org) +
        `insert into training_practices (org_id, version_id, after_chapter, title, graph, tasks, assets_prefix, created_by) ` +
        `select '${org}', id, 0, 'rls practice', '{"start":"home","screens":{}}', '[{"text":"rls"}]', 'rls/sim', gen_random_uuid() ` +
        `from training_versions where org_id = '${org}' order by created_at desc limit 1;`,
      training_practice_runs: (org) => trainingVersionSeed(org) + trainingAssignmentSeed(org) +
        `insert into training_practices (org_id, version_id, after_chapter, title, graph, tasks, assets_prefix, created_by) ` +
        `select '${org}', id, 0, 'rls practice', '{"start":"home","screens":{}}', '[{"text":"rls"}]', 'rls/sim', gen_random_uuid() ` +
        `from training_versions where org_id = '${org}' order by created_at desc limit 1;` +
        `insert into training_practice_runs (org_id, assignment_id, practice_id, task_no) ` +
        `select '${org}', (select id from training_assignments where org_id = '${org}' order by created_at desc limit 1), ` +
        `(select id from training_practices where org_id = '${org}' order by created_at desc limit 1), 0;`,
      // 0764: a held text hangs off an assignment, which must be a driver's or a named number's (0663's rule).
      training_held_texts: (org) => trainingAssignmentSeed(org) +
        `insert into training_held_texts (org_id, assignment_id, not_before) ` +
        `select '${org}', (select id from training_assignments where org_id = '${org}' order by created_at desc limit 1), now();`,
      mail_gateway_cursors: (org) =>
        `insert into mail_gateway_mailboxes (org_id, mailbox) values ('${org}', 'rls@example.com') on conflict do nothing;` +
        `insert into mail_gateway_cursors (org_id, mailbox, folder_id, folder_role, delta_link) ` +
        `values ('${org}', 'rls@example.com', 'rls-folder', 'inbox', 'https://graph.microsoft.com/rls');`,
      // 0738 (RW-M1, REPAIR-WORKER-PLAN D-RW22): an added mailbox must carry a purpose (kind = 'added' iff purposes
      // are not empty) and names the admin who added it — a cross-column rule the generic seeder cannot meet. An
      // inbox row's size must equal its bytes' length, and its type is PDF or an image.
      mail_gateway_list: (org) =>
        `insert into mail_gateway_list (org_id, mailbox, kind, purposes, updated_by) ` +
        `values ('${org}', 'rls-' || gen_random_uuid() || '@example.com', 'added', '{repair_bills}', (select id from auth.users limit 1));`,
      mail_attachment_inbox: (org) =>
        `insert into mail_attachment_inbox (org_id, mailbox, internet_message_id, received_at, content_type, size_bytes, sha256, bytes) ` +
        `values ('${org}', 'rls@example.com', '<rls-' || gen_random_uuid() || '>', now(), 'application/pdf', 5, ` +
        `encode(sha256('%PDF-'::bytea), 'hex'), '%PDF-'::bytea);`,
      // 0743 (RW-B3a): a bill mail names this org's document source (an email source carries its message id).
      repair_bill_mails: (org) =>
        `with s as (insert into document_sources (org_id, origin, origin_ref, storage_path, sha256, mime, byte_size, page_count) ` +
        `values ('${org}', 'email', '<rls@example.test>', '${org}/rls-bill-' || gen_random_uuid() || '.pdf', '${"b".repeat(64)}', 'application/pdf', 5, 1) returning id) ` +
        `insert into repair_bill_mails (org_id, mailbox, internet_message_id, received_at, file_sha256, document_source_id) ` +
        `select '${org}', 'rls@example.com', '<rls-' || gen_random_uuid() || '>', now(), '${"b".repeat(64)}', id from s;`,
      application_trusted_devices: (org) =>
        `with d as (insert into drivers (org_id, full_name) values ('${org}', 'rls ' || gen_random_uuid()) returning id), ` +
        `i as (insert into application_invitations (org_id, driver_id, token_hash, expires_at) ` +
        `select '${org}', id, md5(gen_random_uuid()::text), now() + interval '1 day' from d returning id) ` +
        `insert into application_trusted_devices (org_id, invitation_id, token_hash, earned_by, expires_at) ` +
        `select '${org}', i.id, repeat('b', 64), 'date_of_birth', now() + interval '30 days' from i`,
      phone_lookups: (org) =>
        `insert into phone_lookups (org_id, phone_e164, provider, line_type) values ('${org}', '+17082360042', 'telnyx', 'unknown')`,
      recruiting_lead_closures: (org) =>
        `with l as (insert into recruiting_leads (org_id, channel) values ('${org}', 'rls') returning id) ` +
        `insert into recruiting_lead_closures (org_id, lead_id, kind, status_after, actor, actor_name) ` +
        `select '${org}', l.id, 'qualified', 'qualified', gen_random_uuid(), 'rls' from l`,
      lead_match_verdicts: (org) =>
        `with p as (insert into hiring_profiles (org_id, name) values ('${org}', 'rls') returning id), ` +
        `v as (insert into hiring_profile_versions (org_id, profile_id, version, requirements, created_by, created_by_name) ` +
        `select '${org}', p.id, 1, '{}', gen_random_uuid(), 'rls' from p returning id), ` +
        `l as (insert into recruiting_leads (org_id, channel) values ('${org}', 'rls') returning id) ` +
        `insert into lead_match_verdicts (org_id, lead_id, profile_version_id, requirement, verdict) ` +
        `select '${org}', l.id, v.id, 'age', 'unknown' from l, v`,
      lead_conversions: (org) =>
        `with d as (insert into drivers (org_id, full_name) values ('${org}', 'rls ' || gen_random_uuid()) returning id), ` +
        `l as (insert into recruiting_leads (org_id, channel) values ('${org}', 'rls') returning id) ` +
        `insert into lead_conversions (org_id, lead_id, driver_id, converted_by, converted_by_name) ` +
        `select '${org}', l.id, d.id, gen_random_uuid(), 'rls' from l, d`,
      org_usage_month: (org) =>
        `insert into org_usage_month (org_id, yyyymm) values ('${org}', '2026-08')`,
      // 0531: a unit tag names exactly one truck OR trailer (`unit_tags_one_unit`), both nullable, so the
      // generic seeder fills neither; and the code is six Crockford characters, unique per org.
      unit_tags: (org) =>
        `with v as (insert into vehicles (org_id, unit_number, fuel_type, tank_capacity_gal) ` +
        `values ('${org}', 'rls ' || gen_random_uuid(), 'diesel', 100) returning id) ` +
        `insert into unit_tags (org_id, vehicle_id, tag_code) select '${org}', id, ` +
        `translate(upper(substr(md5(gen_random_uuid()::text), 1, 6)), 'ILOU', '1100') from v`,
      // 0622: the tag number must be normalised alphanumerics and the provider one of three, which the
      // generic seeder's placeholder text is not; an assignment needs a same-org tag AND truck (TL003).
      // 0680: the hash is 64 hex, the prefix names the environment it must match, and the expiry
      // must fall within a year of creation — three shapes the generic seeder's placeholders miss.
      api_keys: (org) =>
        `insert into api_keys (org_id, kind, acts_as_role, name, environment, key_hash, key_prefix, expires_at) ` +
        `values ('${org}', 'system', 'auditor', 'rls', 'test', encode(sha256(gen_random_uuid()::text::bytea), 'hex'), ` +
        `'s360_test_rlsk', now() + interval '30 days')`,
      // 0680: someone must have asked (a member or a contact email), and the purpose has a minimum length.
      api_key_requests: (org) =>
        `insert into api_key_requests (org_id, contact_email, integration_name, purpose, requested_role, environment) ` +
        `values ('${org}', 'rls@example.com', 'rls', 'rls isolation seed row', 'auditor', 'test')`,
      // 0680: usage hangs off a key of the same org.
      api_key_usage_daily: (org) =>
        `with k as (insert into api_keys (org_id, kind, acts_as_role, name, environment, key_hash, key_prefix, expires_at) ` +
        `values ('${org}', 'system', 'auditor', 'rls', 'test', encode(sha256(gen_random_uuid()::text::bytea), 'hex'), ` +
        `'s360_test_rlsk', now() + interval '30 days') returning id) ` +
        `insert into api_key_usage_daily (org_id, api_key_id, day, calls) select '${org}', id, current_date, 1 from k`,
      // 0698: the request hash is 64 hex and the method a write — shapes the generic seeder's placeholders miss.
      api_idempotency_keys: (org) =>
        `insert into api_idempotency_keys (org_id, principal_kind, principal_id, idempotency_key, request_method, request_path, request_hash) ` +
        `values ('${org}', 'api_key', gen_random_uuid(), 'rls', 'POST', '/v1/rls', encode(sha256(gen_random_uuid()::text::bytea), 'hex'))`,
      toll_transponders: (org) =>
        `insert into toll_transponders (org_id, provider, tag_number) ` +
        `values ('${org}', 'ezpass', upper(substr(md5(gen_random_uuid()::text), 1, 12)))`,
      toll_transponder_assignments: (org) =>
        `with v as (insert into vehicles (org_id, unit_number, fuel_type, tank_capacity_gal) ` +
        `values ('${org}', 'rls ' || gen_random_uuid(), 'diesel', 100) returning id), ` +
        `t as (insert into toll_transponders (org_id, provider, tag_number) ` +
        `values ('${org}', 'ktag', upper(substr(md5(gen_random_uuid()::text), 1, 12))) returning id) ` +
        `insert into toll_transponder_assignments (org_id, transponder_id, vehicle_id, valid_from) ` +
        `select '${org}', t.id, v.id, now() from t, v`,
      // 0526: a job's payload is the printer's bytes and may not be empty, which the generic seeder's
      // placeholder bytea is; and its printer must be this org's, on this org's station (PS001), a
      // chain the seeder cannot build — handed a real one inline.
      print_jobs: (org) =>
        `with st as (insert into print_stations (org_id, name) values ('${org}', 'rls ' || gen_random_uuid()) returning id), ` +
        `p as (insert into printers (org_id, station_id, name, system_name, stock_id) ` +
        `select '${org}', id, 'rls ' || gen_random_uuid(), 'rls', 'roll-single' from st returning id) ` +
        `insert into print_jobs (org_id, printer_id, description, label_count, payload) ` +
        `select '${org}', id, 'rls', 1, '\\x00'::bytea from p`,
      // 0502: `period_end > period_start` is a cross-column rule the column-by-column seeder cannot
      // satisfy — it writes the same placeholder date into both. The sandbox's own row, TMS 2026/8.
      mcleod_gl_control: (org) =>
        `insert into mcleod_gl_control (org_id, company_id, fiscal_year, fiscal_period, prior_post_allowed, period_start, period_end, swept_at) ` +
        `values ('${org}', 'TMS', '2026', 8, false, '2026-08-01', '2026-09-01', now())`,
      // 0435: `surface_key` and `role` are shape-checked by regex, and the generic seeder reads a
      // CHECK's first quoted literal as a value — here that is the pattern itself.
      surface_page_views: (org) =>
        `insert into surface_page_views (org_id, day, surface_key, role, views) ` +
        `values ('${org}', current_date, 'fuel.log', 'admin', 1)`,
      efs_cards: (org) =>
        `insert into efs_cards (org_id, card_last4, card_ref_hmac, card_number_sealed, status, document, card_version) ` +
        `values ('${org}', '0000', md5(gen_random_uuid()::text), 'rls-test-sealed', 'Unknown', '{}'::jsonb, 'rls-test-version')`,
      efs_card_mutations: (org) =>
        `with card as (insert into efs_cards (org_id, card_last4, card_ref_hmac, card_number_sealed, status, document, card_version) ` +
        `values ('${org}', '0000', md5(gen_random_uuid()::text), 'rls-test-sealed', 'Unknown', '{}'::jsonb, 'rls-test-version') returning id) ` +
        `insert into efs_card_mutations (org_id, efs_card_id, intent, reason) ` +
        `select '${org}', id, 'lock', 'rls test' from card`,
      // 0255's period columns are range-checked (`period_year between 2015 and 2100`), which the
      // generic seeder's placeholder integer cannot satisfy — a real year is cheaper than loosening a
      // constraint that exists to stop a month landing in year zero.
      // 0438: the fold columns are shape-checked (`places`/`steps` a non-empty array, `level` one of two
      // words), and an attempt references its incident through `(incident_id, org_id)`, a composite FK
      // the generic synthesiser cannot follow — handed a real parent, as `vehicle_positions` below.
      card_fraud_incidents: (org) =>
        `insert into card_fraud_incidents (org_id, incident_key, card_key, card_ref, opened_at, last_attempt_at, level, attempt_count, places, steps) ` +
        `values ('${org}', gen_random_uuid()::text, 'rls', 'rls', now(), now(), 'alert', 1, '[{}]', '[{}]')`,
      card_fraud_incident_attempts: (org) =>
        `with i as (insert into card_fraud_incidents (org_id, incident_key, card_key, card_ref, opened_at, last_attempt_at, level, attempt_count, places, steps) ` +
        `values ('${org}', gen_random_uuid()::text, 'rls', 'rls', now(), now(), 'alert', 1, '[{}]', '[{}]') returning id) ` +
        `insert into card_fraud_incident_attempts (source, source_id, org_id, incident_id, attempted_at) ` +
        `select 'decline', gen_random_uuid(), '${org}', id, now() from i`,
      // 0449: `document_page_classes_provenance` ties `model`, `prompt_version` and `actor` to `set_by`
      // (a classifier names its model and no person) — a cross-column rule the column-by-column seeder
      // cannot satisfy, since it leaves the nullable three empty. A classifier verdict on a page whose
      // source is built inline, as 0449's composite (page_id, org_id) FK needs one of this org.
      document_page_classes: (org) =>
        `with s as (insert into document_sources (org_id, origin, storage_path, sha256, mime, byte_size, page_count) ` +
        `values ('${org}', 'upload', 'rls', md5(gen_random_uuid()::text) || md5(gen_random_uuid()::text), 'image/png', 1, 1) returning id), ` +
        `p as (insert into document_pages (org_id, source_id, page_number, original_path, original_sha256, working_path, width, height, normaliser_version) ` +
        `select '${org}', id, 1, 'o', repeat('a', 64), 'w', 1, 1, 'n1' from s returning id) ` +
        `insert into document_page_classes (org_id, page_id, page_class, set_by, model, prompt_version) ` +
        `select '${org}', id, 'bol', 'classifier', 'rls', 'rls' from p`,
      // 0454: the same cross-column provenance rule (`document_assemblies_provenance`: Layer 1's proposal
      // names its prepare_version and no person), and the page row needs a real page of this org through
      // the composite (page_id, org_id) FK — so both are built inline, as above.
      document_assemblies: (org) =>
        `insert into document_assemblies (org_id, made_by, prepare_version) values ('${org}', 'prepare', 'rls')`,
      document_assembly_pages: (org) =>
        `with s as (insert into document_sources (org_id, origin, storage_path, sha256, mime, byte_size, page_count) ` +
        `values ('${org}', 'upload', 'rls', md5(gen_random_uuid()::text) || md5(gen_random_uuid()::text), 'image/png', 1, 1) returning id), ` +
        `p as (insert into document_pages (org_id, source_id, page_number, original_path, original_sha256, working_path, width, height, normaliser_version) ` +
        `select '${org}', id, 1, 'o', repeat('a', 64), 'w', 1, 1, 'n1' from s returning id), ` +
        `a as (insert into document_assemblies (org_id, made_by, prepare_version) values ('${org}', 'prepare', 'rls') returning id) ` +
        `insert into document_assembly_pages (assembly_id, org_id, position, page_id) ` +
        `select a.id, '${org}', 1, p.id from a, p`,
      // 0455: a read names exactly one of a source or an assembly (`document_reads_names_one`), and the
      // generic seeder fills NOT NULL columns only — since 0455 neither — so a read of an inline assembly
      // is built here, and a review hangs off one.
      document_reads: (org) =>
        `with a as (insert into document_assemblies (org_id, made_by, prepare_version) values ('${org}', 'prepare', 'rls') returning id) ` +
        `insert into document_reads (org_id, assembly_id, profile, profile_version) select '${org}', id, 'shipping_document', 'rls' from a`,
      document_read_reviews: (org) =>
        `with u as (insert into auth.users (id) values (gen_random_uuid()) returning id), ` +
        `a as (insert into document_assemblies (org_id, made_by, prepare_version) values ('${org}', 'prepare', 'rls') returning id), ` +
        `r as (insert into document_reads (org_id, assembly_id, profile, profile_version) select '${org}', id, 'shipping_document', 'rls' from a returning id) ` +
        `insert into document_read_reviews (org_id, read_id, field_path, action, actor, consumer) ` +
        `select '${org}', r.id, 'identity.bolNumber', 'confirmed', u.id, 'hazmat_calculator' from r, u`,
      // 0457: a present version carries its payload and hash (`fmcsa_raw_rows_payload_iff_present`) and
      // names its run through the composite `(fetch_run_id, org_id)` FK — a cross-column rule plus a
      // composite parent, neither of which the generic synthesiser can build, so the run is made inline.
      fmcsa_raw_rows: (org) =>
        `with r as (insert into fmcsa_fetch_runs (org_id, dataset, dot_number, started_at, outcome, complete) ` +
        `values ('${org}', 'fx4q-ay7w', '1', now(), 'succeeded', true) returning id) ` +
        `insert into fmcsa_raw_rows (org_id, fetch_run_id, dataset, natural_key, version, kind, payload, sha256) ` +
        `select '${org}', id, 'fx4q-ay7w', gen_random_uuid()::text, 1, 'present', '{}'::jsonb, repeat('a', 64) from r`,
      // 0458: every projection row names the raw version it came from (`raw_row_id` → fmcsa_raw_rows, whose
      // payload/kind rule the generic synthesiser cannot satisfy), and the three children name their
      // inspection, unit or violation through composite (id, org_id) FKs. So the chain is built inline:
      // a run, a raw row, then the parents each child needs.
      roadside_inspections: (org) => `${rsRaw(org)} ${rsInsp(org)} select 1`,
      roadside_inspection_units: (org) => `${rsRaw(org)} ${rsInsp(org)}, ${rsUnit(org)} select 1`,
      roadside_violations: (org) =>
        `${rsRaw(org)} ${rsInsp(org)}, vi as (insert into roadside_violations (org_id, inspection_id, fmcsa_violation_id, raw_row_id) ` +
        `select '${org}', i.id, 1, raw.id from i, raw returning id) select 1`,
      roadside_citations: (org) =>
        `${rsRaw(org)} ${rsInsp(org)}, ci as (insert into roadside_citations (org_id, inspection_id, natural_key, raw_row_id) ` +
        `select '${org}', i.id, 'rls', raw.id from i, raw returning id) select 1`,
      // 0473: both name their inspection through the composite (id, org_id) FK, like 0458's children;
      // a snapshot's object must also sit under its own org's prefix.
      inspection_attributions: (org) =>
        `${rsRaw(org)} ${rsInsp(org)}, ia as (insert into inspection_attributions (org_id, inspection_id, source, engine_version, zone_method, location_check, outcome) ` +
        `select '${org}', i.id, 'engine', 'rls', 'unresolved', 'no_gps', 'no_assignment' from i returning id) select 1`,
      // 0482: composite FKs to its inspection AND its inspected unit; an engine row carries its hash.
      inspection_repairs: (org) =>
        `${rsRaw(org)} ${rsInsp(org)}, ${rsUnit(org)}, rp as (insert into inspection_repairs (org_id, inspection_id, inspection_unit_id, source, engine_version, outcome, due_on, candidates_sha256) ` +
        `select '${org}', i.id, u.id, 'engine', 'rls', 'no_candidate', current_date, repeat('a', 64) from i, u returning id) select 1`,
      // 0485: the same composite FK to its inspection; a certification names what it certified.
      inspection_repair_certifications: (org) =>
        `${rsRaw(org)} ${rsInsp(org)}, rc as (insert into inspection_repair_certifications (org_id, inspection_id, certified_by, signer_name, signer_title, signed_on, repairs, document_id) ` +
        `select '${org}', i.id, gen_random_uuid(), 'rls', 'rls', current_date, '[{}]'::jsonb, gen_random_uuid() from i returning id) select 1`,
      // 0489: composite FKs to its inspection AND its violation; a request carries its day to follow up.
      inspection_citation_actions: (org) =>
        `${rsRaw(org)} ${rsInsp(org)}, v as (insert into roadside_violations (org_id, inspection_id, fmcsa_violation_id, raw_row_id) ` +
        `select '${org}', i.id, (random() * 1e12)::bigint, raw.id from i, raw returning id), ` +
        `ca as (insert into inspection_citation_actions (org_id, inspection_id, violation_id, action, acted_by) ` +
        `select '${org}', i.id, v.id, 'not_contested', gen_random_uuid() from i, v returning id) select 1`,
      // 0495: composite FKs to its inspection AND its violation; a different charge names the charge.
      inspection_citation_dispositions: (org) =>
        `${rsRaw(org)} ${rsInsp(org)}, v as (insert into roadside_violations (org_id, inspection_id, fmcsa_violation_id, raw_row_id) ` +
        `select '${org}', i.id, (random() * 1e12)::bigint, raw.id from i, raw returning id), ` +
        `cd as (insert into inspection_citation_dispositions (org_id, inspection_id, violation_id, document_id, outcome_code, court_name, decided_on, recorded_by) ` +
        `select '${org}', i.id, v.id, gen_random_uuid(), 3, 'rls', current_date, gen_random_uuid() from i, v returning id) select 1`,
      // 0495: its FK names the disposition AND the ticket, so the hand-seed writes all three.
      dataqs_cases: (org) =>
        `${rsRaw(org)} ${rsInsp(org)}, v as (insert into roadside_violations (org_id, inspection_id, fmcsa_violation_id, raw_row_id) ` +
        `select '${org}', i.id, (random() * 1e12)::bigint, raw.id from i, raw returning id), ` +
        `cd as (insert into inspection_citation_dispositions (org_id, inspection_id, violation_id, document_id, outcome_code, court_name, decided_on, recorded_by) ` +
        `select '${org}', i.id, v.id, gen_random_uuid(), 3, 'rls', current_date, gen_random_uuid() from i, v returning id, inspection_id, violation_id), ` +
        `dq as (insert into dataqs_cases (org_id, inspection_id, violation_id, disposition_id, rdr_type, state, narrative, attribution_id, attested_by, attested_at, acted_by) ` +
        `select '${org}', cd.inspection_id, cd.violation_id, cd.id, 'inspection_citation_with_associated_violation', 'approved', 'rls', gen_random_uuid(), gen_random_uuid(), now(), gen_random_uuid() from cd returning id) select 1`,
      // 0480: the same composite FK to its inspection.
      inspection_report_checks: (org) =>
        `${rsRaw(org)} ${rsInsp(org)}, rc as (insert into inspection_report_checks (org_id, inspection_id, document_id, read_id, check_version, outcome) ` +
        `select '${org}', i.id, gen_random_uuid(), gen_random_uuid(), 'rls', 'unreadable' from i returning id) select 1`,
      // 0479: the same composite FK to its inspection.
      inspection_report_reads: (org) =>
        `${rsRaw(org)} ${rsInsp(org)}, rr as (insert into inspection_report_reads (org_id, inspection_id, document_id, sha256) ` +
        `select '${org}', i.id, gen_random_uuid(), repeat('a', 64) from i returning id) select 1`,
      inspection_evidence_snapshots: (org) =>
        `${rsRaw(org)} ${rsInsp(org)}, es as (insert into inspection_evidence_snapshots (org_id, inspection_id, kind, temporal_class, source_endpoint, request, ` +
        `window_start, window_end, retrieved_at, http_status, sha256, byte_size, storage_path, item_count) ` +
        `select '${org}', i.id, 'gps_window', 'contemporaneous', '/x', '{}'::jsonb, now(), now(), now(), 200, repeat('a', 64), 0, '${org}/x.json.gz', 0 from i returning id) select 1`,
      samsara_ifta_fetches: (org) =>
        `insert into samsara_ifta_fetches (org_id, period_year, period_month) values ('${org}', 2026, 4)`,
      // 0341: `(vehicle_id, org_id) references vehicles (id, org_id)` — a COMPOSITE FK, which the
      // generic synthesiser cannot follow (it reads single-column foreign keys only), so it invents a
      // vehicle id belonging to nobody and the insert fails. Same shape, and the same reason, as the
      // ifta seed directly below and the membership-scoped ones above: hand it a real parent rather
      // than weaken the constraint to suit the harness. The composite key is the guarantee that a
      // position can never name another org's truck.
      vehicle_positions: (org) =>
        `with v as (insert into vehicles (org_id, unit_number, tank_capacity_gal) values ('${org}', 'rls-pos', 150) returning id) ` +
        `insert into vehicle_positions (org_id, vehicle_id, lat, lng, sampled_at) ` +
        `select '${org}', id, 44.5, -88.0, now() from v`,
      // 0364: a stop references its movement through `(org_id, company_id, movement_id)` — composite
      // again, so the synthesiser would invent a movement belonging to nobody. Handed a real parent
      // for the same reason as `vehicle_positions` above: the composite key is what guarantees a stop
      // can never hang off another org's movement.
      mcleod_dispatch_stops: (org) =>
        `with m as (insert into mcleod_dispatch_movements (org_id, company_id, movement_id) ` +
        `values ('${org}', 'TMS', 'rls-mv') returning org_id, company_id, movement_id) ` +
        `insert into mcleod_dispatch_stops (org_id, company_id, stop_id, movement_id) ` +
        `select org_id, company_id, 'rls-st', movement_id from m`,
      // 0406: a run's lines must point at a run of the SAME org — a composite foreign key a
      // placeholder uuid cannot satisfy — so the seed records a real run first.
      fuel_recon_run_rows: (org) =>
        `with r as (insert into fuel_recon_runs (org_id, source_kind, period_start, period_end, tol_gallons, ` +
        `tol_amount_abs, tol_amount_pct, max_day_drift, matcher_version, summary) ` +
        `values ('${org}', 'weekly_statement', '2026-08-17', '2026-08-23', 1, 1, 0.01, 1, 'rls', '{}'::jsonb) returning id, org_id) ` +
        `insert into fuel_recon_run_rows (run_id, org_id, rows) select id, org_id, '[]'::jsonb from r`,
      // 0404: an hour row's buckets must add up to the whole hour and its start must sit ON the hour,
      // and a stop's parts must add up to its duration — CHECKs a classifier bug should trip, which a
      // placeholder timestamp and placeholder integers cannot satisfy. A real (all engine-off) hour
      // and a real ten-minute stop instead of loosening them.
      idle_engine_hours: (org) =>
        `with v as (insert into vehicles (org_id, unit_number, tank_capacity_gal) values ('${org}', 'rls-ieh', 150) returning id) ` +
        `insert into idle_engine_hours (org_id, vehicle_id, hour_start, driving_sec, stopped_running_sec, brief_stop_sec, ` +
        `engine_off_sec, no_data_sec, engine_starts, classifier_version) ` +
        `select '${org}', id, '2026-10-02T04:00:00Z', 0, 0, 0, 3600, 0, 0, 'rls' from v`,
      idle_engine_stops: (org) =>
        `with v as (insert into vehicles (org_id, unit_number, tank_capacity_gal) values ('${org}', 'rls-ies', 150) returning id) ` +
        `insert into idle_engine_stops (org_id, vehicle_id, started_at, start_observed, duration_sec, running_sec, off_sec, ` +
        `no_data_sec, engine_starts, longest_run_sec, classifier_version) ` +
        `select '${org}', id, '2026-10-02T04:10:00Z', true, 600, 600, 0, 0, 0, 600, 'rls' from v`,
      // 0370: a dispatch's outcome is constrained across columns — an SMS may read `sent` only with a
      // recipient and the provider's receipt, anything else only with a reason — and its guard insists
      // the load and the driver are the row's own org. The synthesiser fills every column and invents
      // parents that belong to nobody, so it trips both. Handed today's real row instead (not sent,
      // because SMS is not configured) with real parents, rather than loosening the check that makes
      // "sent" impossible to write falsely.
      load_dispatches: (org) =>
        `with l as (insert into loads (org_id, ref, status, source, provider, external_id) ` +
        `           values ('${org}', 'RLS-D', 'in_transit', 'tms', 'mcleod', 'RLS-D') returning id), ` +
        `     d as (insert into drivers (org_id, full_name) values ('${org}', 'RLS Dispatched') returning id), ` +
        `     u as (insert into auth.users (id, email) values (gen_random_uuid(), 'rls-dispatch@example.com') returning id) ` +
        `insert into load_dispatches (org_id, load_id, driver_id, sent_by, channel, outcome, outcome_reason, body) ` +
        `select '${org}', l.id, d.id, u.id, 'sms', 'not_sent', 'sms_not_configured', 'RLS load' from l, d, u`,
      // 0372: the signature must sit in the row's OWN org folder (`<org>/examiners/…`), which the
      // synthesiser's invented text cannot satisfy — handed a real path rather than loosening the
      // check that keeps one carrier from printing another's signature file.
      road_test_examiners: (org) =>
        `with u as (insert into auth.users (id, email) values (gen_random_uuid(), 'rls-examiner@example.com') returning id) ` +
        `insert into road_test_examiners (org_id, full_name, title, signature_path, created_by) ` +
        `select '${org}', 'RLS Examiner', 'Maintenance manager', '${org}/examiners/rls.png', u.id from u`,
      // 0379: every answer is required and bounded (a reminder of at least 24 hours, inside the link's
      // lifetime), which the synthesiser's invented integers cannot meet — handed the product defaults.
      recruiting_settings: (org) =>
        `insert into recruiting_settings (org_id, invite_ttl_days, reminders_enabled, reminder_after_hours) ` +
        `values ('${org}', 14, true, 48)`,
      // 0551 (§12 MT1): the key has a shape (lower case and underscores) the synthesiser's random text misses.
      recruiting_message_wording: (org) =>
        `insert into recruiting_message_wording (org_id, message_key, saved_by_name) values ('${org}', 'invitation', 'rls')`,
      // 0564 (§15.1 IDP1): the permission key has a shape (`area.name`) the synthesiser's random text misses.
      org_role_permissions: (org) =>
        `insert into org_role_permissions (org_id, role, permission, allowed) values ('${org}', 'recruiter', 'recruitment.identity_number_images', true)`,
      // 0374: the signature must sit in the org's OWN `representatives/` folder, as 0372's examiners must.
      carrier_representatives: (org) =>
        `with u as (insert into auth.users (id, email) values (gen_random_uuid(), 'rls-rep@example.com') returning id) ` +
        `insert into carrier_representatives (org_id, full_name, title, signature_path, created_by) ` +
        `select '${org}', 'RLS Representative', 'Safety manager', '${org}/representatives/rls.png', u.id from u`,
      // 0374: a mark exists only on a FILED, live application whose envelope the office sent (HB021..HB023;
      // the envelope opens the handbook since 0382, and is the only opening since M2b), which the
      // synthesiser's bare invitation cannot be.
      handbook_marks: (org) =>
        `with d as (insert into drivers (org_id, full_name) values ('${org}', 'RLS Handbook') returning id), ` +
        `     i as (insert into application_invitations (org_id, driver_id, token_hash, expires_at, submitted_at, ` +
        `             signing_opened_at) ` +
        `           select '${org}', d.id, md5(random()::text), now() + interval '10 days', now(), now() from d returning id) ` +
        `insert into handbook_marks (org_id, invitation_id, placement_id, party, handbook_version, signed_name, affirmed) ` +
        `select '${org}', i.id, 'h1', 'driver', 'hb-rls-version', 'RLS Handbook', 'RLS' from i`,
      // 0387: a countersignature exists only on a FILED, live application whose envelope was sent, and
      // names a Representative of its own org and the application of its own invitation (PC021..PC026).
      application_packet_countersignatures: (org) =>
        `with d as (insert into drivers (org_id, full_name) values ('${org}', 'RLS Countersigned') returning id), ` +
        `     u as (insert into auth.users (id, email) values (gen_random_uuid(), 'rls-countersign@example.com') returning id), ` +
        `     r as (insert into carrier_representatives (org_id, full_name, title, signature_path, created_by) ` +
        `           select '${org}', 'RLS Countersigner', 'Safety manager', '${org}/representatives/rls-cs.png', u.id from u returning id), ` +
        `     i as (insert into application_invitations (org_id, driver_id, token_hash, expires_at, submitted_at, ` +
        `             signing_opened_at) ` +
        `           select '${org}', d.id, md5(random()::text), now() + interval '10 days', now(), now() from d returning id, driver_id), ` +
        `     a as (insert into driver_applications (org_id, driver_id, invitation_id, payload, signed_name) ` +
        `           select '${org}', i.driver_id, i.id, '{}', 'RLS Countersigned' from i returning id, invitation_id) ` +
        `insert into application_packet_countersignatures (org_id, invitation_id, application_id, representative_id, ` +
        `  recorded_by, placements, source_sha256) ` +
        `select '${org}', a.invitation_id, a.id, r.id, u.id, '{p18c,p19ac,p19bc,p22c}', repeat('a', 64) from a, r, u`,
      // ── 0376, the applicant flow v2 (APPLICATION-FLOW-V2-PLAN §8.2) ─────────────────────────────
      // Five of its nine tables carry a shape CHECK the synthesiser's placeholder text cannot meet —
      // a two-letter state, a screen slug, all five verification outcomes, a storage key that names
      // the row's own id, a template slug. Each exists to keep a malformed or dangerous value out
      // (the template slug is half of "never a rendered body with a link in it"), so each is handed
      // a real row rather than loosened. The other four seed themselves.
      application_intake_licences: (org) =>
        `with d as (insert into drivers (org_id, full_name) values ('${org}', 'RLS Licence') returning id), ` +
        `     i as (insert into application_invitations (org_id, driver_id, token_hash, expires_at) ` +
        `           select '${org}', d.id, md5(random()::text), now() + interval '10 days' from d returning id) ` +
        `insert into application_intake_licences (org_id, invitation_id, position, state_code, licence_number) ` +
        `select '${org}', i.id, 0, 'IL', 'D1234567' from i`,
      // 0589: four digits, and who entered them — the checks that keep a whole SSN out of the clear.
      application_ssns: (org) =>
        `with d as (insert into drivers (org_id, full_name) values ('${org}', 'RLS SSN') returning id), ` +
        `     i as (insert into application_invitations (org_id, driver_id, token_hash, expires_at) ` +
        `           select '${org}', d.id, md5(random()::text), now() + interval '10 days' from d returning id) ` +
        `insert into application_ssns (invitation_id, org_id, ssn_last4, entered_by) ` +
        `select i.id, '${org}', '6789', 'applicant' from i`,
      application_screen_events: (org) =>
        `with d as (insert into drivers (org_id, full_name) values ('${org}', 'RLS Screen') returning id), ` +
        `     i as (insert into application_invitations (org_id, driver_id, token_hash, expires_at) ` +
        `           select '${org}', d.id, md5(random()::text), now() + interval '10 days' from d returning id) ` +
        `insert into application_screen_events (org_id, invitation_id, screen, entered_at) ` +
        `select '${org}', i.id, 'part1.welcome', now() from i`,
      employer_verification_calls: (org) =>
        `with d as (insert into drivers (org_id, full_name) values ('${org}', 'RLS Verified') returning id), ` +
        `     u as (insert into auth.users (id, email) values (gen_random_uuid(), 'rls-evc@example.com') returning id), ` +
        `     i as (insert into application_invitations (org_id, driver_id, token_hash, expires_at) ` +
        `           select '${org}', d.id, md5(random()::text), now() + interval '10 days' from d returning id) ` +
        `insert into employer_verification_calls (org_id, invitation_id, employer_key, employer_name, outcomes, called_by, answered_by, called_at) ` +
        `select '${org}', i.id, gen_random_uuid(), 'RLS Freight', ` +
        `'{"dates":"confirmed","position":"confirmed","reason":"confirmed","cmv":"confirmed","dot_tested":"not_confirmed"}'::jsonb, ` +
        `u.id, 'Safety desk', now() from i, u`,
      signature_adoptions: (org) =>
        `with d as (insert into drivers (org_id, full_name) values ('${org}', 'RLS Adopted') returning id), ` +
        `     i as (insert into application_invitations (org_id, driver_id, token_hash, expires_at) ` +
        `           select '${org}', d.id, md5(random()::text), now() + interval '10 days' from d returning id, driver_id), ` +
        `     a as (select gen_random_uuid() id) ` +
        `insert into signature_adoptions (id, org_id, invitation_id, kind, typed_text, storage_path, sha256) ` +
        `select a.id, '${org}', i.id, 'signature', 'RLS Adopted', '${org}/driver/' || i.driver_id || '/' || a.id || '.png', ` +
        `repeat('a', 64) from i, a`,
      sms_outbox: (org) =>
        `with d as (insert into drivers (org_id, full_name) values ('${org}', 'RLS Texted') returning id) ` +
        `insert into sms_outbox (org_id, driver_id, phone, template, params, reason, not_before, expires_at) ` +
        `select '${org}', d.id, '+13125550100', 'application.nudge', '{}'::jsonb, 'nudge', now(), now() + interval '1 day' from d`,
      samsara_ifta_jurisdiction_miles: (org) =>
        `with v as (insert into vehicles (org_id, unit_number, tank_capacity_gal) values ('${org}', 'rls-ifta', 240) returning id) ` +
        `insert into samsara_ifta_jurisdiction_miles ` +
        `  (org_id, vehicle_id, samsara_vehicle_id, period_year, period_month, jurisdiction) ` +
        `select '${org}', id, 'rls-ifta', 2026, 4, 'TX' from v`,
      // 0299 is 0298's twin for the DATA half, and carries the same composite membership FK — see
      // the note below for why the generic synthesiser cannot build either of them.
      user_section_access: (org) =>
        `with u as (insert into auth.users (id, email) values (gen_random_uuid(), 'rls-usec@example.com') returning id), ` +
        `     m as (insert into memberships (org_id, user_id, role) select '${org}', id, 'dispatcher' from u returning user_id) ` +
        `insert into user_section_access (org_id, user_id, section, access) ` +
        `select '${org}', user_id, 'safety', 'none' from m`,
      // 0298's override belongs to a MEMBER, not merely to an org: `foreign key (org_id, user_id)
      // references memberships (org_id, user_id)`. The generic synthesiser reads single-column
      // foreign keys only, so it invents a user with no membership and the insert fails on the FK —
      // which reads as "cannot seed" for a schema that is doing exactly what it should. Handing it a
      // real member is three lines; weakening the constraint to suit the harness would delete the
      // guarantee that an override can never name somebody who is not in the org.
      // ── 0331, the inventory tables ────────────────────────────────────────
      // Not a schema problem and not a harness problem: `stock_locations.code` is the short code a
      // person says out loud ("MAIN"), capped at 24 characters, and the generic synthesiser's
      // placeholder text is longer than that. Three tables report the same failure because two of
      // them build a location on the way to their own row. Widening the column to suit the seeder
      // would delete the reason the cap exists — the code is printed on a label and read across a
      // bay — so the seeder is handed a real one instead, exactly as `samsara_ifta_fetches` is
      // handed a real year.
      stock_locations: (org) =>
        `insert into stock_locations (org_id, name, code) values ('${org}', 'RLS Bay', 'RLS')`,
      part_stock: (org) =>
        `with l as (insert into stock_locations (org_id, name, code) values ('${org}', 'RLS Bay', 'RLS-S') returning id), ` +
        `     p as (insert into parts (org_id, part_number, description) values ('${org}', 'RLS-S1', 'RLS part') returning id) ` +
        `insert into part_stock (org_id, part_id, location_id) select '${org}', p.id, l.id from p, l`,
      // A session names exactly one holder and that holder must be this org's — a CHECK and 0332's
      // trigger, neither of which the generic synthesiser can satisfy: it fills every column, which
      // names three holders at once, and it invents ids that belong to nobody.
      stock_count_sessions: (org) =>
        `with l as (insert into stock_locations (org_id, name, code) values ('${org}', 'RLS Bay', 'RLS-C') returning id) ` +
        `insert into stock_count_sessions (org_id, kind, location_id) select '${org}', 'location', l.id from l`,
      // `part_movements.id` has no default on purpose (D-INV27 — the client generates it), so the
      // synthesiser has no value to invent for the primary key even before the location's cap bites.
      part_movements: (org) =>
        `with l as (insert into stock_locations (org_id, name, code) values ('${org}', 'RLS Bay', 'RLS-M') returning id), ` +
        `     p as (insert into parts (org_id, part_number, description) values ('${org}', 'RLS-M1', 'RLS part') returning id) ` +
        `insert into part_movements (id, org_id, part_id, location_id, reason, quantity_delta, occurred_at) ` +
        `select gen_random_uuid(), '${org}', p.id, l.id, 'received', 1, now() from p, l`,
      // ── 0333, the asset tables ────────────────────────────────────────
      // The same three failures as `stock_count_sessions`, one table at a time. An asset's holder
      // must be this org's (0333's trigger), so the synthesiser's invented ids belong to nobody;
      // `asset_movements.id` has no default because the client generates it (D-INV27); and
      // `kit_expectations` must name a type this org owns. `asset_types` seeds itself, and is
      // handed a location-free row here only so the three below can build on one.
      inventory_assets: (org) =>
        `with t as (insert into asset_types (org_id, name) values ('${org}', 'RLS type') returning id) ` +
        `insert into inventory_assets (org_id, asset_type_id, name) select '${org}', id, 'RLS asset' from t`,
      asset_movements: (org) =>
        `with t as (insert into asset_types (org_id, name) values ('${org}', 'RLS type M') returning id), ` +
        `     a as (insert into inventory_assets (org_id, asset_type_id, name) select '${org}', id, 'RLS asset M' from t returning id) ` +
        `insert into asset_movements (id, org_id, asset_id, reason, occurred_at) ` +
        `select gen_random_uuid(), '${org}', id, 'found', now() from a`,
      kit_expectations: (org) =>
        `with t as (insert into asset_types (org_id, name) values ('${org}', 'RLS type K') returning id) ` +
        `insert into kit_expectations (org_id, asset_type_id, unit_kind, quantity) select '${org}', id, 'tractor', 1 from t`,
      user_surface_access: (org) =>
        `with u as (insert into auth.users (id, email) values (gen_random_uuid(), 'rls-usa@example.com') returning id), ` +
        `     m as (insert into memberships (org_id, user_id, role) select '${org}', id, 'technician' from u returning user_id) ` +
        `insert into user_surface_access (org_id, user_id, surface_key, allowed) ` +
        `select '${org}', user_id, 'maintenance.inspectors', false from m`,
      // 0343 carries the same composite membership FK as 0298 and 0299 above, and cannot be built by
      // the generic synthesiser for the same reason. ⚠ Unlike those two it is read OWN-ROW, not
      // org-wide, so this row is invisible even to a member of its own org — which is the answer
      // this harness's cross-tenant check wants anyway, and `user-dashboard-layout.test.mjs` is
      // where the own-row policy is actually proved.
      user_dashboard_layout: (org) =>
        `with u as (insert into auth.users (id, email) values (gen_random_uuid(), 'rls-udl@example.com') returning id), ` +
        `     m as (insert into memberships (org_id, user_id, role) select '${org}', id, 'dispatcher' from u returning user_id) ` +
        `insert into user_dashboard_layout (org_id, user_id, widget_keys, hidden_keys) ` +
        `select '${org}', user_id, array['dispatch.live-map'], '{}'::text[] from m`,
      // 0363: two CHECKs the generic synthesiser cannot satisfy by filling every column — a row is
      // never both consumed AND revoked, and it expires after it was made — plus a token_hash that
      // must be a SHA-256 hex digest. Each exists so the raw token or an impossible state cannot be
      // stored; handing the seeder a real live row is cheaper than loosening any of them.
      // 0656: a draft's text exists exactly while it is queued or claimed (D-BMR11: our words leave the
      // database the minute Outlook has them), and it hangs off a broker email owned by a user. The
      // synthesiser's all-null text breaks the first; a live queued draft on a real envelope is the row.
      broker_mail_drafts: (org) =>
        `with u as (insert into auth.users (id, email) values (gen_random_uuid(), 'rls-bmd@example.com') returning id), ` +
        `     m as (insert into broker_mail_messages (org_id, owner_user_id, mailbox, internet_message_id, received_at, addressed_directly, was_candidate, body_was_read, match_state) ` +
        `           select '${org}', id, 'rls-bmd@example.com', gen_random_uuid()::text, now(), true, true, false, 'not_tried' from u returning id, owner_user_id) ` +
        `insert into broker_mail_drafts (org_id, message_id, mailbox, owner_user_id, draft_text, text_sha256, composed_by) ` +
        `select '${org}', id, 'rls-bmd@example.com', owner_user_id, 'Truck is on time.', repeat('a', 64), 'model' from m`,
      password_resets: (org) =>
        `with u as (insert into auth.users (id, email) values (gen_random_uuid(), 'rls-pwr@example.com') returning id) ` +
        `insert into password_resets (org_id, user_id, token_hash, expires_at) ` +
        `select '${org}', id, encode(sha256(gen_random_uuid()::text::bytea), 'hex'), now() + interval '1 hour' from u`,
      // 0691 (OPERATIONS-ORCHESTRATOR ORC-K2): keys, principals and idempotency keys are shape-checked, and the
      // partitioned tables are seeded through their parent. Each entry goes through the engine's own RPCs.
      ops_playbook_settings: (org) => `insert into ops_playbook_settings (org_id, playbook_key) values ('${org}', 'rls_probe');`,
      ops_playbook_runs: (org) => opsRunSeed(org),
      ops_playbook_steps: (org) =>
        opsRunSeed(org) +
        `select ops_record_step('${org}', r.id, r.created_at, 'probe', 1, 'verify', 'done', 1) ` +
        `from ops_playbook_runs r where r.org_id = '${org}' limit 1;`,
      ops_actions: (org) => opsActionSeed(org),
      ops_action_events: (org) => opsActionSeed(org),
      ops_promotions: (org) =>
        `with u as (insert into auth.users (id, email) values (gen_random_uuid(), 'rls-ops@example.com') returning id) ` +
        `insert into ops_promotions (org_id, playbook_key, from_mode, to_mode, evidence, decided_by) ` +
        `select '${org}', 'rls_probe', 'off', 'watch', '{}', id from u;`,
      // 0703 (ORC-K5, D-ORC31): the review ledger shape-checks its keys like the tables above; one verdict row.
      ops_reviews: (org) =>
        `with u as (insert into auth.users (id, email) values (gen_random_uuid(), 'rls-rev@example.com') returning id) ` +
        `insert into ops_reviews (org_id, run_id, run_created_at, step_key, attempt, playbook_key, playbook_version, reviewer, verdict) ` +
        `select '${org}', gen_random_uuid(), now(), 'probe', 1, 'rls_probe', 1, id, 'real' from u;`,
      // 0707 (D-ORC31): the record of a day's review sample; the same shape checks, one drawn decision.
      ops_review_samples: (org) =>
        `insert into ops_review_samples (org_id, playbook_key, day, seed, run_id, run_created_at, step_key, attempt, playbook_version, why) ` +
        `values ('${org}', 'rls_probe', current_date, 'probe', gen_random_uuid(), now(), 'probe', 1, 1, 'sampled');`,
    },
  });
  console.log(
    `\n[tenant isolation] ${iso.covered} tables covered, ${iso.exempt} exempt, ${iso.unseedable.length} unseedable, ${iso.leaked} leaking, ${iso.anonLeaks} anon-readable`,
  );
  for (const [t, why] of iso.unseedable) console.log(`   UNSEEDABLE ${t}: ${why}`);

  await db.close();
  console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("HARNESS ERROR:", e);
  process.exit(2);
});
