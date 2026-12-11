/**
 * Table-driven cross-tenant isolation coverage (audit 2026-08-09, Stage 2.2).
 *
 * WHY THIS EXISTS. The RLS matrix passed 209/209 with tenant isolation deliberately broken. Seeding
 * `using (true)` into ftxn_select, drivers_select or anomalies_select — every org's fuel data, driver
 * PII and anomalies world-readable — changed nothing: 209 passed, 0 failed, identical to baseline.
 * Four of six seeded policy regressions survived.
 *
 * The reason was narrow and boring: the matrix asserted cross-tenant reads on exactly ONE table
 * (`vehicles`). Everything else it checked about those tables was DRIVER-SCOPE narrowing, which is
 * enforced by independent RESTRICTIVE policies from 0083 and still holds when the permissive org
 * filter is thrown wide open. So the assertions kept passing while the tenant boundary was gone.
 *
 * Hand-written per-table assertions cannot fix that, because the failure mode is a table nobody
 * remembered to write one for. This module therefore DISCOVERS the tables from the live catalog at
 * run time and asserts every one of them, so a new table is covered the moment it is created and an
 * uncoverable one is reported rather than skipped.
 *
 * THE SHAPE OF THE ASSERTION. For each RLS table carrying an org_id: make sure at least one row
 * exists belonging to org B, then read it back as a user in org A and require zero rows. A vacuous
 * pass (no row to see) is the thing to avoid above all — an empty table trivially returns 0 and would
 * report as isolation it never tested — so a table this module cannot seed is a FAILURE, not a skip.
 */
import { partitionParentOf } from "../../../scripts/lib/partitions.mjs";

/** RLS tables that legitimately have no org_id. Each entry is a decision, not an oversight. */
const NO_ORG_COLUMN = {
  organizations: "the tenant row itself — scoped by `id = auth_org_id()`, asserted separately",
  notification_reads:
    "user-keyed read markers with no org_id column at all (0089); scoped by user_id. " +
    "That it CANNOT be org-scoped even in principle is itself a finding (audit §3.8) — " +
    "if an org_id is ever added here, delete this entry and let the loop cover it.",
  user_profiles:
    "a PERSON's display name, keyed by user_id with no org_id at all (0301, D-MEM1): one person, one " +
    "name, however many organisations they belong to. Service-role only — RLS on, zero policies — " +
    "and read through org_member_directory(), which scopes by the org's own memberships.",
  fuel_prices_posted: "global posted retail prices shared across organizations (0063)",
  fuel_stations: "global station registry facts shared across organizations (0058)",
  geocode_cache: "global station geocode cache shared across organizations (0018)",
  migration_markers: "service-only migration bookkeeping with no tenant data (0026)",
  platform_admins: "platform control-plane authority, service-role only (0070)",
  platform_alert_recipients: "who hears a platform alarm (release outcome), service-role only (0426)",
  platform_audit_log: "platform-wide control-plane audit trail, service-role only (0071)",
  platform_release_approvals: "the owner's console approval of a release, service-role only (0440)",
  platform_scheduler_leases: "which process runs each scheduler lane — platform infrastructure with no tenant, service-role only (0506)",
  platform_realtime_health: "whether Supabase Realtime delivers (probe rows) and which chat signals the database failed to send — platform telemetry with no tenant and no message text, service-role only (0515)",
  route_geometries: "global geographic route cache shared across organizations (0059)",
  vehicle_make_model_catalog:
    "global reference data — what a VIN body code, a VIN manufacturer code or a spelling names — " +
    "shared across organizations; RLS on, zero policies, read only by the vehicles trigger (0399, D-FL1)",
  weather_cache: "global weather cache shared across organizations, service-role only (0049)",
  ops_global_switch: "the one platform-wide orchestrator kill switch (ops.disabled) — stops every carrier's playbooks at once, so it has no tenant; one row, service-role only (0700, D-ORC11)",
  samsara_read_budget: "the Samsara read governor's token bucket per Samsara account (token digest) × tier, service-role only through two functions — the budget is the Samsara account's, not a tenant's (0708, Q-ORC20)",
  overture_releases: "which Overture open-data release is loading, current and previous — the same for every carrier; service-role only (0739, RW-S1a)",
  overture_places: "Overture's US truck repair, tow and tire places, open data shared across organizations; service-role only (0739, RW-S1a)",
  overture_localities: "Overture's US locality points (city centres), open data shared across organizations; service-role only (0739, RW-S1a)",
  ads_market_wages: "global cache of public BLS wage series for the ads planner's market evidence, the same for every carrier; service-role only (0630, D-AD35)",
};

