/**
 * `pnpm --filter @silvicom/api orc:broker-mail-corpus -- <command> [--dir <private dir>] …`
 *
 * BMW-0 (BROKER-MAIL-WORKER-PLAN, D-BMW12): the broker-mail read's replay corpus, kept out of this public repository
 * (corpus.ts says why). The private directory defaults to `<repo>/.local/broker-mail` (gitignored).
 *
 *   export  --org <uuid> [--n 200] [--draft-model claude-opus-5-5]
 *           Samples `--n` load emails that still have stored text (texts are purged after 7 days, D-BMW8), across
 *           matched / unmatched and the word-rule asks (`stratifiedSample`). A larger model drafts each label. Writes
 *           `corpus.private.jsonl` and the review sheet `review.private.csv`. Emails already in the corpus are kept with
 *           their labels, and only new ones are added up to `--n`.
 *   confirm --by <name>
 *           Reads the review sheet back. Every row whose `confirmed` column says `y` becomes that email's label,
 *           checked against the read's own lists. Rows not marked stay unlabelled.
 *   score   [--model <id>] [--limit N]
 *           Reads every labelled email with production's request (`brokerMailReadRequest`), scores it (`score.ts`),
 *           writes `scores.private.json`, prints the summary and whether it passes the D-BMW12 bars.
 *   push | pull --bucket <name>
 *           Copies the corpus and the sheet to and from `s3://<bucket>/broker-mail/` (`infra/replay-corpora-bucket.sh`).
 *           AWS credentials from the environment (`AWS_PROFILE=silvicom`).
 *
 * ── WHAT IT NEVER DOES ─────────────────────────────────────────────────────────────────────────────────────
 * Writes to no database. Every read filters on `--org` (the service role bypasses RLS). Writes nothing inside the
 * repository outside `.local/`. Calls the model and, for push and pull, S3, nothing else.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  BROKER_MAIL_READ_ASKS, BROKER_MAIL_READ_KINDS, BROKER_MAIL_URGENCIES, readAsks, readReferenceTokens, tokenizeCsv, toCsvGrid,
  type BrokerMailRead, type BrokerMailReadAsk,
} from "@silvicom/shared";
import { loadEnv } from "../../../env.js";
import { anthropicClient, callForcedTool } from "../../../lib/anthropic.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { brokerMailReadRequest } from "../brokerMailRead.js";
import {
  assertPrivateDir, brokerMailLabelSchema, CORPUS_FILE, parseCorpus, pseudonym, REVIEW_FILE, S3_PREFIX, SCORES_FILE,
  serialiseCorpus, stratifiedSample, type CorpusItem,
} from "./corpus.js";
import { pct, scoreRead, summarise, unreadScore, type ReadScore } from "./score.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, "../../../../../..");
const DEFAULT_DIR = path.join(REPO_ROOT, ".local", "broker-mail");
const DRAFT_MODEL = "claude-opus-5-5";
const REGION = "us-west-2";

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

/** `ids` in slices, so no `.in()` list outgrows a URL (the 2026-12-03 follow-ups outage was an unchunked `.in()`). */
async function inChunks<T>(ids: readonly string[], read: (slice: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 100) out.push(...(await read(ids.slice(i, i + 100))));
  return out;
}

type Stored = {
  message_id: string;
  body: string;
  broker_mail_messages: {
    subject: string | null; from_domain: string | null; received_at: string; message_kind: string | null;
    ask_kinds: string[]; match_state: string; matched_refs: string[]; load_id: string | null;
  } | null;
};

/** Every load email of this org whose text is still stored, a thousand at a time (PostgREST's page). */
async function storedLoadEmails(sb: SupabaseClient, org: string): Promise<Stored[]> {
  const out: Stored[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from("broker_mail_bodies")
      .select("message_id, body, broker_mail_messages!inner(subject, from_domain, received_at, message_kind, ask_kinds, match_state, matched_refs, load_id)")
      .eq("org_id", org).order("stored_at").range(from, from + 999);
    if (error) throw new Error(`broker_mail_bodies: ${error.message}`);
    const rows = (data ?? []) as unknown as Stored[];
    out.push(...rows.filter((r) => r.broker_mail_messages?.message_kind === "load"));
    if (rows.length < 1000) return out;
  }
}

async function loadRefs(sb: SupabaseClient, org: string, ids: string[]): Promise<Map<string, { ref: string | null; brokerRef: string | null }>> {
  const rows = await inChunks(ids, async (slice) => {
    const { data, error } = await sb.from("loads").select("id, ref, broker_ref").eq("org_id", org).in("id", slice);
    if (error) throw new Error(`loads: ${error.message}`);
    return (data ?? []) as { id: string; ref: string | null; broker_ref: string | null }[];
  });
  return new Map(rows.map((r) => [r.id, { ref: r.ref, brokerRef: r.broker_ref }]));
}

function readCorpus(dir: string): CorpusItem[] {
  const f = path.join(dir, CORPUS_FILE);
  return existsSync(f) ? parseCorpus(readFileSync(f, "utf8")) : [];
}

