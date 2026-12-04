// ORC-M1 (OPERATIONS-ORCHESTRATOR-PLAN D-ORC17): the communication ledger — `communications` +
// `communication_events`. Proves: one message and its first fact land together and replay once; the
// counterpart rules; another carrier's driver or message is refused; both tables are append-only for
// every role, with exactly two exceptions — the roster merge moves `driver_id` and the applicant purge
// deletes an applicant's (and their converted lead's) messages; events are partitioned by month; and a
// poller's repeated fact is recorded once.
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { isPartitionChildName } from "../../scripts/lib/partitions.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SUPA = join(HERE, "..");
const read = (rel) => readFileSync(join(SUPA, rel), "utf8");
const MIGRATIONS = readdirSync(join(SUPA, "migrations")).filter((f) => f.endsWith(".sql")).sort();

const db = new PGlite({ extensions: { pg_trgm } });
let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name} ${extra}`); }
};
const one = async (q, p = []) => (await db.query(q, p)).rows[0];
const count = async (q, p = []) => Number((await one(q, p)).n);
const sqlstate = async (q, p = []) => {
  try { await db.query(q, p); return null; } catch (e) { return e.code ?? String(e.message); }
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
`);
await db.exec(
  "grant usage on schema public, storage to anon, authenticated, service_role;" +
  "alter default privileges in schema public grant all on tables to anon, authenticated, service_role;" +
  "alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;",
);
for (const f of MIGRATIONS) {
  await db.exec(read(join("migrations", f)).replace(/create extension if not exists pgcrypto;?/gi, ""));
}

const ADMIN = randomUUID();
await db.query(`insert into auth.users (id, email) values ($1, 'admin@t')`, [ADMIN]);
const ORG = (await one(`insert into organizations (id, name) values (gen_random_uuid(), 'Carrier') returning id`)).id;
const OTHER = (await one(`insert into organizations (id, name) values (gen_random_uuid(), 'Other') returning id`)).id;
await db.query(`insert into memberships (org_id, user_id, role) values ($1, $2, 'admin')`, [ORG, ADMIN]);
const driver = async (org, name, status = "active") =>
  (await one(`insert into drivers (org_id, full_name, status) values ($1, $2, $3) returning id`, [org, name, status])).id;
const D1 = await driver(ORG, "Driver One");
const D1DUP = await driver(ORG, "Driver One (duplicate)");
const X = await driver(OTHER, "Someone else's driver");

let seq = 0;
/** record_communication with sensible defaults; `o` overrides by parameter name (without `p_`). */
const rec = (o = {}) => {
  const p = {
    org: ORG, channel: "sms", direction: "outbound", counterpart_kind: "driver", counterpart_id: null,
    counterpart_address: "+13125550100", driver_id: D1, vehicle_id: null, case_id: null, run_id: null,
    action_id: null, template_key: "idling.first", template_version: 1, subject: null,
    body: "Truck 765 has idled 20 minutes.", provider: "telnyx", provider_message_id: null,
    dedup_key: `sms_outbox:${++seq}`, author_kind: "policy", author_ref: "policy:idling",
    first_event: "sent", occurred_at: null, in_reply_to: null, ...o,
  };
  const names = Object.keys(p);
  return db.query(
    `select record_communication(${names.map((n, i) => `p_${n} => $${i + 1}`).join(", ")}) as id`,
    names.map((n) => p[n]),
  ).then((r) => r.rows[0].id);
};
const recState = async (o) => { try { await rec(o); return null; } catch (e) { return e.code ?? String(e.message); } };
const ev = (org, id, kind, key) =>
  db.query(`select record_communication_event($1, $2, $3, null, $4, null, null) as id`, [org, id, kind, key]).then((r) => r.rows[0].id);

// ── shape ─────────────────────────────────────────────────────────────────────────────────────────
ok("communication_events is a partitioned table",
  (await one(`select relkind from pg_class where oid = 'public.communication_events'::regclass`)).relkind === "p");
ok("both tables have row level security on",
  (await count(`select count(*) n from pg_class where relname in ('communications', 'communication_events') and relrowsecurity`)) === 2);

// ── writing ───────────────────────────────────────────────────────────────────────────────────────
const M1 = await rec({ dedup_key: "sms_outbox:m1" });
ok("a message is written with its first fact",
  (await count(`select count(*) n from communication_events where communication_id = $1 and kind = 'sent'`, [M1])) === 1);