const q = (s) => `"${String(s).replace(/"/g, '""')}"`;

/** One round trip each; the catalog does not change while the matrix runs. */
async function introspect(db) {
  const cols = (
    await db.query(`
    select c.relname as tbl, a.attname as col,
           format_type(a.atttypid, a.atttypmod) as typ,
           t.typtype, t.typname,
           a.attnotnull as notnull,
           (d.adbin is not null) as has_default,
           a.attidentity <> '' as is_identity,
           a.attgenerated <> '' as is_generated
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
      join pg_type t on t.oid = a.atttypid
      left join pg_attrdef d on d.adrelid = c.oid and d.adnum = a.attnum
     where n.nspname = 'public' and c.relkind in ('r', 'p')
     order by c.relname, a.attnum`)
  ).rows;

  // A single-column key, or the same-org pair `(org_id, X) references parent (org_id, id)`: its parent
  // is X's, and the seeder already gives the parent the child's org, so the pair holds by construction.
  // 0640's `tenstreet_posts.connection_id` is the first NOT NULL column whose ONLY key is the pair (the
  // earlier pairs ride on a nullable column, or beside a single-column key), and was "cannot seed".
  const fks = (
    await db.query(`
    select con.conrelid::regclass::text as tbl,
           a.attname  as col,
           con.confrelid::regclass::text as ftbl,
           af.attname as fcol
      from pg_constraint con
      cross join lateral unnest(con.conkey, con.confkey) as k(ck, fk)
      join pg_attribute a  on a.attrelid  = con.conrelid  and a.attnum  = k.ck
      join pg_attribute af on af.attrelid = con.confrelid and af.attnum = k.fk
     where con.contype = 'f'
       and (array_length(con.conkey, 1) = 1
            or (array_length(con.conkey, 1) = 2 and a.attname <> 'org_id'
                and exists (select 1 from unnest(con.conkey, con.confkey) as o(ck, fk)
                              join pg_attribute oa  on oa.attrelid  = con.conrelid  and oa.attnum  = o.ck
                              join pg_attribute ofa on ofa.attrelid = con.confrelid and ofa.attnum = o.fk
                             where oa.attname = 'org_id' and ofa.attname = 'org_id')))`)
  ).rows;

  const pks = (
    await db.query(`
    select con.conrelid::regclass::text as tbl, a.attname as col
      from pg_constraint con
      join pg_attribute a on a.attrelid = con.conrelid and a.attnum = con.conkey[1]
     where con.contype = 'p' and array_length(con.conkey, 1) = 1`)
  ).rows;

  const checks = (
    await db.query(`
    select c.relname as tbl, pg_get_constraintdef(con.oid) as def
      from pg_constraint con
      join pg_class c on c.oid = con.conrelid
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and con.contype = 'c'`)
  ).rows;

  // Tables that hold at most one row per org (`org_id` alone unique, as 0640's Tenstreet connection): as a
  // PARENT the org's existing row is reused, because seeding a second one is refused by that very key.
  const orgUnique = new Set(
    (
      await db.query(`
      select c.relname as tbl
        from pg_constraint con
        join pg_class c on c.oid = con.conrelid
        join pg_namespace n on n.oid = c.relnamespace
        join pg_attribute a on a.attrelid = con.conrelid and a.attnum = con.conkey[1]
       where n.nspname = 'public' and con.contype in ('u', 'p') and array_length(con.conkey, 1) = 1
         and a.attname = 'org_id'`)
    ).rows.map((r) => r.tbl),
  );

  const enums = (
    await db.query(`
    select t.typname, e.enumlabel
      from pg_type t join pg_enum e on e.enumtypid = t.oid
     order by e.enumsortorder`)
  ).rows;

  // Partitioned tables (Q-ORC1 amendment, 2026-12-02): the PARENT (relkind 'p') is the table a client
  // queries and the one RLS is checked on; its children (`<parent>_yYYYYmMM`, `<parent>_default`) fold
  // into it by the one naming rule in scripts/lib/partitions.mjs, exactly as in the schema tooling.
  const allTables = (
    await db.query(`
    select c.relname as tbl, c.relrowsecurity as rls, c.relkind = 'p' as partitioned,
           exists(select 1 from pg_attribute a
                   where a.attrelid = c.oid and a.attname = 'org_id'
                     and a.attnum > 0 and not a.attisdropped) as has_org
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p')
     order by 1`)
  ).rows;
  const parents = new Set(allTables.filter((t) => t.partitioned).map((t) => t.tbl));
  const tables = allTables.filter((t) => partitionParentOf(t.tbl, parents) === null);

  const byTable = new Map();
  for (const c of cols) {
    if (!byTable.has(c.tbl)) byTable.set(c.tbl, []);
    byTable.get(c.tbl).push(c);
  }
  const fkOf = new Map(); // "tbl.col" -> {ftbl,fcol}
  for (const f of fks) fkOf.set(`${f.tbl.replace(/^public\./, "")}.${f.col}`, f);
  const pkOf = new Map();
  for (const p of pks) pkOf.set(p.tbl.replace(/^public\./, ""), p.col);
  const checkOf = new Map();
  for (const c of checks) {
    if (!checkOf.has(c.tbl)) checkOf.set(c.tbl, []);
    checkOf.get(c.tbl).push(c.def);
  }
  const enumOf = new Map();
  for (const e of enums) {
    if (!enumOf.has(e.typname)) enumOf.set(e.typname, []);
    enumOf.get(e.typname).push(e.enumlabel);
  }
  return { byTable, fkOf, pkOf, checkOf, enumOf, tables, orgUnique };
}

