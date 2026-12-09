// Silvicom 360 — broker mail finds the load by the broker's own number, and every message gets a kind
// (migrations 0749 + 0750, BROKER-MAIL-WORKER-PLAN BMW-1 + BMW-2).
//
// Why each setup choice:
//   · Migrations run up to 0748 first, rows are seeded the way the reader stored them in its first live
//     day (no kind, unmatched), and only then 0749 + 0750 run: their one-time backfill and re-match is the thing under test,
//     and it only sees rows that existed before it.
//   · New messages are then recorded AS mail_gateway (`set role`), the gateway's real login, so a match
//     that worked only because the test ran as the superuser fails.
//   · Each load joins its McLeod movements on `loads.ref = order_id`, as on production (measured
//     2026-12-09). The broker's number sits in the movement's `blnum`, and 0749 copies it once into
//     `loads.broker_ref`, which the matcher reads. The raw mirror is never read by the door.
//
// Run:  node supabase/tests/broker-mail-broker-number.test.mjs
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const SUPA = join(HERE, "..");
const read = (rel) => readFileSync(join(SUPA, rel), "utf8");
const ALL = readdirSync(join(SUPA, "migrations")).filter((f) => f.endsWith(".sql")).sort();
const SPLIT = "0749_"; // 0749-0751 run after the seed: the backfill, the re-match and the text table
const BEFORE = ALL.filter((f) => f < SPLIT);
const FROM = ALL.filter((f) => f >= SPLIT);

const db = new PGlite({ extensions: { pg_trgm } });
let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name} ${extra}`); }
};
const one = async (q, p = []) => (await db.query(q, p)).rows[0];
const all = async (q, p = []) => (await db.query(q, p)).rows;
const run = async (files) => {
  for (const f of files) {
    try { await db.exec(read(join("migrations", f)).replace(/create extension if not exists pgcrypto;?/gi, "")); }
    catch (e) { console.error(`migration ${f} failed: ${e.message}`); process.exit(1); }
  }
};

await db.exec(`
  create schema if not exists auth;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text);
  create schema if not exists storage;
  create table storage.buckets (id text primary key, name text, public boolean default false,
    file_size_limit bigint, allowed_mime_types text[], owner uuid,
    created_at timestamptz default now(), updated_at timestamptz default now());
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text,
    name text, owner uuid, owner_id text, created_at timestamptz default now());
  alter table storage.objects enable row level security;
  create or replace function storage.foldername(name text) returns text[] language sql immutable
  as $fn$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1]; $fn$;
  create schema supabase_migrations;
  create table supabase_migrations.schema_migrations (version text primary key, name text, statements text[]);
  create role supabase_auth_admin nologin; create role authenticated nologin;
  create role anon nologin; create role service_role nologin bypassrls;
  create schema if not exists extensions; create schema if not exists partman;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
`);
await run(BEFORE);

const ORG = "00000000-0000-0000-0000-00000000a001";
const OTHER = "00000000-0000-0000-0000-00000000b001";
const ANN = "00000000-0000-0000-0000-0000000000a1";
const L = (n) => `00000000-0000-0000-0000-00000000c00${n}`;
await db.exec(`
  insert into organizations (id, name) values ('${ORG}', 'Carrier'), ('${OTHER}', 'Other carrier');
  insert into auth.users (id, email) values ('${ANN}', 'ann@carrier.com');
  insert into memberships (org_id, user_id, role) values ('${ORG}', '${ANN}', 'dispatcher');
  insert into tms_dispatchers (org_id, provider, external_id, user_id, is_system, is_active) values ('${ORG}', 'mcleod', 'ann', '${ANN}', false, true);
  insert into loads (id, org_id, ref, source, provider, external_id, consignee_ref) values
    ('${L(1)}', '${ORG}', '0139449', 'tms', 'mcleod', 'TMS:1', null), ('${L(2)}', '${ORG}', '0139450', 'tms', 'mcleod', 'TMS:2', null),
    ('${L(3)}', '${ORG}', '0139451', 'tms', 'mcleod', 'TMS:3', 'SA23976460'), ('${L(4)}', '${ORG}', '0139452', 'tms', 'mcleod', 'TMS:4', null),
    ('${L(5)}', '${ORG}', '0139453', 'tms', 'mcleod', 'TMS:5', null), ('${L(9)}', '${OTHER}', '0139499', 'tms', 'mcleod', 'TMS:9', null);
  -- Dated at insert: an update trigger would stamp updated_at = now() again.
  insert into loads (id, org_id, ref, source, provider, external_id, updated_at) values ('${L(6)}', '${ORG}', '0100001', 'tms', 'mcleod', 'TMS:6', now() - interval '60 days');
  insert into mcleod_dispatch_movements (org_id, company_id, movement_id, order_id, blnum, consignee_refno) values
    ('${ORG}', 'TMS', 'm1', '0139449', '577927764', null),
    ('${ORG}', 'TMS', 'm1b', '0139449', '577927764', null),
    ('${ORG}', 'TMS', 'm2', '0139450', 'LD828290', null),
    ('${ORG}', 'TMS', 'm3', '0139451', null, 'SA23976460'),
    ('${ORG}', 'TMS', 'm4', '0139452', '10132732', null),
    ('${ORG}', 'TMS', 'm5', '0139453', '10132732', null),
    ('${ORG}', 'TMS', 'm6', '0100001', '555000111', null),
    ('${OTHER}', 'TMS', 'm9', '0139499', '888777666', null);
  insert into mail_gateway_config (org_id, enabled, mail_domains) values ('${ORG}', true, '{carrier.com}');
