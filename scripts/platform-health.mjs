#!/usr/bin/env node
/**
 * Pushes a PLATFORM alarm to the people in Settings → Alert recipients (DATA-LIFECYCLE-PLAN Q9,
 * answered 2026-10-05 by 0427 + this monitor).
 *
 * `/api/version` already publishes the two platform states no carrier's office can act on — the
 * database's own maintenance (`maintenance.state`, L6/D-LIFE10: once L7 partitions a table, a stopped
 * `pg_cron` job is an outage, not a slow leak) and schema drift — but it is a PULL surface: nobody
 * hears it. This runs from GitHub Actions, outside our API and database, on purpose: the alarm that
 * matters most says the API is down, and production would have been the thing to send it.
 *
 *   node scripts/platform-health.mjs check   # reads API_URL + STATE_FILE, may send, rewrites STATE_FILE
 *   node scripts/platform-health.mjs --self-test
 *
 * One observation per run. A problem pages only when the SAME problem is seen on two runs in a row
 * (a release legitimately shows `schema.drift` for the minutes between its migration and its deploy,
 * measured 2026-10-05: ~5 min), once per problem, and a recovery is sent only for a problem that paged.
 * State is the previous run's result, carried in STATE_FILE (the workflow keeps it in the Actions
 * cache); a missing or unreadable state is treated as "ok, nothing paged", so the worst case of a lost
 * cache is one extra 15-minute delay, never a missed alarm and never a repeat.
 *
 * Recipients, providers and fallback secrets are release-notify.mjs's, unchanged (0427).
 *
 * Since 2026-12-02 (Q-ORC1 amendment, ORC-K2) also the PARTITIONED tables, read straight from the
 * database with the same read-only management-API token the recipient list uses: a row in a
 * catch-all (`<parent>_default`) means a month was never created — the runner missed its job — and
 * next month missing means it is about to. `partition_health()` (0691) answers both for every
 * partitioned table, so PH-23's tables inherit the alarm. Before 0691 reaches production the read
 * fails; that is logged and gives no verdict, never a page.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { chooseRecipients, readTable, sendEmail, sendSms, fitSms } from "./release-notify.mjs";

const OK_MAINTENANCE = new Set(["ok", "pending"]);
/**
 * apps/api/src/lib/schedulerHealth.ts — `handover` is a deploy or a take-over in progress (D-RLY3); `off` is a lane
 * the environment's own <env>.env switched off (production's `dispatch` until DSW-B3, D-DSW122).
 */
const OK_LANE = new Set(["held", "handover", "off"]);
/** apps/api/src/modules/org/storageBackupHealth.ts — `off` is a deployment decision, shown as itself. */
const OK_BACKUP = new Set(["off", "pending", "ok"]);

/** What one `/api/version` read says, as a stable problem key ("" = healthy). Pure. */
export function classify(read) {
  if (!read.ok) return `unreachable`;
  const v = read.body ?? {};
  const m = v.maintenance?.state;
  if (m && !OK_MAINTENANCE.has(m)) return `maintenance:${m}`;
  // A lane nobody runs is the background work stopped — Samsara, EFS, every digest and sweep. Ranked
  // above drift because drift heals at the next deploy and a stopped lane does not heal at all.
  // Absent on a deploy older than D-RLY3: no field, no verdict.
  const lane = (Array.isArray(v.schedulers) ? v.schedulers : []).find((l) => !OK_LANE.has(l?.state));
  if (lane) return `schedulers:${lane.lane}:${lane.state}`;
  // The only copy of a file Supabase's backups leave out. Above drift for the same reason as a lane:
  // drift heals at the next deploy, and a backup that stopped copying stays stopped.
  const backup = v.storageBackup?.state;
  if (backup && !OK_BACKUP.has(backup)) return `storageBackup:${backup}`;
  // The nightly copy of the DATABASE outside Supabase (PH-02, modules/org/dbBackupHealth.ts): the same states.
  const db = v.dbBackup?.state;
  if (db && !OK_BACKUP.has(db)) return `dbBackup:${db}`;
  // Chat notifications (CHAT-WEB-PUSH-PLAN D-WP12): only the key pair being refused pages — every phone is
  // silent and only a person can fix it. `degraded` (one phone dropped off) is published, not paged, and
  // `unknown` is the database unreadable, which the checks above already name. Above drift: it does not heal.
  if (v.webPush?.state === "key_rejected") return "webPush:key_rejected";
  // A table whose rows must not outlive their window holds one that has (DSW-F0, D-DSW75; modules/org/
  // retentionHealth.ts): a source's terms or an owner's ruling broken, not space used. Above drift: it does not heal
  // on a deploy. `unknown` is the database unreadable, which other checks name; `none` is no such table yet.
  const late = v.retention?.state === "behind" && (Array.isArray(v.retention.tables) ? v.retention.tables : []).find((t) => t?.state === "behind");
  if (late) return `retention:${late.table}:behind`;
  if (v.schema?.drift === true) return `schema:${v.schema.state ?? "drift"}`;
  return "";
}