/**
 * A literal this column is allowed to hold, read out of its CHECK constraints.
 * `status text not null check (status in ('a','b'))` is common here, and 'x' would violate it.
 *
 * ── ⚠ WHY IT READS EVERY CHECK ON THE COLUMN AND NOT THE FIRST ────────────────────────────────
 * A column can carry two: `qualification_records` has `kind in (…)` enumerating the vocabulary AND
 * `kind <> 'psp_report' or detail ? 'source'` (0219) demanding provenance for one member of it.
 * This function used to take the first quoted literal out of the first matching constraint, which
 * meant the seed depended on the order `pg_constraint` happened to return — and that order changes
 * when a migration drops and recreates one. 0237 recreated the kind check to add `return_to_duty`,
 * the exclusion constraint sorted first, and the harness started seeding the one value the schema
 * forbids. The schema was right; the reader was guessing.
 *
 * So: candidates come from the ENUMERATING check (`col = ANY (ARRAY[…])`, which is how Postgres
 * renders `col in (…)`), and any candidate another check excludes with `col <> 'literal'` is
 * dropped. Every future table with a conditional constraint on an enumerated column inherits this.
 */
function literalFromCheck(meta, table, col) {
  const defs = (meta.checkOf.get(table) ?? []).filter((d) => new RegExp(`\\b${col}\\b`).test(d));
  if (defs.length === 0) return null;

  // A check that PINS the column to one literal (`col = 'v'`, rendered `CHECK ((col = 'v'::text))`)
  // admits exactly that value, the empty string included. 0426's `soap_password = ''` is the first;
  // the quoted-literal scan below cannot see '' at all, and widening it to match '' would make a
  // `btrim(col) <> ''` check seed the one value it forbids.
  for (const def of defs) {
    // Anchored: only a check that IS the equality. `fuel_price_days_carry_check` has
    // `price_source = 'carried_forward'` as one branch of an OR, and that pins nothing.
    const pinned = def.match(new RegExp(`^CHECK \\(\\(${col} = '([^']*)'::[a-z ]+\\)\\)$`));
    if (pinned) return pinned[1];
  }

  const forbidden = new Set();
  for (const def of defs) {
    for (const m of def.matchAll(new RegExp(`\\b${col}\\b\\s*<>\\s*'([^']+)'`, "g"))) forbidden.add(m[1]);
  }

  // ⚠ The column ITSELF compared with `= ANY`, not merely a check that mentions it and contains an
  // `= ANY` somewhere: `qualification_records_psp_source_check` names `kind` and then does
  // `COALESCE(detail ->> 'source') = ANY (ARRAY['psp_api', …])`, whose literals are not kinds at all.
  const enumerating = defs.find((d) => new RegExp(`\\b${col}\\b\\s*=\\s*ANY`).test(d))
    ?? defs.find((d) => new RegExp(`\\b${col}\\b\\s+IN\\s*\\(`, "i").test(d));
  const candidates = [...(enumerating ?? defs[0]).matchAll(/'([^']+)'/g)].map((m) => m[1]);

  return candidates.find((c) => !forbidden.has(c)) ?? null;
}