`);
// The reader's first live day, stored by 0748's rules: no kind, and the broker's number matched nothing.
const stored = [
  ["<b1>", "chrobinson.com", "C.H. Robinson Load# 577927764", "none"],
  ["<b2>", "landstarmail.com", "TULSA OK to WA MULTI // HAZMAT - LD828290 -12/9", "none"],
  ["<b3>", "samsara.com", "[Vehicle Out Of Route] Out of Route | 795", "not_tried"],
  ["<b4>", "arrivelogistics.com", "Arrive countered your offer on load 99887766 (Savannah, GA to Birmingham, AL)", "none"],
  ["<b5>", "chrobinson.com", "Automatic reply: Tracking Status For Load 577927764", "none"],
  ["<b6>", "broker.com", "Lunch on Friday?", "not_tried"],
];
for (const [id, dom, subj, st] of stored) {
  await db.query(`insert into broker_mail_messages (org_id, owner_user_id, mailbox, internet_message_id, from_address, from_domain, received_at, subject, match_state, addressed_directly, was_candidate, body_was_read)
                  values ($1, $2, 'ann@carrier.com', $3, $4, $5, now() - interval '1 day', $6, $7, true, true, false)`, [ORG, ANN, id, `ops@${dom}`, dom, subj, st]);
}
await db.query(`insert into broker_mail_messages (org_id, owner_user_id, mailbox, internet_message_id, from_address, from_domain, received_at, subject, match_state, addressed_directly, was_candidate, body_was_read)
                values ($1, $2, 'ann@carrier.com', '<old>', 'ops@chrobinson.com', 'chrobinson.com', now() - interval '9 days', 'Load# 577927764', 'none', true, true, false)`, [ORG, ANN]);

await run(FROM);

// ── 1. the one-time re-match of the last 7 days ───────────────────────────────────────────────────
console.log("\nthe one-time re-match (rows stored before 0749)");
const byId = async () => Object.fromEntries((await all(`select internet_message_id, match_state, load_id, matched_refs, message_kind as kind from broker_mail_messages`)).map((x) => [x.internet_message_id, x]));
let rows = await byId();
ok("the broker's number in a stored subject now finds the load (two movements of one order are one load)",
  rows["<b1>"].match_state === "one" && rows["<b1>"].load_id === L(1) && rows["<b1>"].matched_refs.join() === "577927764" && rows["<b1>"].kind === "load", JSON.stringify(rows["<b1>"]));
ok("a letters-and-digits broker number (LD828290) is matched too", rows["<b2>"].load_id === L(2) && rows["<b2>"].kind === "load", JSON.stringify(rows["<b2>"]));
ok("Samsara is system mail", rows["<b3>"].kind === "system" && rows["<b3>"].load_id === null);
ok("a load-board offer naming no load of ours is an offer", rows["<b4>"].kind === "offer" && rows["<b4>"].match_state === "none");
ok("an automatic reply stays an auto_reply even though it names our load", rows["<b5>"].kind === "auto_reply", JSON.stringify(rows["<b5>"]));
ok("a message with no number and no rule is other", rows["<b6>"].kind === "other");
ok("a row older than 7 days is left as it was (it leaves with the 7-day window)", rows["<old>"].kind === null && rows["<old>"].match_state === "none");

// ── 2. new messages, as the gateway ───────────────────────────────────────────────────────────────
console.log("\nnew messages, as mail_gateway");
const gw = async (sql, params = []) => {
  await db.exec("set role mail_gateway");
  try { return { rows: (await db.query(sql, params)).rows }; }
  catch (e) { return { error: e.code ?? e.message, message: e.message }; }
  finally { await db.exec("reset role"); }
};
const C = (await gw(`select mailgw_begin_cycle('abc1234') r`)).rows?.[0]?.r?.cycle_id;
ok("a cycle starts", !!C);
const env = (o) => ({ mailbox: "ann@carrier.com", conversation_id: "c", from_address: "ops@broker.com", received_at: new Date().toISOString(),
  subject: "x", addressed_directly: true, was_candidate: true, body_was_read: false, tokens: [], ...o });
const r = await gw(`select mailgw_record_messages($1, $2::jsonb) n`, [C, JSON.stringify([
  env({ internet_message_id: "<n1>", tokens: ["577927764", "0139450"], subject: "Load# 577927764 re 0139450" }),
  env({ internet_message_id: "<n2>", tokens: ["SA23976460"] }),
  env({ internet_message_id: "<n3>", tokens: ["10132732"] }),
  env({ internet_message_id: "<n4>", tokens: ["888777666"] }),
  env({ internet_message_id: "<n5>", tokens: ["555000111"] }),
  env({ internet_message_id: "<n6>", tokens: ["0139451"] }),
  env({ internet_message_id: "<n7>", from_address: "rates@highway.com", tokens: ["LD828290"], subject: "Revised Carrier Load Tender LD828290 (Load ID)" }),
  env({ internet_message_id: "<n8>", from_address: "alerts@samsara.com", tokens: ["577927764"], subject: "[Alert] 577927764" }),
  env({ internet_message_id: "<n9>", from_address: "news@em.chrobinson.com", subject: "Holiday hours" }),
])]);
ok("record_messages stores all nine", r.rows?.[0]?.n === 9, JSON.stringify(r));
rows = await byId();
ok("the broker's number wins over another load's order number in the same subject", rows["<n1>"].match_state === "one" && rows["<n1>"].load_id === L(1), JSON.stringify(rows["<n1>"]));
ok("McLeod's consignee reference finds its load", rows["<n2>"].load_id === L(3));
ok("one broker number on two orders → several, no load named", rows["<n3>"].match_state === "several" && rows["<n3>"].load_id === null && rows["<n3>"].kind === "load");
ok("another carrier's movement is never matched", rows["<n4>"].match_state === "none");
ok("a load not updated for 45 days is not matched", rows["<n5>"].match_state === "none");
ok("our own order number still matches when no broker number does", rows["<n6>"].load_id === L(3));
ok("a linked message is load mail whoever sends it (highway.com tender)", rows["<n7>"].kind === "load" && rows["<n7>"].load_id === L(2));
ok("Samsara is system mail even when it names our load's number", rows["<n8>"].kind === "system");
ok("a marketing sub-domain is system mail", rows["<n9>"].kind === "system");

// ── 2b. the email text (0751, D-BMW4): kept only for mail about our loads ─────────────────────────────
console.log("\nthe email text, as mail_gateway");
const C2 = (await gw(`select mailgw_end_cycle($1, '{}'::jsonb, '[]'::jsonb)`, [C]), (await gw(`select mailgw_begin_cycle('abc1234') r`)).rows?.[0]?.r?.cycle_id);
const r2 = await gw(`select mailgw_record_messages($1, $2::jsonb) n`, [C2, JSON.stringify([
  env({ internet_message_id: "<t1>", tokens: ["577927764"], body_text: "Where is the truck? Need an ETA." }),
  env({ internet_message_id: "<t2>", from_address: "friend@gmail.com", subject: "Lunch?", body_text: "Lunch on Friday?" }),
  env({ internet_message_id: "<t3>", from_address: "alerts@samsara.com", tokens: ["577927764"], subject: "[Alert] 577927764", body_text: "Out of route" }),
  env({ internet_message_id: "<t4>", tokens: ["LD828290"] }),
])]);
ok("four new rows recorded", r2.rows?.[0]?.n === 4, JSON.stringify(r2));
const bodies = Object.fromEntries((await all(`select m.internet_message_id, b.body, b.org_id from broker_mail_bodies b join broker_mail_messages m on m.id = b.message_id`)).map((x) => [x.internet_message_id, x]));
ok("the text of a message about our load is kept, under the message's org", bodies["<t1>"]?.body === "Where is the truck? Need an ETA." && bodies["<t1>"]?.org_id === ORG, JSON.stringify(bodies));
ok("a dispatcher's personal mail is never stored (kind other)", !bodies["<t2>"]);
ok("Samsara's text is never stored, though it names our load (kind system)", !bodies["<t3>"]);
ok("a load message sent without text stores no body", !bodies["<t4>"]);
const again = await gw(`select mailgw_record_messages($1, $2::jsonb) n`, [C2, JSON.stringify([env({ internet_message_id: "<t1>", tokens: ["577927764"], body_text: "A replayed, different text" })])]);
ok("a replayed envelope writes nothing and keeps the first text", again.rows?.[0]?.n === 0
  && (await one(`select body from broker_mail_bodies b join broker_mail_messages m on m.id = b.message_id where m.internet_message_id = '<t1>'`)).body === "Where is the truck? Need an ETA.");
const tooLong = await gw(`select mailgw_record_messages($1, $2::jsonb) n`, [C2, JSON.stringify([env({ internet_message_id: "<t5>", tokens: ["577927764"], body_text: "y".repeat(25000) })])]);
ok("a text longer than 20,000 characters is cut, never refused", tooLong.rows?.[0]?.n === 1
  && (await one(`select length(body) n from broker_mail_bodies b join broker_mail_messages m on m.id = b.message_id where m.internet_message_id = '<t5>'`)).n === 20000);
ok("mail_gateway cannot read the bodies table", (await gw(`select * from broker_mail_bodies`)).error === "42501");
await db.exec(`delete from broker_mail_messages where internet_message_id = '<t1>'`);
ok("a body goes when its envelope is pruned", (await one(`select count(*)::int n from broker_mail_bodies b join broker_mail_messages m on m.id = b.message_id where m.internet_message_id = '<t1>'`)).n === 0
  && (await one(`select count(*)::int n from broker_mail_bodies where message_id not in (select id from broker_mail_messages)`)).n === 0);
const bacl = await one(`select (select relrowsecurity from pg_class where relname = 'broker_mail_bodies') rls,
                               (select count(*)::int from pg_policies where tablename = 'broker_mail_bodies') policies`);
ok("bodies: RLS on and no policy, so no client role reads a text", bacl.rls && bacl.policies === 0, JSON.stringify(bacl));

// ── 3. the door stays closed ──────────────────────────────────────────────────────────────────────
console.log("\nthe door");
ok("the backfill copied the broker's number onto the load, and never into bol_number (BOL tie-out stays honest)",
  (await one(`select broker_ref, bol_number from loads where id = '${L(1)}'`)).broker_ref === "577927764"
  && (await one(`select count(*)::int n from loads where bol_number is not null`)).n === 0);
ok("a load idle for 45 days is not backfilled", (await one(`select broker_ref from loads where id = '${L(6)}'`)).broker_ref === null);
ok("mail_gateway cannot call the matcher directly", (await gw(`select * from mailgw_match_loads('${ORG}', '{577927764}')`)).error === "42501");
for (const fn of ["mailgw_match_loads(uuid,text[])", "broker_mail_kind(text,text,boolean)"]) {
  const who = await one(`select has_function_privilege('anon', '${fn}', 'execute') a, has_function_privilege('authenticated', '${fn}', 'execute') u`);
  ok(`${fn.split("(")[0]}: closed to anon and authenticated`, !who.a && !who.u, JSON.stringify(who));
}
const kinds = (await one(`select pg_get_constraintdef(c.oid) d from pg_constraint c join pg_class t on t.oid = c.conrelid
                           where t.relname = 'broker_mail_messages' and pg_get_constraintdef(c.oid) like '%message_kind = ANY%'`))?.d ?? "";
ok("kind's CHECK holds exactly the five kinds", ["load", "system", "auto_reply", "offer", "other"].every((k) => kinds.includes(`'${k}'`)) && (kinds.match(/'::text/g) ?? []).length === 5, kinds);

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
