/**
 * `pnpm --filter @silvicom/api orc:repair-bills-match -- --org <org uuid> [--dir <private dir>] [--since 2026-09-08]`
 *
 * RW-B2 (REPAIR-WORKER-PLAN D-RW5, D-RW10, D-RW6): the bill matcher's replay. Each corpus bill's saved read (RW-B1's
 * `scores.private.json`, so no model is asked again) goes through `matchBill` against FleetPal AS IT STOOD when the
 * person entered that invoice (`billMatchSources`' `asOf`), and the picks are scored against what the person did
 * (`matchScore.ts`). A person runs it against production, read-only; CI tests the matcher and the score.
 *
 * Also measured: how many of the corpus's jobs carry a VMRS code that is in our table WITHOUT that bill's own work
 * order (`pickComponent`'s ceiling: a job whose code only that work order ever used would be a hand-off).
 *
 * RW-B4: each match also goes through the worker's decision (`decideRepairBill`), and the summary counts its reasons —
 * what the `repair_bills` worker would hand off, and why, on the same bills (`decisions`).
 *
 * Writes `match.private.json` beside the bills (per fixture: the match, with FleetPal ids, kept out of the
 * repository) and prints a summary of counts only. Keys: `FLEETPAL_API_KEY` (the operator's read-only key, as the
 * corpus exporter uses it) for the VMRS codes.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { repairBillSchema } from "@silvicom/shared";
import { loadEnv } from "../../../../env.js";
import { getSupabaseAdmin } from "../../../../lib/supabaseAdmin.js";
import {
  billMatchSources, matchBill, normalBillNumber, openBillCorpusSource, readBillCorpus, readBillMatchBase, readJobComponents, VMRS_CODE,
} from "../../../../modules/fleetpal/index.js";
import { decideRepairBill } from "../decide.js";
import { scoreMatch, summariseMatches, type MatchScore } from "./matchScore.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, "../../../../../../..");
const CONCURRENCY = 4;

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

interface SavedOutcome { fixture: string; kind: "scored" | "not_read"; read?: unknown }
interface PrivateAnswer { fleetpal_invoice: string }

async function main(): Promise<void> {
  const org = arg("org");
  if (!org || !/^[0-9a-f-]{36}$/i.test(org)) throw new Error("--org <org uuid> [--dir <private dir>] [--since YYYY-MM-DD]");
  const dir = path.resolve(arg("dir") ?? path.join(REPO_ROOT, ".local", "repair-bills"));
  const readsFile = path.join(dir, "scores.private.json");
  if (!existsSync(readsFile)) throw new Error(`no saved reads at ${readsFile}: run orc:repair-bills-score first`);
  const saved = (JSON.parse(readFileSync(readsFile, "utf8")) as { outcomes: SavedOutcome[] }).outcomes;
  const answers = JSON.parse(readFileSync(path.join(dir, "answers.private.json"), "utf8")) as Record<string, PrivateAnswer>;

  const env = loadEnv();
  const fleetpalKey = process.env.FLEETPAL_API_KEY;
  if (!fleetpalKey) throw new Error("FLEETPAL_API_KEY is required (the read-only FleetPal key, apps/api/.env), for VMRS codes");
  const admin = getSupabaseAdmin(env);
  const corpus = new Map((await readBillCorpus(admin, org, arg("since") ?? "2026-09-08")).map((r) => [r.invoiceId, r]));
  const base = await readBillMatchBase(admin, org);

  const reads = saved.filter((o) => o.kind === "scored");
  const results: { fixture: string; score: MatchScore; match: unknown; decision: string }[] = new Array(reads.length);
  let next = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < reads.length) {
      const i = next++;
      const o = reads[i]!;
      const row = corpus.get(answers[o.fixture]?.fleetpal_invoice ?? "");
      if (!row?.invoiceCreatedAt) throw new Error(`${o.fixture}: its invoice is not in the corpus read (re-export, or widen --since)`);
      const sources = billMatchSources(admin, org, base, { alreadySettled: false, asOf: row.invoiceCreatedAt });
      const read = repairBillSchema.parse(o.read);
      const match = await matchBill(read, sources);
      const score = scoreMatch(match, {
        unitFleetpalId: row.unit.fleetpalId,
        storeFleetpalId: row.vendorLocationId,
        workOrderFleetpalId: row.workOrderId,
        billNumber: row.invoiceNumber ? normalBillNumber(row.invoiceNumber) : null,
      });
      results[i] = { fixture: o.fixture, score, match, decision: decideRepairBill(read, match).reason };
    }
  }));

  // VMRS: is each corpus job's code in our table once its own work order is left out?
  const jobs = await readJobComponents(admin, org);
  const source = await openBillCorpusSource(admin, org, fleetpalKey);
  const codes = await source.componentCodes([...new Set(jobs.flatMap((j) => (j.componentId ? [j.componentId] : [])))]);
  const usesByCode = new Map<string, number>();
  for (const j of jobs) {
    const c = j.componentId ? codes.get(j.componentId) : null;
    if (c && VMRS_CODE.test(c)) usesByCode.set(c, (usesByCode.get(c) ?? 0) + 1);
  }
  let corpusJobs = 0, inTable = 0;
  for (const r of results) {
    const row = corpus.get(answers[r.fixture]!.fleetpal_invoice)!;
    const own = new Map<string, number>();
    for (const j of row.jobs) { const c = j.componentId ? codes.get(j.componentId) : null; if (c) own.set(c, (own.get(c) ?? 0) + 1); }
    for (const j of row.jobs) {
      corpusJobs += 1;
      const c = j.componentId ? codes.get(j.componentId) : null;
      if (c && (usesByCode.get(c) ?? 0) - (own.get(c) ?? 0) > 0) inTable += 1;
    }
  }

  const summary = {
    ...summariseMatches(results.map((r) => r.score)),
    not_read: saved.length - reads.length,
    decisions: Object.fromEntries([...results.reduce((m, r) => m.set(r.decision, (m.get(r.decision) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1])),
    vmrs: { corpusJobs, inTableWithoutOwnWorkOrder: inTable, tableSize: usesByCode.size },
  };
  writeFileSync(path.join(dir, "match.private.json"), JSON.stringify({ summary, results }, null, 1) + "\n");
  console.log(JSON.stringify(summary, null, 1));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
}