/**
 * A jsonb literal that satisfies whatever shape a CHECK demands of this column.
 *
 * The default `'{}'` is right for the payload columns that make up most of this schema, and wrong for
 * any table whose jsonb is a fixed-length ARRAY — `seven_day_statements.days` is seven days by
 * §395.8(j)(2), pinned in the database because it can never legitimately be six. Seeding an object
 * into it reads as "this table cannot be seeded", which is the harness blaming a schema that is
 * perfectly correct.
 *
 * So the check is read, the same way `literalFromCheck` reads one for text: `jsonb_typeof(x) =
 * 'array'` gives `'[]'`, and a `jsonb_array_length(x) = N` beside it fills N nulls.
 */
function jsonbFromCheck(meta, table, col) {
  for (const def of meta.checkOf.get(table) ?? []) {
    if (!new RegExp(`\\b${col}\\b`).test(def)) continue;
    if (!/jsonb_typeof\s*\([^)]*\)\s*=\s*'array'/.test(def)) continue;
    const len = def.match(/jsonb_array_length\s*\([^)]*\)\s*=\s*(\d+)/);
    const n = len ? Number(len[1]) : 0;
    return `'[${Array.from({ length: n }, () => "null").join(",")}]'::jsonb`;
  }
  return null;
}

/** A minimal, constraint-satisfying literal for one column. */
const FORMAT_PINNED = {
  "ifta_fuel_receipt_uploads.file_sha256": "repeat('a', 64)", // check (file_sha256 ~ '^[0-9a-f]{64}$')
  "ifta_fuel_receipts.jurisdiction": "'TX'", // check (jurisdiction ~ '^[A-Z]{2}$')
  // Unique per row, not a constant: 0448 also holds unique (org_id, sha256), and the seeder makes a
  // second source as the parent of a read.
  // Unique per row, not a constant: 0448 also holds unique (org_id, sha256), and the seeder makes a
  // second source as the parent of a read.
  "document_sources.sha256": "(md5(gen_random_uuid()::text) || md5(gen_random_uuid()::text))", // check (sha256 ~ '^[0-9a-f]{64}$') (0448)
  "document_pages.original_sha256": "repeat('a', 64)", // same format check (0448)
  "chat_exports.ledger_hash": "repeat('a', 64)", // check (ledger_hash ~ '^[0-9a-f]{64}$') (0517)
  "two_step_codes.code_hash": "repeat('a', 64)", // check (code_hash ~ '^[0-9a-f]{64}$') (0662)
  "chat_exports.content_sha256": "repeat('a', 64)", // same format check (0517)
  // 'read' (the CHECK's first literal) must carry an urgency and a kind, nullable columns the seeder leaves null (0756).
  "broker_mail_reads.outcome": "'refused'",
  // 'conversation' (the CHECK's first literal) needs a thread_id the seeder leaves null; a search names none.
  "chat_exports.scope": "'search'",
  "chat_attachments.sha256": "repeat('a', 64)", // check (sha256 ~ '^[0-9a-f]{64}$') (0540)
  "chat_attachments.mime": "'application/pdf'", // check (mime ~ '^[a-z]+/[a-z0-9.+-]+$') (0540)
  // Unique per row, not a constant: 0572 also holds unique (org_id, sha256) on stacks.
  "paper_intake_stacks.sha256": "(md5(gen_random_uuid()::text) || md5(gen_random_uuid()::text))", // check (sha256 ~ '^[0-9a-f]{64}$') (0572)
  "paper_intake_parts.sha256": "repeat('a', 64)", // same format check (0572)
  // basis ↔ driver_id (0572): the seeder leaves the nullable driver_id empty, so the piece is nobody's yet.
  "paper_intake_parts.basis": "'none'",
  "paper_intake_parts.stack_pages": "'{1}'::integer[]", // check (cardinality(stack_pages) between 1 and 10) (0572)
  // Its check's only quoted literal is the forbidden-character class '[/\\]', which the CHECK reader would seed.
  "chat_attachments.file_name": "'seed.pdf'",
  "lumper_case_files.file_name": "'seed.pdf'", // check: 1 to 200 characters, no slash (0601)
  "lumper_case_files.sha256": "repeat('a', 64)", // check (sha256 ~ '^[0-9a-f]{64}$') (0601)
  "lumper_case_files.mime": "'application/pdf'", // check (mime in PDF, JPEG, PNG) (0601)
  "toll_statements.file_name": "'seed.pdf'", // check: 1 to 200 characters, no slash (0627)
  // check (sha256 ~ '^[0-9a-f]{64}$') and unique per org while kept (0627). Random, because 0633's lines
  // and reads each seed their own parent statement, so one org holds several.
  "toll_statements.sha256": "(md5(gen_random_uuid()::text) || md5(gen_random_uuid()::text))",
  "toll_statements.provider": "'ezpass'", // check (one of the three toll accounts) (0627)
  "toll_statements.format": "'pdf'", // check (a format a provider sends) (0627)
  // 0633: a refused read (its sentence, no counts) and a non-toll line (says what it is, names no tag).
  "toll_statement_reads.outcome": "'refused'",
  "toll_statement_reads.message": "'seed refusal'",
  "toll_statement_reads.reader": "'seed'",
  "toll_statement_lines.kind": "'service_fee'",
  "toll_statement_lines.label": "'Service Fee'",
  "toll_statement_lines.page": "1",
  "toll_statement_lines.line_index": "0",
  "toll_statement_lines.match_key": "'seed|fee|0'",
  // 0636: a placed plaza (position, zone, clock) and an observation at it, of the seeded line's provider.
  "toll_plazas.provider": "'ezpass'",
  "toll_plazas.role": "'exit'",
  "toll_plazas.plaza_key": "'ezpass|exit|SEED|1|'",
  "toll_plazas.engine_version": "1",
  "toll_plazas.outcome": "'placed'",
  "toll_plazas.lat": "41.0",
  "toll_plazas.lon": "-87.0",
  "toll_plazas.spread_m": "10",
  "toll_plazas.time_zone": "'America/Chicago'",
  "toll_plazas.offset_s": "0",
  "toll_plazas.offset_spread_s": "10",
  "toll_plazas.sample_count": "3",
  "toll_plazas.day_count": "2",
  "toll_plazas.known_count": "3",
  "toll_plazas.samples": "'[]'::jsonb",
  "toll_plazas.readings": "'[]'::jsonb",
  "toll_line_observations.role": "'exit'",
  "toll_line_observations.outcome": "'observed'",
  "toll_line_observations.at": "now()",
  "toll_line_observations.half_window_s": "90",
  "notification_contacts.phone": "'+15555550100'", // check (phone ~ '^\+[1-9][0-9]{7,14}$') (0598)
  "driver_text_numbers.phone": "'+15555550100'", // check (phone ~ '^\+1[2-9][0-9]{9}$') (0666)
  // ORC-M1 (0694): a message to a bare number names no row, so it needs no driver; its key must read
  // `<transport>:<id>` (check on dedup_key). Pinned columns are seeded even when nullable.
  "communications.counterpart_kind": "'address'",
  "communications.counterpart_address": "'+15555550100'",
  "communications.dedup_key": "('seed:' || gen_random_uuid())",
  "driver_text_numbers.consent_text": "'They agreed to get texts from us.'", // check (length between 10 and 600)
  // ORC-CN0 (0713): a grant carries its words' version, and a web-form grant its IP; a verbal one names who
  // recorded it, which the seeder would leave null. `web_form` + an IP needs no recorder, so it is the seed.
  "driver_contact_consents.phone": "'+15555550100'", // check (phone ~ '^\+1[2-9][0-9]{9}$')
  "driver_contact_consents.method": "'web_form'",
  "driver_contact_consents.words_version": "'seed-v1'",
  "driver_contact_consents.ip": "'203.0.113.7'::inet",
  // ORC-CN1 (0718): a link is its token's sha256, unique per row, for a +1 number, expiring after it is made.
  "driver_consent_links.phone": "'+15555550100'",
  "driver_consent_links.token_hash": "(md5(gen_random_uuid()::text) || md5(gen_random_uuid()::text))",
  "driver_consent_links.expires_at": "(now() + interval '30 days')",
  // A browser's push subscription (0599): an https endpoint, unique per row; keys shaped like a browser's.
  "web_push_subscriptions.endpoint": "('https://fcm.googleapis.com/fcm/send/' || gen_random_uuid())",
  "web_push_subscriptions.p256dh": "('B' || repeat('a', 86))", // check (p256dh ~ '^[A-Za-z0-9_-]{86,88}$')
  "web_push_subscriptions.auth": "repeat('c', 22)", // check (auth ~ '^[A-Za-z0-9_-]{22,24}$')
  "web_push_subscriptions.origin": "'https://360.silvicominc.com'", // check (origin ~ '^https?://[^/]+$')
  // A page entry (kind's first literal) must carry its https address, a nullable column (0632): seeded because it is pinned.
  "ads_swipe_entries.url": "'https://jobs.example.com/seed'",
  // 0640: a Company ID is digits and unique across carriers (the receiver's second check), so it is random
  // digits per row, not a constant; the seeded post is a refused one, which by its check carries no body.
  "tenstreet_connections.company_id": "(floor(random() * 1e15)::bigint)::text",
  "tenstreet_posts.body_sha256": "repeat('a', 64)", // check (body_sha256 ~ '^[0-9a-f]{64}$')
  "tenstreet_posts.reply_status": "'REJECTED'",
  "tenstreet_posts.reply_reason": "'seed'", // check (reply_reason ~ '^[a-z_]{1,40}$')
  // 0641: the public careers page's handle is a typed path segment (3–40 lower-case letters, digits, inner hyphens)
  // and unique across carriers, so it is random per row.
  // 0673: a claim's CHECK requires a person unless it came from repair feedback; the seeder leaves the nullable
  // recorded_by empty, so the seeded claim is a feedback one.
  "repair_shop_claims.source": "'repair_feedback'",
  // 0681: a case is opened from a follow-up only WITH that follow-up (a CHECK), so the seeded case is a list one;
  // and a truck case carries its truck, a nullable column the CHECK makes required — seeded through its FK below.
  "breakdowns.opened_from": "'list'",
  "breakdowns.unit_kind": "'truck'",
  "recruiting_careers_pages.handle": "('p' || substr(md5(gen_random_uuid()::text), 1, 12))",
  // DSW-F1 (0777): a unit's name is lower snake case and a payload is named by its sha256, unique per flow run;
  // a posting's source is an adapter key, and one posting is one row per read (read_at defaults to now()).
  "dispatch_unit_runs.unit_key": "'seed_unit'",
  "dispatch_unit_payloads.hash": "(md5(gen_random_uuid()::text) || md5(gen_random_uuid()::text))",
  "dispatch_postings.source": "'source_own'",
  "dispatch_postings.source_posting_id": "('seed-' || gen_random_uuid())",
};