const REVIEW_HEADERS = [
  "id", "subject", "from_domain", "text", "code_matched_load", "load_broker_ref",
  "kind", "asks", "urgency", "references", "confirmed", "draft_by",
] as const;

/** The sheet the dispatcher reviews: the draft pre-filled in the four label columns, `confirmed` left for them. */
function reviewSheet(items: readonly CorpusItem[]): string {
  const rows = items.map((i) => {
    const l = i.label ?? i.draft;
    return [
      i.id, i.subject ?? "", i.fromDomain ?? "", i.body, i.load?.ref ?? "", i.load?.brokerRef ?? "",
      l?.kind ?? "", (l?.asks ?? []).join(" "), l?.urgency ?? "", (l?.references ?? []).join(" "),
      i.label ? "y" : "", i.label ? i.label.confirmedBy : (i.draftModel ?? ""),
    ];
  });
  return toCsvGrid(REVIEW_HEADERS, rows);
}

async function exportCorpus(dir: string): Promise<void> {
  const org = arg("org");
  if (!org || !/^[0-9a-f-]{36}$/i.test(org)) throw new Error("export --org <org uuid> [--n 200]");
  const n = Number(arg("n") ?? 200);
  const draftModel = arg("draft-model") ?? DRAFT_MODEL;
  const env = loadEnv();
  const key = process.env.ORC_REPLAY_KEY ?? env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("ORC_REPLAY_KEY or SUPABASE_SERVICE_ROLE_KEY is required (the pseudonym key)");
  const sb = getSupabaseAdmin(env);
  const have = readCorpus(dir);
  const haveIds = new Set(have.map((i) => i.id));
  const stored = (await storedLoadEmails(sb, org)).filter((r) => !haveIds.has(pseudonym(key, r.message_id)));
  const picked = stratifiedSample(
    stored.map((r) => ({ messageId: r.message_id, matched: r.broker_mail_messages!.match_state === "one", wordAsks: r.broker_mail_messages!.ask_kinds, row: r })),
    Math.max(0, n - have.length), key,
  );
  const loads = await loadRefs(sb, org, [...new Set(picked.flatMap((p) => (p.row.broker_mail_messages!.load_id ? [p.row.broker_mail_messages!.load_id] : [])))]);
  const client = anthropicClient(env);
  const added: CorpusItem[] = [];
  for (const { row } of picked) {
    const m = row.broker_mail_messages!;
    const email = { subject: m.subject, fromDomain: m.from_domain, body: row.body };
    let draft: BrokerMailRead | null = null;
    try {
      const out = await callForcedTool(client, { ...brokerMailReadRequest(draftModel, email), maxTokens: 1000 });
      if (out.kind === "ok") draft = out.value;
    } catch (e) {
      console.error(`draft failed for ${pseudonym(key, row.message_id)}: ${e instanceof Error ? e.message : e}`);
    }
    added.push({
      id: pseudonym(key, row.message_id), receivedAt: m.received_at, subject: m.subject, fromDomain: m.from_domain, body: row.body,
      code: { kind: m.message_kind, wordAsks: m.ask_kinds, matchState: m.match_state, matchedRefs: m.matched_refs },
      load: m.load_id ? (loads.get(m.load_id) ?? null) : null,
      draft, draftModel: draft ? draftModel : null, label: null,
    });
  }
  const all = [...have, ...added];
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, CORPUS_FILE), serialiseCorpus(all));
  writeFileSync(path.join(dir, REVIEW_FILE), reviewSheet(all));
  console.log(`${added.length} emails added (${stored.length} with stored text not yet in the corpus), ${all.length} in the corpus, ${all.filter((i) => i.label).length} labelled.`);
  console.log(`review sheet: ${path.join(dir, REVIEW_FILE)}`);
}

const words = (s: string | undefined): string[] => (s ?? "").split(/[\s,;]+/).filter(Boolean);
const oneOf = <T extends string>(list: readonly T[], v: string, what: string, id: string): T => {
  if (!(list as readonly string[]).includes(v)) throw new Error(`${id}: ${what} "${v}" is not one of ${list.join(", ")}`);
  return v as T;
};

