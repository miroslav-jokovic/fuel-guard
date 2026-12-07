/**
 * `pnpm --filter @silvicom/api orc:repair-bills-corpus -- --org <org uuid> [--since 2026-09-08] [--dir <private dir>]`
 *
 * RW-B0 (REPAIR-WORKER-PLAN D-RW6, D-RW7): exports the repair-bills worker's replay corpus.
 *
 *  · Fixtures: every outside-shop invoice (`WORK_ORDER` purchase order) dated on or after `--since` (default
 *    2026-09-08, the 90 days before the corpus was first cut) whose bill FleetPal holds → one anonymised JSON in
 *    `../fixtures/` (corpus.ts says how and why: this repository is public) and `fixtures/manifest.json` with the
 *    count and every exclusion by reason. The fixtures folder is REWRITTEN, so it is exactly this export; the same
 *    `--since` and key give the same names and content, plus whatever was billed since.
 *  · Private directory (`--dir`, default `<repo>/.local/repair-bills`, gitignored; a path inside the repository
 *    outside `.local/` is refused): the bills themselves (`<fixture>-<index>.<ext>`, fetched live from FleetPal's
 *    signed links, D-FP28) and `answers.private.json` — the real unit number, invoice number, vendor store and the
 *    person's job names per fixture, for the person who checks a miss. RW-B1's live re-score reads the bills here.
 *
 * Keys: `FLEETPAL_API_KEY` (the operator's read-only FleetPal key, `apps/api/.env`) and `ORC_REPLAY_KEY`, else the
 * service-role key, as the pseudonym key (the idling corpus's rule).
 *
 * ── WHAT IT NEVER DOES ─────────────────────────────────────────────────────────────────────────────────────
 * Writes to no database and to FleetPal nothing: GETs only (invoice attachments, VMRS component codes). Every staged
 * read filters on `--org` (`fleetpal/bills/corpusReads.ts`).
 */
import { createHash } from "node:crypto";
import { sniffFormat } from "@silvicom/shared";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnv } from "../../../../env.js";
import { getSupabaseAdmin } from "../../../../lib/supabaseAdmin.js";
import { openBillCorpusSource, readBillCorpus, type BillCorpusRow } from "../../../../modules/fleetpal/index.js";
import {
  ANONYMISATION_VERSION, EXCLUSION_REASONS, fixtureFromBill, makeAnonymiser, MANIFEST_FILE, normalInvoiceNumber,
  VMRS_CODE, type BillForCorpus, type ExclusionReason, type RepairBillManifest,
} from "./corpus.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(here, "../fixtures");
const REPO_ROOT = path.resolve(here, "../../../../../../..");
const PRIVATE_ROOT = path.join(REPO_ROOT, ".local");
const FIRST_CUT_SINCE = "2026-09-08";
const CONCURRENCY = 4;

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

/** Runs `work` over `items`, `CONCURRENCY` at a time, in order of the input. */
async function pool<T, R>(items: readonly T[], work: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < items.length) { const i = next++; out[i] = await work(items[i]!); }
  }));
  return out;
}