/**
 * Nullable foreign keys seeded as if NOT NULL, because a CHECK demands one of a set be present and the seeder
 * otherwise leaves every nullable column empty. Seeded through the foreign key, so the parent is a real row of
 * the same org. 0641's `sms_consents_one_subject` (exactly one of driver_id, lead_id) is the first; the driver is
 * the subject every row before 0641 had. 0695's `follow_up_actions_one_actor` (exactly one of actor_id, policy)
 * seeds the person, as every row before 0695 had one.
 */
const SEEDED_NULLABLE_FKS = new Set(["sms_consents.driver_id", "breakdowns.vehicle_id", "follow_up_actions.actor_id"]);

/**
 * Polymorphic subjects: a `<kind>` + `<id>` pair with no foreign key, whose insert guard checks the id
 * exists in this org in the table the kind names. The seeder's random uuid is refused there, so the subject
 * is seeded as a real parent row, the same way a foreign key's parent is. `unit_notes` (0592, UNIT-NOTES-PLAN
 * U4) is the first; the next table of this shape is one line here, not a hand seed in each matrix.
 */
const POLYMORPHIC_SUBJECTS = {
  unit_notes: { kindCol: "subject_kind", idCol: "subject_id", kind: "vehicle", parent: "vehicles" },
};

function valueFor(meta, table, c, orgId, tsIndex = 0) {
  if (c.col === "org_id") return `'${orgId}'::uuid`;
  if (c.col === "card_last4") return "'0000'";
  // Regex CHECKs `literalFromCheck` cannot read a literal out of, pinned the way `card_last4` is (0436).
  if (FORMAT_PINNED[`${table}.${c.col}`]) return FORMAT_PINNED[`${table}.${c.col}`];
  if (c.typtype === "e") {
    const labels = meta.enumOf.get(c.typname) ?? [];
    if (labels.length) return `'${labels[0]}'`;
  }
  if (c.typ.endsWith("[]")) return `'{}'::${c.typ}`;
  const t = c.typ;
  if (t === "uuid") return "gen_random_uuid()";
  if (/^(text|character varying|character|citext|name)/.test(t)) {
    const literal = literalFromCheck(meta, table, c.col);
    // A CHECK pins the value; otherwise make it UNIQUE. Several tables carry unique indexes over a
    // free-text business key (loads.ref is the one that bit first), and seeding two rows with the
    // same placeholder collides — which reads as "cannot seed" when the schema is in fact fine.
    return literal !== null ? `'${literal}'` : `('x-' || gen_random_uuid()::text)`;
  }
  if (/^(smallint|integer|bigint|numeric|real|double precision)/.test(t)) return "1";
  if (t === "boolean") return "false";
  if (/^timestamp|^date$|^time/.test(t)) {
    // Successive timestamp columns get strictly increasing values. `check (window_end > window_start)`
    // is a common idiom in this schema, and filling every timestamp with `now()` violates it — which
    // shows up as "cannot seed" for a table whose schema is perfectly fine. Columns are visited in
    // attnum order, so the later one wins.
    return tsIndex === 0 ? "now()" : `now() + interval '${tsIndex} minute'`;
  }
  if (t === "jsonb" || t === "json") return jsonbFromCheck(meta, table, c.col) ?? `'{}'::${t}`;
  if (t === "inet" || t === "cidr") return `'127.0.0.1'::${t}`;
  if (t === "bytea") return "'\\x'::bytea";
  if (t === "interval") return "'1 hour'::interval";
  return `'x'`;
}