function confirmLabels(dir: string): void {
  const by = arg("by");
  if (!by) throw new Error("confirm --by <who confirmed the labels>");
  const items = readCorpus(dir);
  const [header, ...rows] = tokenizeCsv(readFileSync(path.join(dir, REVIEW_FILE), "utf8"));
  const col = (name: (typeof REVIEW_HEADERS)[number]) => {
    const i = header!.indexOf(name);
    if (i < 0) throw new Error(`the review sheet has no "${name}" column`);
    return i;
  };
  const byId = new Map(items.map((i) => [i.id, i]));
  const now = new Date().toISOString();
  let confirmed = 0;
  for (const r of rows) {
    const id = r[col("id")] ?? "";
    if (!/^y(es)?$/i.test((r[col("confirmed")] ?? "").trim())) continue;
    const item = byId.get(id);
    if (!item) throw new Error(`review row ${id} is not in the corpus`);
    const asks = words(r[col("asks")]).map((a) => oneOf(BROKER_MAIL_READ_ASKS, a, "ask", id)) as BrokerMailReadAsk[];
    const label = brokerMailLabelSchema.parse({
      kind: oneOf(BROKER_MAIL_READ_KINDS, (r[col("kind")] ?? "").trim(), "kind", id),
      asks: readAsks(asks),
      urgency: oneOf(BROKER_MAIL_URGENCIES, (r[col("urgency")] ?? "").trim(), "urgency", id),
      references: words(r[col("references")]),
      // A label already confirmed keeps its person and time; a changed one is re-confirmed now.
      confirmedBy: by,
      confirmedAt: now,
    });
    if (readReferenceTokens(label.references).length !== label.references.length) {
      throw new Error(`${id}: a reference is shorter than 4 or longer than 25 characters once normalised: ${label.references.join(" ")}`);
    }
    const same = item.label && JSON.stringify({ ...item.label, confirmedBy: "", confirmedAt: "" }) === JSON.stringify({ ...label, confirmedBy: "", confirmedAt: "" });
    if (!same) item.label = label;
    confirmed += 1;
  }
  writeFileSync(path.join(dir, CORPUS_FILE), serialiseCorpus(items));
  console.log(`${confirmed} rows confirmed; ${items.filter((i) => i.label).length} of ${items.length} emails labelled.`);
}

async function scoreCorpus(dir: string): Promise<void> {
  const env = loadEnv();
  const model = arg("model") ?? env.BROKER_MAIL_READ_MODEL;
  const limit = Number(arg("limit") ?? Infinity);
  const labelled = readCorpus(dir).filter((i) => i.label).slice(0, limit);
  if (labelled.length === 0) throw new Error("no labelled email: run export, review the sheet, then confirm");
  const client = anthropicClient(env);
  const scores: ReadScore[] = [];
  const perEmail: { id: string; score: ReadScore; read: BrokerMailRead | null; why?: string }[] = [];
  let notRead = 0;
  const tokens = { input: 0, output: 0 };
  for (const i of labelled) {
    const out = await callForcedTool(client, brokerMailReadRequest(model, { subject: i.subject, fromDomain: i.fromDomain, body: i.body }));
    tokens.input += out.usage.input;
    tokens.output += out.usage.output;
    const s = out.kind === "ok" ? scoreRead(i.label!, out.value) : unreadScore(i.label!);
    if (out.kind !== "ok") notRead += 1;
    scores.push(s);
    perEmail.push({ id: i.id, score: s, read: out.kind === "ok" ? out.value : null, ...(out.kind === "ok" ? {} : { why: out.kind }) });
  }
  const summary = summarise(scores, notRead);
  writeFileSync(path.join(dir, SCORES_FILE), JSON.stringify({ model, at: new Date().toISOString(), summary, tokens, perEmail }, null, 2));
  console.log(`${model} on ${labelled.length} labelled emails (${notRead} not read), ${tokens.input} in / ${tokens.output} out tokens`);
  console.log(`kind ${pct(summary.kind)} · asks P ${pct(summary.asks.precision)} R ${pct(summary.asks.recall)} F1 ${pct(summary.asks.f1)} · urgency ${pct(summary.urgency)}`);
  console.log(`references: ${summary.references.found} of ${summary.references.labelled} found (${pct(summary.references.rate)}), ${summary.references.extra} extra tokens`);
  console.log(summary.passes ? "PASSES the D-BMW12 bars" : `does not pass: ${summary.misses.join("; ")}`);
}

const SYNCED = [CORPUS_FILE, REVIEW_FILE] as const;

async function sync(dir: string, direction: "push" | "pull"): Promise<void> {
  const bucket = arg("bucket") ?? process.env.REPLAY_CORPUS_BUCKET;
  if (!bucket) throw new Error(`${direction} --bucket <name> (infra/replay-corpora-bucket.sh prints it)`);
  const s3 = new S3Client({ region: REGION });
  for (const f of SYNCED) {
    const key = `${S3_PREFIX}/${f}`;
    if (direction === "push") {
      const file = path.join(dir, f);
      if (!existsSync(file)) continue;
      await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: readFileSync(file), ServerSideEncryption: "AES256" }));
      console.log(`pushed ${f} → s3://${bucket}/${key}`);
    } else {
      const r = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, f), await r.Body!.transformToString("utf8"));
      console.log(`pulled s3://${bucket}/${key} → ${f}`);
    }
  }
}

async function main(): Promise<void> {
  const command = process.argv.slice(2).find((a) => !a.startsWith("--") && a !== "--");
  const dir = path.resolve(arg("dir") ?? DEFAULT_DIR);
  assertPrivateDir(dir, REPO_ROOT, path.sep);
  if (command === "export") await exportCorpus(dir);
  else if (command === "confirm") confirmLabels(dir);
  else if (command === "score") await scoreCorpus(dir);
  else if (command === "push" || command === "pull") await sync(dir, command);
  else throw new Error("usage: orc:broker-mail-corpus -- export|confirm|score|push|pull [options] (see the file's header)");
}

// Only when run as the script: the server build's import check imports every module, and must not run a command.
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