ok("its event lands in this month's partition, not the catch-all",
  (await count(`select count(*) n from communication_events_default where communication_id = $1`, [M1])) === 0);
const children = (await db.query(
  `select c.relname from pg_inherits i join pg_class c on c.oid = i.inhrelid
    where i.inhparent = 'public.communication_events'::regclass and c.relkind = 'r' order by 1`)).rows.map((r) => r.relname);
ok("the migration created the catch-all and at least the current and next month",
  children.includes("communication_events_default") && children.filter((n) => /_y\d{4}m\d{2}$/.test(n)).length >= 2, JSON.stringify(children));
ok("every child follows the one naming rule (scripts/lib/partitions.mjs)",
  children.every((n) => isPartitionChildName(n)), JSON.stringify(children));
ok("asking for zero months ahead is refused (22023)",
  (await sqlstate(`select communication_events_ensure_partitions(current_date, 0)`)) === "22023");
ok("running it again creates nothing",
  (await count(`select count(*) n from communication_events_ensure_partitions()`)) === 0);
ok("partition_health() (0691) sees this table, with next month ready",
  (await one(`select next_month_ready from partition_health() where parent = 'communication_events'`))?.next_month_ready === true);
const again = await rec({ dedup_key: "sms_outbox:m1", body: "a retry with different words" });
ok("a replayed dedup key returns the first message's id", again === M1);
ok("and writes neither a second message nor a second event",
  (await count(`select count(*) n from communications where dedup_key = 'sms_outbox:m1'`)) === 1
  && (await count(`select count(*) n from communication_events where communication_id = $1`, [M1])) === 1);
ok("another carrier may use the same dedup key",
  (await recState({ org: OTHER, driver_id: X, dedup_key: "sms_outbox:m1" })) === null);

ok("a driver counterpart without its driver is refused (23514)", (await recState({ driver_id: null })) === "23514");
ok("a driver counterpart that also names counterpart_id is refused (23514)",
  (await recState({ counterpart_id: randomUUID() })) === "23514");
ok("an address counterpart without the address is refused (23514)",
  (await recState({ counterpart_kind: "address", driver_id: null, counterpart_address: null })) === "23514");
ok("an address counterpart with the address is written",
  (await recState({ counterpart_kind: "address", driver_id: null, channel: "email", counterpart_address: "a@b.co" })) === null);
ok("a user counterpart without its id is refused (23514)",
  (await recState({ counterpart_kind: "user", driver_id: null, channel: "push" })) === "23514");
ok("another carrier's driver is refused (23503)", (await recState({ driver_id: X })) === "23503");
ok("an outbound message born replied is refused (CM021)", (await recState({ first_event: "replied" })) === "CM021");
ok("a template version without its key is refused (23514)",
  (await recState({ template_key: null, template_version: 2 })) === "23514");
ok("a malformed dedup key is refused (23514)", (await recState({ dedup_key: "no-transport" })) === "23514");
ok("an unknown channel is refused (23514)", (await recState({ channel: "fax" })) === "23514");
const OTHER_MSG = await rec({ org: OTHER, driver_id: X });
ok("a reply naming another carrier's message is refused (23503)",
  (await recState({ direction: "inbound", first_event: "replied", author_kind: "counterpart", in_reply_to: OTHER_MSG })) === "23503");
const REPLY = await rec({ direction: "inbound", first_event: "replied", author_kind: "counterpart", author_ref: null,
  in_reply_to: M1, body: "ok shutting down", dedup_key: "telnyx:in-1" });
ok("an inbound reply to our message is written", typeof REPLY === "string");

// ── later facts ───────────────────────────────────────────────────────────────────────────────────
const R1 = await ev(ORG, M1, "read", "app:read");
const R2 = await ev(ORG, M1, "read", "app:read");
ok("a fact is recorded once per event key", R1 !== null && R2 === null
  && (await count(`select count(*) n from communication_events where communication_id = $1 and kind = 'read'`, [M1])) === 1);
ok("a different key for the same kind is a new fact (a second delivery receipt)",
  (await ev(ORG, M1, "delivered", "telnyx:r1")) !== null && (await ev(ORG, M1, "delivered", "telnyx:r2")) !== null);