/**
 * Insert one minimal row into `table` for `orgId`, creating any NOT NULL parents it needs, and
 * return its primary key. Runs as the migration owner, so RLS is not in the path — this is setup,
 * not the thing under test.
 */
async function seed(db, meta, table, orgId, inProgress = new Set()) {
  if (inProgress.has(table)) return null; // NOT NULL FK cycle — reported by the caller
  inProgress.add(table);
  try {
    const cols = meta.byTable.get(table) ?? [];
    const pk = meta.pkOf.get(table);
    const names = [];
    const values = [];
    let tsSeen = 0;

    for (const c of cols) {
      const required = c.notnull && !c.has_default && !c.is_identity && !c.is_generated;
      const isPk = c.col === pk;
      // A pinned column is seeded even when nullable: a CHECK can tie a nullable column to another (0632's swipe
      // entry is a page only WITH its address), and leaving it null would read as "cannot seed".
      const pinned = FORMAT_PINNED[`${table}.${c.col}`] !== undefined || SEEDED_NULLABLE_FKS.has(`${table}.${c.col}`);
      if (!required && !pinned && !(isPk && !c.has_default && !c.is_identity)) continue;
      if (c.is_generated) continue;

      const poly = POLYMORPHIC_SUBJECTS[table];
      if (poly && c.col === poly.kindCol) {
        names.push(q(c.col));
        values.push(`'${poly.kind}'`);
        continue;
      }
      if (poly && c.col === poly.idCol) {
        const parentId = await seed(db, meta, poly.parent, orgId, inProgress);
        if (parentId === null) return null;
        names.push(q(c.col));
        values.push(`'${parentId}'`);
        continue;
      }

      const fk = meta.fkOf.get(`${table}.${c.col}`);
      if (fk && c.col !== "org_id") {
        const parent = fk.ftbl.replace(/^public\./, "");
        let parentId;
        if (parent === "auth.users") {
          parentId = (
            await db.query("insert into auth.users (id) values (gen_random_uuid()) returning id")
          ).rows[0].id;
        } else if (parent.includes(".")) {
          continue; // a non-public, non-auth parent we do not model; let the insert speak
        } else {
          const pk = meta.pkOf.get(parent);
          const held = meta.orgUnique.has(parent) && pk
            ? (await db.query(`select ${q(pk)} as id from public.${q(parent)} where org_id = $1`, [orgId])).rows[0]?.id
            : undefined;
          parentId = held ?? (await seed(db, meta, parent, orgId, inProgress));
          if (parentId === null) return null;
        }
        names.push(q(c.col));
        values.push(`'${parentId}'`);
        continue;
      }
      names.push(q(c.col));
      values.push(valueFor(meta, table, c, orgId, /^timestamp|^date$|^time/.test(c.typ) ? tsSeen++ : 0));
    }

    const returning = pk ? ` returning ${q(pk)}` : "";
    const sql = names.length
      ? `insert into public.${q(table)} (${names.join(", ")}) values (${values.join(", ")})${returning}`
      : `insert into public.${q(table)} default values${returning}`;
    const res = await db.query(sql);
    return pk ? res.rows[0][pk] : true;
  } finally {
    inProgress.delete(table);
  }
}