/**
 * The partitioned tables' verdict from `partition_health()` rows ("" = healthy, or rows unreadable). Pure.
 * A row in a catch-all outranks a month not yet created: rows are already in the wrong place.
 */
export function classifyPartitions(rows) {
  if (!Array.isArray(rows)) return "";
  const full = rows.find((r) => Number(r.default_rows) > 0);
  if (full) return `partitions:${full.parent}:default_rows`;
  const unready = rows.find((r) => r.next_month_ready === false);
  if (unready) return `partitions:${unready.parent}:next_month_missing`;
  return "";
}

/** `partition_health()` in production, or null when it cannot be read (no token, or 0691 not applied). */
async function readPartitions(env) {
  if (!env.SUPABASE_ACCESS_TOKEN || !env.SUPABASE_PROJECT_REF) return null;
  try {
    const res = await fetch(`https://api.supabase.com/v1/projects/${env.SUPABASE_PROJECT_REF}/database/query`, {
      method: "POST",
      headers: { authorization: `Bearer ${env.SUPABASE_ACCESS_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ query: "select parent, default_rows, next_month_ready from public.partition_health()", read_only: true }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rows = await res.json();
    return Array.isArray(rows) ? rows : null;
  } catch (e) {
    console.log(`::warning::Platform health: could not read partition_health() (${e.message}) — no partition verdict this run.`);
    return null;
  }
}

/**
 * Decide from the previous state and this observation. Pure.
 * prev: { problem, streak, paged } ; returns { next, send: null | "alert" | "recovered" }.
 */
export function decide(prev, problem) {
  const p = { problem: "", streak: 0, paged: false, ...(prev ?? {}) };
  if (!problem) {
    return { next: { problem: "", streak: 0, paged: false }, send: p.paged ? "recovered" : null };
  }
  const streak = problem === p.problem ? p.streak + 1 : 1;
  const already = problem === p.problem && p.paged;
  const page = !already && streak >= 2;
  return {
    next: { problem, streak, paged: already || page },
    send: page ? "alert" : null,
    wasPaged: p.paged ? p.problem : "",
  };
}

const WHAT = {
  unreachable: "The production API did not answer /api/version.",
  "maintenance:stale":
    "The database's scheduled maintenance has not succeeded recently (pg_cron / partman).",
  "maintenance:failing": "The database's scheduled maintenance is failing (pg_cron / partman).",
  "maintenance:inactive":
    "The database's scheduled maintenance job is inactive (pg_cron / partman).",
  "maintenance:missing": "The database's scheduled maintenance job is missing (pg_cron / partman).",
  "maintenance:unknown": "The API reports an unrecognised maintenance state.",
  "storageBackup:failing":
    "The nightly backup of uploaded files to AWS S3 is failing; the failed storage_backup job row has the error.",
  "storageBackup:stale":
    "The nightly backup of uploaded files to AWS S3 has not succeeded for over 36 hours, and no run is failing — the runs stopped.",
  "storageBackup:unknown": "The API could not read the backup's job ledger — the database may be unreachable.",
  "dbBackup:failing":
    "The nightly database backup to AWS S3 failed and no copy has succeeded for over 36 hours; the error is in s3://…/db/production/<day>.failed.json and `journalctl -u silvicom-db-backup` on the server.",
  "dbBackup:stale":
    "The nightly database backup to AWS S3 has not run for over 36 hours — the server's silvicom-db-backup.timer stopped or the server was off.",
  "dbBackup:unknown": "The API could not read the database backup's manifests in S3 (credentials or S3 refused).",
  "webPush:key_rejected":
    "Chat notifications to phones are being refused (401/403) by the push services for more devices than still receive them — the Web Push key pair in Parameter Store (/silvicom/production/api/WEB_PUSH_VAPID_*) does not match what the devices subscribed with. docs/DEPLOYMENT.md, \"Office chat on the phone\".",
};

/** A partitioned table's alarm (Q-ORC1 amendment). Pure. */
function partitionWhat(problem) {
  const [, table, kind] = problem.split(":");
  if (kind === "default_rows") {
    return `Rows of ${table} are landing in its catch-all partition (${table}_default): a month was never created, so neither the database's daily month-partitions job (ensure_all_month_partitions, pg_cron, 0759) nor the orchestrator's runner (ops_ensure_partitions) is creating months. Nothing is lost, but that month cannot be created until those rows are moved — a person's job, not a retry.`;
  }
  return `Next month's partition of ${table} does not exist yet: neither the database's daily month-partitions job (ensure_all_month_partitions, pg_cron, 0759) nor the orchestrator's runner (ops_ensure_partitions) has created it. From the 1st, rows will land in the catch-all.`;
}

/** A purge that fell behind (DSW-F0, D-DSW75). Pure. */
function retentionWhat(problem) {
  const [, table] = problem.split(":");
  return `${table} holds a row older than its retention window allows (RETENTION_RULES, mustKeepUp): its purge has fallen behind, and for this table that breaks a source's terms or an owner's ruling, not only uses space. The daily data_retention job (Data & Sync) shows whether it ran, failed, or stopped at its time budget.`;
}

/** A scheduler lane's alarm, in words an owner can act on at night (D-RLY3). Pure. */
function laneWhat(problem) {
  const [, lane, state] = problem.split(":");
  const work =
    lane === "egress"
      ? "the EFS feeds and the fuel-card sync (normally on @fleetguard/api)"
      : lane === "general"
        ? "Samsara, scoring, digests, reconciles and sweeps (normally on the worker service)"
        : lane === "dispatch"
          ? "the dispatch workers' jobs (normally on the worker-dispatch container, DSW-R0)"
          : `the "${lane}" scheduler lane`;
  if (state === "missing") return `No process has ever run ${work}. A deploy is missing it or SCHEDULER_LANES leaves it out.`;
  if (state === "unknown") return `The API could not read who is running ${work} — the database may be unreachable.`;
  return `Nothing has run ${work} for over two minutes — the process that holds it has stopped or cannot renew its lease.`;
}

/** The message for an alert or a recovery. Pure. */
export function compose(send, problem, e) {
  const what =
    WHAT[problem] ??
    (problem.startsWith("schedulers:")
      ? laneWhat(problem)
      : problem.startsWith("partitions:")
        ? partitionWhat(problem)
        : problem.startsWith("retention:")
          ? retentionWhat(problem)
          : problem.startsWith("schema:")
          ? `Production's schema does not match its code (schema.state = ${problem.slice(7)}).`
          : `Platform check: ${problem}.`);
  if (send === "recovered") {
    return {
      subject: `Recovered: production platform check is healthy again`,
      text: `The problem reported earlier (${problem}) is no longer observed at ${e.url}.\n\nRun: ${e.runUrl ?? "—"}`,
      sms: null,
    };
  }
  return {
    subject: `PRODUCTION ALERT: ${problem}`,
    text: `${what}\n\nSeen on two checks in a row, 15 minutes apart. ${e.url}/api/version${e.detail ? `\n\n${e.detail}` : ""}\n\nRun: ${e.runUrl ?? "—"}`,
    sms: fitSms(`Silvicom 360 PRODUCTION ALERT: ${problem}. ${e.runUrl ?? ""}`.trim()),
  };
}

async function readVersion(url) {
  try {
    const res = await fetch(`${url.replace(/\/$/, "")}/api/version`, {
      signal: AbortSignal.timeout(20_000),
    });
    const body = await res.json().catch(() => null);
    return { ok: res.ok && body != null, status: res.status, body };
  } catch (e) {
    return { ok: false, status: 0, error: e.message };
  }
}

function readState(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

async function check() {
  const env = process.env;
  if (!env.API_URL) throw new Error("API_URL is not set");
  const file = env.STATE_FILE || "platform-health-state.json";
  const read = await readVersion(env.API_URL);
  // The API's own verdict first (an unreachable API outranks everything); partitions after it.
  const problem = classify(read) || classifyPartitions(await readPartitions(env));
  const prev = readState(file);
  const { next, send } = decide(prev, problem);
  writeFileSync(file, JSON.stringify(next));
  console.log(
    `observed: ${problem || "healthy"} (HTTP ${read.status}); previous: ${prev?.problem || "healthy"}; send: ${send ?? "nothing"}`,
  );
  if (!send) return;
  const subjectOf = send === "recovered" ? prev.problem : problem;
  const detail = read.body
    ? `maintenance=${read.body.maintenance?.state ?? "—"}, schema=${JSON.stringify(read.body.schema ?? null)}, schedulers=${JSON.stringify(read.body.schedulers ?? null)}, commit=${read.body.commitShort ?? "—"}`
    : (read.error ?? `HTTP ${read.status}`);
  const msg = compose(send, subjectOf, { url: env.API_URL, runUrl: env.RUN_URL, detail });
  const who = chooseRecipients(await readTable(env), env);
  console.log(
    `Recipients: ${who.email.to.length} email (${who.email.source}), ${who.sms.to.length} phone (${who.sms.source}).`,
  );
  const problems = [
    await sendEmail(env, who.email.to, msg.subject, msg.text, "Silvicom 360 platform").catch(
      (e) => `email failed: ${e.message}`,
    ),
  ];
  if (msg.sms)
    problems.push(await sendSms(env, who.sms.to, msg.sms).catch((e) => `SMS failed: ${e.message}`));
  for (const p of problems.filter(Boolean)) console.log(`::warning::Platform alert: ${p}`);
  console.log(`Sent "${msg.subject}"${msg.sms ? " + SMS" : ""}.`);
}

function selfTest() {
  let fail = 0,
    n = 0;
  const eq = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) fail++;
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` — got ${JSON.stringify(got)}`}`);
  };
  const v = (o) => ({
    ok: true,
    status: 200,
    body: { maintenance: { state: "ok" }, schema: { state: "current", drift: false }, ...o },
  });
  eq("a healthy read is no problem", classify(v({})), "");
  eq(
    "maintenance pending is healthy (D-LIFE10)",
    classify(v({ maintenance: { state: "pending" } })),
    "",
  );
  eq("a failed read is unreachable", classify({ ok: false, status: 0 }), "unreachable");
  eq(
    "stale maintenance is a problem",
    classify(v({ maintenance: { state: "stale" } })),
    "maintenance:stale",
  );
  eq(
    "drift is a problem, named by its state",
    classify(v({ schema: { state: "ahead", drift: true } })),
    "schema:ahead",
  );
  eq(
    "maintenance outranks drift",
    classify(v({ maintenance: { state: "failing" }, schema: { state: "ahead", drift: true } })),
    "maintenance:failing",
  );
  const lanes = (o) => v({ schedulers: [{ lane: "egress", state: "held" }, { lane: "general", state: "held" }, ...o] });
  eq("held and handover lanes are healthy", classify(lanes([{ lane: "x", state: "handover" }])), "");
  eq("a lane switched off by its env file is healthy (D-DSW122)", classify(lanes([{ lane: "dispatch", state: "off" }])), "");
  eq("a stale lane is a problem, named by lane and state", classify(lanes([{ lane: "general", state: "stale" }])), "schedulers:general:stale");
  eq("a lane outranks drift", classify(v({ schedulers: [{ lane: "egress", state: "missing" }], schema: { state: "ahead", drift: true } })), "schedulers:egress:missing");
  eq("a deploy without the field has no lane verdict", classify(v({ schedulers: undefined })), "");
  eq("a backup that is off or pending is healthy", classify(v({ storageBackup: { state: "off" } })) + classify(v({ storageBackup: { state: "pending" } })), "");
  eq("a failing backup is a problem", classify(v({ storageBackup: { state: "failing" } })), "storageBackup:failing");
  eq("a stale backup outranks drift", classify(v({ storageBackup: { state: "stale" }, schema: { state: "ahead", drift: true } })), "storageBackup:stale");
  eq("a failing database backup is a problem, an off or pending one is not", classify(v({ dbBackup: { state: "failing" } })) + "|" + classify(v({ dbBackup: { state: "pending" } })), "dbBackup:failing|");
  eq("a failing backup's alert names S3", compose("alert", "storageBackup:failing", { url: "u" }).text.includes("S3"), true);
  eq("chat push with its key refused is a problem", classify(v({ webPush: { state: "key_rejected" } })), "webPush:key_rejected");
  eq("chat push off, pending, degraded or unknown pages nothing", ["off", "pending", "degraded", "unknown"].map((state) => classify(v({ webPush: { state } }))).join(""), "");
  eq("a refused key outranks drift", classify(v({ webPush: { state: "key_rejected" }, schema: { state: "ahead", drift: true } })), "webPush:key_rejected");
  eq("a refused key's alert names the setting", compose("alert", "webPush:key_rejected", { url: "u" }).text.includes("WEB_PUSH_VAPID"), true);
  // DSW-F0 (D-DSW75): a purge that fell behind on a table whose rows must not outlive their window.
  const ret = (state, tables) => v({ retention: { state, tables } });
  eq("a table behind its retention window is a problem naming it", classify(ret("behind", [{ table: "a", state: "ok" }, { table: "b", state: "behind" }])), "retention:b:behind");
  eq("retention ok, none or unknown pages nothing", ["ok", "none", "unknown"].map((state) => classify(ret(state, []))).join(""), "");
  eq("a purge behind outranks drift", classify({ ok: true, body: { retention: { state: "behind", tables: [{ table: "b", state: "behind" }] }, schema: { state: "ahead", drift: true } } }), "retention:b:behind");
  eq("a purge behind's alert names the table and the job", ["b holds", "data_retention"].every((w) => compose("alert", "retention:b:behind", { url: "u" }).text.includes(w)), true);
  eq("empty catch-alls with next month ready are healthy", classifyPartitions([{ parent: "ops_playbook_runs", default_rows: "0", next_month_ready: true }]), "");
  eq("a row in a catch-all is a problem, named by table", classifyPartitions([{ parent: "ops_playbook_runs", default_rows: 0, next_month_ready: true }, { parent: "ops_action_events", default_rows: "3", next_month_ready: true }]), "partitions:ops_action_events:default_rows");
  eq("a missing next month is a problem", classifyPartitions([{ parent: "ops_playbook_steps", default_rows: 0, next_month_ready: false }]), "partitions:ops_playbook_steps:next_month_missing");
  eq("rows in a catch-all outrank a missing month", classifyPartitions([{ parent: "a", default_rows: 0, next_month_ready: false }, { parent: "b", default_rows: 1, next_month_ready: true }]), "partitions:b:default_rows");
  eq("an unreadable partition read gives no verdict", classifyPartitions(null), "");
  eq("a catch-all alert names the table and the function", ["ops_action_events_default", "ops_ensure_partitions"].every((w) => compose("alert", "partitions:ops_action_events:default_rows", { url: "u" }).text.includes(w)), true);
  eq("a stale lane's alert says what stopped", compose("alert", "schedulers:general:stale", { url: "u" }).text.includes("Samsara"), true);

  const one = decide(null, "schema:ahead");
  eq("one sighting does not page (a release's migrate→deploy gap)", one.send, null);
  eq("…then healthy again sends nothing", decide(one.next, "").send, null);
  const two = decide(one.next, "schema:ahead");
  eq("the same problem twice in a row pages", two.send, "alert");
  eq("…and only once while it lasts", decide(two.next, "schema:ahead").send, null);
  eq("…and a paged problem's recovery is sent", decide(two.next, "").send, "recovered");
  eq("a different problem restarts the streak", decide(two.next, "unreachable").send, null);
  eq(
    "…and pages on its own second sighting",
    decide(decide(two.next, "unreachable").next, "unreachable").send,
    "alert",
  );
  eq("a lost state cannot cause a repeat page", decide(null, "unreachable").send, null);

  const a = compose("alert", "unreachable", {
    url: "https://api.x",
    runUrl: "https://github.com/o/r/actions/runs/1",
  });
  eq("an alert pages by SMS within one segment", a.sms !== null && a.sms.length <= 160, true);
  eq(
    "a recovery is email only",
    compose("recovered", "unreachable", { url: "https://api.x" }).sms,
    null,
  );
  console.log(`\nRESULT: ${n - fail} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const cmd = process.argv[2];
  if (cmd === "--self-test") selfTest();
  else if (cmd === "check") await check();
  else {
    console.error("usage: platform-health.mjs check | --self-test");
    process.exit(2);
  }
}