ok("a fact on another carrier's message is refused (CM020)",
  (await sqlstate(`select record_communication_event($1, $2, 'read', null, 'k', null, null)`, [ORG, OTHER_MSG])) === "CM020");
ok("an unknown event kind is refused (23514)",
  (await sqlstate(`select record_communication_event($1, $2, 'bounced', null, 'k2', null, null)`, [ORG, M1])) === "23514");

const QUEUED = await rec({ dedup_key: "driver_sms:claim-1", provider_message_id: null, first_event: "queued", driver_id: null, counterpart_kind: "address" });
const QUEUED2 = await rec({ dedup_key: "driver_sms:claim-2", provider_message_id: null, first_event: "queued", driver_id: null, counterpart_kind: "address" });
// ── append-only, for the service role too ─────────────────────────────────────────────────────────
await db.exec("set role service_role");
ok("a message's text is never edited (CM010)", (await sqlstate(`update communications set body = 'x' where id = $1`, [M1])) === "CM010");
ok("a message is never deleted (CM011)", (await sqlstate(`delete from communications where id = $1`, [M1])) === "CM011");
ok("an event is never edited (CM012)",
  (await sqlstate(`update communication_events set kind = 'failed' where communication_id = $1`, [M1])) === "CM012");
ok("an event is never deleted (CM012)",
  (await sqlstate(`delete from communication_events where communication_id = $1`, [M1])) === "CM012");
ok("moving driver_id together with another column is refused (CM010)",
  (await sqlstate(`update communications set driver_id = $2, body = 'x' where id = $1`, [M1, D1DUP])) === "CM010");
const ADDR = (await one(`select id from communications where counterpart_kind = 'address' limit 1`)).id;
ok("a message with no driver cannot gain one (CM010)",
  (await sqlstate(`update communications set driver_id = $2 where id = $1`, [ADDR, D1DUP])) === "CM010");
// 0715 (B3): a text's row is written before Telnyx answers, so its id is learned once afterwards — and only that.
ok("a provider id is set once on a row that had none (0715)",
  (await sqlstate(`update communications set provider_message_id = 'tx-1' where id = $1`, [QUEUED])) === null);
ok("a set provider id is never changed (CM010)",
  (await sqlstate(`update communications set provider_message_id = 'tx-2' where id = $1`, [QUEUED])) === "CM010");
ok("setting the provider id together with another column is refused (CM010)",
  (await sqlstate(`update communications set provider_message_id = 'tx-3', body = 'x' where id = $1`, [QUEUED2])) === "CM010");
await db.exec("reset role");

// ── the roster merge moves a duplicate's messages ─────────────────────────────────────────────────
const DUPMSG = await rec({ driver_id: D1DUP, dedup_key: "sms_outbox:dup" });
const mergeState = await sqlstate(`select merge_driver_v2($1, $2, $3, $4::jsonb)`,
  [ORG, D1DUP, D1, JSON.stringify([{ table: "communications", column: "driver_id", org_scoped: true }])]);
ok("the merge moves a message to the surviving driver", mergeState === null
  && (await one(`select driver_id from communications where id = $1`, [DUPMSG])).driver_id === D1, String(mergeState));
ok("and the duplicate driver is gone", (await count(`select count(*) n from drivers where id = $1`, [D1DUP])) === 0);
ok("one query lists every channel for one driver",
  (await count(`select count(distinct channel) n from communications where org_id = $1 and driver_id = $2`, [ORG, D1])) >= 1
  && (await count(`select count(*) n from communications where org_id = $1 and driver_id = $2`, [ORG, D1])) === 3);

// ── the applicant purge removes an applicant's messages, and their converted lead's ───────────────
const APP = await driver(ORG, "Applicant Ann", "applicant");
const LEAD = (await one(`insert into recruiting_leads (org_id, channel, phone_e164) values ($1, 'paste', '+13125550199') returning id`, [ORG])).id;
await db.query(`insert into lead_conversions (org_id, lead_id, driver_id, converted_by, converted_by_name) values ($1, $2, $3, $4, 'Dana')`,
  [ORG, LEAD, APP, ADMIN]);