/**
 * Assert that no RLS table leaks rows across tenants, for every such table in the schema.
 *
 * `ok(name, cond, extra)` is the matrix's own assertion helper; `asUser(claims, sql)` runs a query as
 * a non-privileged role with JWT claims. `viewer` must belong to `orgA` and must NOT be a member of
 * `orgB` — it is the party that must see nothing.
 *
 * `asAnon` runs a query as the real `anon` role with NO JWT claims — an unauthenticated caller
 * holding nothing but the publishable anon key that ships in every browser bundle. When supplied,
 * every covered table is also asserted to return NOTHING to that party. This harness had never once
 * tested as anon, which mattered: the missing function REVOKEs found in Stage 1 were callable by
 * `anon`, not merely by `authenticated`.
 *
 * `handSeed` is the escape hatch for tables the generic synthesiser cannot build — typically a
 * multi-column CHECK it has no way to reason about. Each entry is `table: (orgId) => sql`, and it is
 * deliberately a visible, shrinking list rather than a skip: a table that is hard to seed still has
 * to be covered, and writing three lines of INSERT is cheaper than discovering later that it never
 * was.
 */
export async function assertTenantIsolation({ db, asUser, ok, orgA, orgB, viewer, handSeed = {}, asAnon = null }) {
  const meta = await introspect(db);

  // Before anything else: a tenant table that never had RLS turned on would be filtered out of the
  // loop below and its absence would look exactly like coverage. Assert the precondition first, so
  // "forgot to enable RLS" fails loudly instead of quietly reducing what gets tested.
  const unprotected = meta.tables.filter((t) => t.has_org && !t.rls).map((t) => t.tbl);
  ok(
    "every table with an org_id has row level security ENABLED",
    unprotected.length === 0,
    unprotected.join(", "),
  );

  const rlsTables = meta.tables.filter((t) => t.rls);

  const covered = [];
  const unseedable = [];
  const exempt = [];

  for (const t of rlsTables) {
    if (!t.has_org) {
      const reason = NO_ORG_COLUMN[t.tbl];
      if (reason) exempt.push(t.tbl);
      else unseedable.push([t.tbl, "has no org_id column and is not a documented exemption"]);
      continue;
    }

    // Is there already an org B row (seeded by the matrix itself)? If not, make one.
    const existing = await db.query(
      `select count(*)::int as n from public.${q(t.tbl)} where org_id = $1`,
      [orgB],
    );
    if (existing.rows[0].n === 0) {
      try {
        const custom = handSeed[t.tbl];
        const id = custom ? (await db.exec(custom(orgB)), true) : await seed(db, meta, t.tbl, orgB);
        if (id === null) {
          unseedable.push([t.tbl, "NOT NULL foreign-key cycle — needs a hand-written seed"]);
          continue;
        }
      } catch (e) {
        unseedable.push([t.tbl, String(e.message).split("\n")[0]]);
        continue;
      }
    }
    covered.push(t.tbl);
  }

  // The assertion proper. One per table, so a regression names the table it broke.
  let leaked = 0;
  let anonLeaks = 0;
  for (const tbl of covered) {
    const r = await asUser(
      viewer,
      `select count(*)::int n from public.${q(tbl)} where org_id = $1`,
      [orgB],
    );
    // An ERROR is not a pass. A table the viewer cannot even query is reported as such, because
    // "permission denied" and "correctly filtered to zero" are different facts.
    const isolated = !r.error && r.rows?.[0]?.n === 0;
    if (!isolated) leaked++;
    ok(
      `tenant isolation: ${tbl} leaks nothing to another org`,
      isolated,
      r.error ? `ERROR ${r.error}` : `saw ${r.rows?.[0]?.n} org-B row(s)`,
    );

    if (asAnon) {
      // Not "no other org's rows" — NO rows. An unauthenticated caller has no org, so every policy
      // of the form `org_id = auth_org_id()` compares against NULL and must match nothing at all.
      const a = await asAnon(`select count(*)::int n from public.${q(tbl)}`);
      const locked = !a.error && a.rows?.[0]?.n === 0;
      if (!locked) anonLeaks++;
      ok(
        `anon lockout: ${tbl} returns nothing without a session`,
        locked,
        a.error ? `ERROR ${a.error}` : `saw ${a.rows?.[0]?.n} row(s)`,
      );
    }
  }

  // Coverage is itself an assertion. Without this, a table that silently stopped being seeded would
  // simply drop out of the loop and the matrix would get quieter, not redder.
  ok(
    `tenant isolation covers every RLS table with an org_id (${covered.length} covered, ${exempt.length} documented exemptions)`,
    unseedable.length === 0,
    unseedable.map(([t, why]) => `${t}: ${why}`).join(" | "),
  );

  return { covered: covered.length, exempt: exempt.length, unseedable, leaked, anonLeaks };
}
