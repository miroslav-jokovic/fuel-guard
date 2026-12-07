/**
 * `pnpm --filter @silvicom/api orc:repair-bills-score -- [--dir <private dir>] [--limit 20] [--model <id>]`
 *
 * RW-B1 (REPAIR-WORKER-PLAN D-RW6): reads every corpus bill with the `repair_bill` profile and scores the read per
 * field against what a person typed into FleetPal (`score.ts`). It is the live re-score D-RW7 names — a script a
 * person runs, never CI — and its summary is what the step log records.
 *
 * Each bill goes through the reader's own path minus the database: `normaliseSource` (the intake's pages stage, so a
 * HEIC photo or a 7 MB PDF is turned into pages exactly as in production) → `readPages` with the profile's prompt and
 * one reader, `DOC_FILE_READ_MODEL` (`readModels`' choice for a one-reader profile). The bills come from the private
 * directory the corpus exporter filled (`exportCorpus.ts`, default `<repo>/.local/repair-bills`).
 *
 * Writes `scores.private.json` beside the bills (per fixture: the anonymised score and the read's arithmetic — the
 * read itself names shops, so it stays out of the repository) and prints the summary. Keys: `ANTHROPIC_API_KEY`, and
 * the corpus's pseudonym key (`ORC_REPLAY_KEY`, else the service-role key) — it must be the key the corpus was exported
 * under, or no pseudonym can match. Writes to no database; calls nothing but the model.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { INTAKE_LIMITS, repairBillSchema, type RepairBill } from "@silvicom/shared";
import { loadEnv } from "../../../../env.js";
import { anthropicClient } from "../../../../lib/anthropic.js";
import { normaliseSource, READ_PROMPTS, readModels, readPages, type PageImage } from "../../../../modules/document-reading/index.js";
import { loadFixtures, makeAnonymiser, type RepairBillFixture } from "./corpus.js";
import { scoreRead, summarise, type BillScore } from "./score.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, "../../../../../../..");
const CONCURRENCY = 4;

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

type Outcome =
  | { fixture: string; kind: "scored"; score: BillScore; inputTokens: number; outputTokens: number }
  | { fixture: string; kind: "not_read"; why: string; inputTokens: number; outputTokens: number };

async function pagesOf(fx: RepairBillFixture, dir: string): Promise<PageImage[] | string> {
  const pages: PageImage[] = [];
  for (const f of fx.input.files) {
    const file = path.join(dir, f.file);
    if (!existsSync(file)) return `missing local file ${f.file} (re-run the corpus export)`;
    const got = await normaliseSource(readFileSync(file), f.content_type);
    if (!got.ok) return `pages: ${got.code}`;
    for (const p of got.pages) pages.push({ base64: p.working.bytes.toString("base64"), mediaType: p.working.mediaType });
  }
  // The intake's own cap: a production read never sees more pages than this, so the score must not either.
  return pages.length > INTAKE_LIMITS.maxPages ? `pages: ${pages.length} over the ${INTAKE_LIMITS.maxPages}-page cap` : pages;
}

async function main(): Promise<void> {
  const env = loadEnv();
  const key = process.env.ORC_REPLAY_KEY ?? env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("ORC_REPLAY_KEY or SUPABASE_SERVICE_ROLE_KEY is required (the corpus's pseudonym key)");
  const dir = path.resolve(arg("dir") ?? path.join(REPO_ROOT, ".local", "repair-bills"));
  if (!existsSync(dir)) throw new Error(`no bills at ${dir}: run orc:repair-bills-corpus first, or pass --dir`);
  const model = arg("model") ?? readModels(env, "repair_bill").A;
  const limit = Number(arg("limit") ?? Infinity);
  const fixtures = loadFixtures().slice(0, limit).map((f) => f.fixture);
  const anon = makeAnonymiser(key);
  const client = anthropicClient(env);

  const outcomes: Outcome[] = new Array(fixtures.length);
  let next = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < fixtures.length) {
      const i = next++;
      const fx = fixtures[i]!;
      const pages = await pagesOf(fx, dir);
      if (typeof pages === "string") { outcomes[i] = { fixture: fx.name, kind: "not_read", why: pages, inputTokens: 0, outputTokens: 0 }; continue; }
      const r = await readPages({ profile: "repair_bill", pages, model, prompt: READ_PROMPTS.repair_bill }, client);
      const usage = { inputTokens: r.usage.input, outputTokens: r.usage.output };
      if (r.kind !== "ok") { outcomes[i] = { fixture: fx.name, kind: "not_read", why: `read: ${r.kind}`, ...usage }; continue; }
      const read: RepairBill = repairBillSchema.parse(r.document);
      outcomes[i] = { fixture: fx.name, kind: "scored", score: scoreRead(read, fx.answer, anon), ...usage };
      if ((i + 1) % 25 === 0) console.error(`[repair-bills-score] ${i + 1}/${fixtures.length}`);
    }
  }));

  const scored = outcomes.flatMap((o) => (o.kind === "scored" ? [o.score] : []));
  const notRead = outcomes.flatMap((o) => (o.kind === "not_read" ? [o.why] : []));
  const summary = {
    model,
    prompt: READ_PROMPTS.repair_bill.version,
    fixtures: fixtures.length,
    not_read: notRead.length,
    not_read_why: Object.fromEntries([...new Set(notRead)].map((w) => [w, notRead.filter((x) => x === w).length])),
    ...summarise(scored),
    titles: Object.fromEntries([...new Set(scored.map((s) => s.title ?? "(none)"))].map((t) => [t, scored.filter((s) => (s.title ?? "(none)") === t).length])),
    tokens: { input: outcomes.reduce((a, o) => a + o.inputTokens, 0), output: outcomes.reduce((a, o) => a + o.outputTokens, 0) },
  };
  writeFileSync(path.join(dir, "scores.private.json"), JSON.stringify({ summary, outcomes }, null, 1) + "\n");
  console.log(JSON.stringify(summary, null, 1));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
}