const LEAD_ALONE = (await one(`insert into recruiting_leads (org_id, channel, phone_e164) values ($1, 'paste', '+13125550198') returning id`, [ORG])).id;
const APPMSG = await rec({ driver_id: APP, dedup_key: "sms_outbox:app" });
await ev(ORG, APPMSG, "delivered", "telnyx:app");
const APPREPLY = await rec({ driver_id: APP, direction: "inbound", first_event: "replied", author_kind: "counterpart", in_reply_to: APPMSG, dedup_key: "telnyx:app-in" });
const LEADMSG = await rec({ counterpart_kind: "lead", counterpart_id: LEAD, driver_id: null, dedup_key: "sms_outbox:lead" });
const LEADALONEMSG = await rec({ counterpart_kind: "lead", counterpart_id: LEAD_ALONE, driver_id: null, dedup_key: "sms_outbox:lead-alone" });
const purged = await sqlstate(`select purge_applicant($1, $2, $3)`, [ORG, APP, ADMIN]);
ok("the purge of an applicant with messages succeeds (communications is owned, not PA011)", purged === null, String(purged));
ok("their messages, the reply and the converted lead's message are gone",
  (await count(`select count(*) n from communications where id = any($1::uuid[])`, [[APPMSG, APPREPLY, LEADMSG]])) === 0);
ok("with every event of those messages",
  (await count(`select count(*) n from communication_events where communication_id = any($1::uuid[])`, [[APPMSG, APPREPLY, LEADMSG]])) === 0);
ok("a lead nobody converted keeps its message", (await count(`select count(*) n from communications where id = $1`, [LEADALONEMSG])) === 1);
ok("another driver's messages are untouched",
  (await count(`select count(*) n from communications where driver_id = $1`, [D1])) === 3);
ok("outside a purge the guard still refuses a delete (CM011)",
  (await sqlstate(`delete from communications where id = $1`, [LEADALONEMSG])) === "CM011");

// ── ORC-M3's proof: one query lists every channel for one driver ─────────────────────────────────
await rec({ channel: "push", provider: "expo", dedup_key: "notification_events:p1", first_event: "sent" });
await rec({ channel: "email", provider: "brevo", subject: "Your papers", dedup_key: "email:e1" });
await rec({ channel: "driver_app", provider: "silvicom", dedup_key: "run:00000000-0000-4000-8000-000000000001:notify:1", first_event: "queued" });
const history = (await db.query(
  `select c.channel, count(*) n from communications c where c.org_id = $1 and c.driver_id = $2 group by 1 order by 1`, [ORG, D1])).rows;
ok("one query lists every channel for one driver (sms, push, email, our driver app)",
  JSON.stringify(history.map((r) => r.channel)) === JSON.stringify(["driver_app", "email", "push", "sms"]), JSON.stringify(history));
// ORC-M2 (0699, the driver-channel ruling): the app channel is ours; a Samsara send is not a channel at all.
ok("a Samsara-app channel is refused (0699: nothing is sent through Samsara)",
  (await sqlstate(`insert into communications (org_id, channel, direction, counterpart_kind, driver_id, body, dedup_key, author_kind)
                   values ($1, 'samsara_app', 'outbound', 'driver', $2, 'x', 'run:samsara-refused', 'policy')`, [ORG, D1])) === "23514");

// ── ORC-M2: the orchestrator's app message is a thread row with no human sender ──────────────────
// `postPolicyMessage` (messaging/actions/driverThread.ts) writes the driver's standing thread with its
// driver_id and a message whose sender is null. The thread triggers (sequence, ledger chain, words-or-files)
// must accept exactly that, and a replay on the same id must collide rather than post twice.
const TH = (await one(`insert into message_threads (id, org_id, kind, driver_id) values (gen_random_uuid(), $1, 'driver', $2) returning id`, [ORG, D1])).id;
const PM = (await one(`insert into messages (id, thread_id, org_id, sender_user_id, body) values (gen_random_uuid(), $1, $2, null, 'Truck 765 has idled 40 min.') returning id, seq`, [TH, ORG]));
ok("a policy message with no human sender posts into the driver's thread and gets a sequence number", !!PM?.id && Number(PM.seq) >= 1, JSON.stringify(PM));
ok("the same message id again collides (a replay posts nothing)",
  (await sqlstate(`insert into messages (id, thread_id, org_id, sender_user_id, body) values ($1, $2, $3, null, 'again')`, [PM.id, TH, ORG])) === "23505");

await db.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