async function main(): Promise<void> {
  const org = arg("org");
  if (!org || !/^[0-9a-f-]{36}$/i.test(org)) throw new Error("--org <org uuid> [--since YYYY-MM-DD] [--dir <private dir>]");
  const since = arg("since") ?? FIRST_CUT_SINCE;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) throw new Error(`--since must be a calendar day: ${since}`);
  const dir = path.resolve(arg("dir") ?? path.join(PRIVATE_ROOT, "repair-bills"));
  if (dir.startsWith(REPO_ROOT + path.sep) && !dir.startsWith(PRIVATE_ROOT + path.sep)) {
    throw new Error(`--dir inside the repository must be under .local/ (gitignored): the bills are production paper and the repository is public: ${dir}`);
  }
  const env = loadEnv();
  const pseudonymKey = process.env.ORC_REPLAY_KEY ?? env.SUPABASE_SERVICE_ROLE_KEY;
  if (!pseudonymKey) throw new Error("ORC_REPLAY_KEY or SUPABASE_SERVICE_ROLE_KEY is required (the pseudonym key)");
  const fleetpalKey = process.env.FLEETPAL_API_KEY;
  if (!fleetpalKey) throw new Error("FLEETPAL_API_KEY is required (the read-only FleetPal key, apps/api/.env)");

  const sb = getSupabaseAdmin(env);
  const rows = await readBillCorpus(sb, org, since);
  const source = await openBillCorpusSource(sb, org, fleetpalKey);
  // One id at a time with three tries: `componentCodes` throws on an outage (only a 404 is an answer), and one slow
  // reply must neither drop a bill as "unknown" nor end the export. A third failure ends it, naming the id.
  const codes = new Map<string, string | null>();
  for (const id of new Set(rows.flatMap((r) => r.jobs.flatMap((j) => (j.componentId ? [j.componentId] : []))))) {
    for (let attempt = 1; ; attempt += 1) {
      try { codes.set(id, (await source.componentCodes([id])).get(id) ?? null); break; } catch (e) {
        if (attempt === 3) throw new Error(`FleetPal did not answer for component ${id}: ${e instanceof Error ? e.message : e}`, { cause: e });
      }
    }
  }
  const anon = makeAnonymiser(pseudonymKey);
  mkdirSync(dir, { recursive: true });

  const bills = await pool(rows, async (r: BillCorpusRow) => {
    const name = anon.fixtureName(r.invoiceId);
    // An unreachable file is asked again twice before the bill is excluded for it (a signed link is fresh per ask).
    let got = await source.files(r.invoiceId);
    for (let again = 0; got.state === "unreachable" && again < 2; again += 1) got = await source.files(r.invoiceId);
    const files = got.state === "read"
      ? { state: "read" as const, files: got.files.map((f) => ({ index: f.index, contentType: f.contentType, format: sniffFormat(f.bytes), bytes: f.bytes.length, sha256: createHash("sha256").update(f.bytes).digest("hex"), body: f.bytes })) }
      : got;
    return { r, name, files };
  });

  const answers: Record<string, unknown> = {};
  const excluded: Partial<Record<ExclusionReason, number>> = {};
  const fixtures = [];
  for (const { r, name, files } of bills) {
    const bill: BillForCorpus = {
      invoiceId: r.invoiceId, invoiceNumber: r.invoiceNumber, invoiceDate: r.invoiceDate, amount: r.amount,
      vendorLocationId: r.vendorLocationId, invoicesOnWorkOrder: r.invoicesOnWorkOrder,
      unit: { number: r.unit.number, kind: r.unit.kind },
      componentCodes: r.jobs.map((j) => (j.componentId ? (codes.get(j.componentId) ?? null) : null)),
      files,
    };
    const out = fixtureFromBill(bill, anon);
    if ("excluded" in out) { excluded[out.excluded] = (excluded[out.excluded] ?? 0) + 1; continue; }
    fixtures.push(out.fixture);
    for (const f of out.fixture.input.files) {
      const body = files.state === "read" ? files.files.find((x) => x.sha256 === f.sha256)?.body : undefined;
      if (body) writeFileSync(path.join(dir, f.file), body);
    }
    answers[name] = {
      fleetpal_invoice: r.invoiceId, work_order_number: r.workOrderNumber, unit_number: r.unit.number,
      invoice_number: r.invoiceNumber, invoice_number_normal: r.invoiceNumber ? normalInvoiceNumber(r.invoiceNumber) : null,
      vendor_location: r.vendorLocationId, job_names: r.jobs.map((j) => j.name),
    };
  }

  // The folder is exactly this export: earlier fixtures that fell out of scope or were excluded do not linger.
  mkdirSync(FIXTURES_DIR, { recursive: true });
  for (const f of readdirSync(FIXTURES_DIR)) if (/^bill-[0-9a-f]{12}\.json$/.test(f)) rmSync(path.join(FIXTURES_DIR, f));
  for (const fx of fixtures) writeFileSync(path.join(FIXTURES_DIR, `${fx.name}.json`), JSON.stringify(fx, null, 1) + "\n");
  const manifest: RepairBillManifest = {
    exported_at: new Date().toISOString(), since, anonymisation: ANONYMISATION_VERSION,
    invoices: rows.length, fixtures: fixtures.length,
    excluded: Object.fromEntries(EXCLUSION_REASONS.flatMap((k) => (excluded[k] ? [[k, excluded[k]]] : []))) as RepairBillManifest["excluded"],
  };
  writeFileSync(path.join(FIXTURES_DIR, MANIFEST_FILE), JSON.stringify(manifest, null, 1) + "\n");
  writeFileSync(path.join(dir, "answers.private.json"), JSON.stringify(answers, null, 1) + "\n");
  const unknownCodes = [...codes.values()].filter((c) => c !== null && !VMRS_CODE.test(c));
  console.log(JSON.stringify({ ...manifest, files_dir: dir, codes_resolved: codes.size, codes_unshaped: unknownCodes.length }));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
}
