import { createHmac } from "node:crypto";
import { z } from "zod";
import { BROKER_MAIL_READ_ASKS, BROKER_MAIL_READ_KINDS, BROKER_MAIL_URGENCIES, brokerMailReadSchema } from "@silvicom/shared";

/**
 * The broker-mail read's replay corpus (BROKER-MAIL-WORKER-PLAN BMW-0, Q-BMW8 ruled (b) on 2026-12-10).
 *
 * ── WHY IT IS NOT IN THIS REPOSITORY ─────────────────────────────────────────────────────────────────────────
 * The repository is public, and a broker's email is free text: on 2026-12-10, 169 of the first 291 stored texts held
 * an e-mail address and 162 a phone number, besides names, signatures and street addresses. The idling corpus
 * (ORC-I0) can pseudonymise because its facts are fields; a scrubber over free text can miss one name, and a name
 * pushed to a public repository cannot be taken back. So the corpus, labels and all, lives only in a private store:
 * - the master copy in S3, `s3://silvicom-replay-corpora-<account>/broker-mail/` (us-west-2, encrypted, versioned,
 *   public access blocked; `infra/replay-corpora-bucket.sh`);
 * - a working copy in `<repo>/.local/broker-mail/` (gitignored), or any directory outside the repository.
 * What the repository holds: this file's shapes, the scorer (`score.ts`), and ten emails written by hand
 * (`synthetic.ts`), which test the scorer in CI.
 *
 * ── WHO WRITES WHICH FIELD ─────────────────────────────────────────────────────────────────────────────────
 * - `exportCorpus.ts` writes everything but `label`: the email as stored, what code decided about it, and `draft`,
 *   a read by a larger model than production's, as a first guess for the person.
 * - A dispatcher confirms or corrects each draft on the review sheet (the D-ORC112 rule: a person confirms labels).
 *   `exportCorpus.ts confirm` turns the sheet into `label`. Only a labelled email is scored.
 */

export const CORPUS_FILE = "corpus.private.jsonl";
export const REVIEW_FILE = "review.private.csv";
export const SCORES_FILE = "scores.private.json";
/** The S3 prefix inside the replay-corpora bucket. The bucket's name carries the account (the script prints it). */
export const S3_PREFIX = "broker-mail";

export const brokerMailLabelSchema = z
  .object({
    kind: z.enum(BROKER_MAIL_READ_KINDS),
    asks: z.array(z.enum(BROKER_MAIL_READ_ASKS)),
    urgency: z.enum(BROKER_MAIL_URGENCIES),
    /** The numbers in the email that name OUR load (its broker number, order, PO). Empty when it names none. */
    references: z.array(z.string()),
    confirmedBy: z.string().min(1),
    confirmedAt: z.string(),
  })
  .strict();
export type BrokerMailLabel = z.infer<typeof brokerMailLabelSchema>;

export const corpusItemSchema = z
  .object({
    /** `bm-` + 12 hex of an HMAC of the message id: stable across re-exports, not reversible without the key. */
    id: z.string().regex(/^bm-[0-9a-f]{12}$/),
    receivedAt: z.string(),
    subject: z.string().nullable(),
    fromDomain: z.string().nullable(),
    body: z.string(),
    /** What code decided when the email arrived (0750 kinds, word-rule asks, the subject match). */
    code: z.object({
      kind: z.string().nullable(),
      wordAsks: z.array(z.string()),
      matchState: z.string(),
      matchedRefs: z.array(z.string()),
    }),
    /** The load code matched, for the person who checks the references. Null when code matched none. */
    load: z.object({ ref: z.string().nullable(), brokerRef: z.string().nullable() }).nullable(),
    draft: brokerMailReadSchema.nullable(),
    draftModel: z.string().nullable(),
    label: brokerMailLabelSchema.nullable(),
  })
  .strict();
export type CorpusItem = z.infer<typeof corpusItemSchema>;

export function pseudonym(key: string, messageId: string): string {
  return `bm-${createHmac("sha256", key).update(`broker-mail:${messageId}`).digest("hex").slice(0, 12)}`;
}

export function parseCorpus(text: string): CorpusItem[] {
  return text
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l, i) => {
      const r = corpusItemSchema.safeParse(JSON.parse(l));
      if (!r.success) throw new Error(`corpus line ${i + 1}: ${r.error.issues.map((x) => `${x.path.join(".")} ${x.message}`).join("; ")}`);
      return r.data;
    });
}

export function serialiseCorpus(items: readonly CorpusItem[]): string {
  return items.map((i) => JSON.stringify(i)).join("\n") + "\n";
}

/** One candidate email for the sample: its id and the two facts the strata are cut on. */
export interface SampleCandidate {
  messageId: string;
  matched: boolean;
  wordAsks: readonly string[];
}

/**
 * `n` emails spread over the strata BMW-0 names, "across asks, and matched or unmatched": matched to one load or
 * not, times the first word-rule ask (or none). Kinds are not a stratum: only `load` emails have stored text
 * (D-BMW4), so the read's own kind is what the corpus measures there. Round robin over the strata, so a rare ask is
 * in the sample even though ETA questions dominate the mail. The order inside a stratum is the HMAC of the message id,
 * so the same key and the same emails give the same sample.
 */
export function stratifiedSample<T extends SampleCandidate>(candidates: readonly T[], n: number, key: string): T[] {
  const strata = new Map<string, T[]>();
  for (const c of candidates) {
    const s = `${c.matched ? "matched" : "unmatched"}|${c.wordAsks[0] ?? "none"}`;
    strata.set(s, [...(strata.get(s) ?? []), c]);
  }
  const queues = [...strata.keys()].sort().map((s) => strata.get(s)!.map((c) => ({ c, k: pseudonym(key, c.messageId) })).sort((a, b) => (a.k < b.k ? -1 : 1)));
  const out: T[] = [];
  for (let round = 0; out.length < n && queues.some((q) => q.length > round); round += 1) {
    for (const q of queues) if (q[round] && out.length < n) out.push(q[round]!.c);
  }
  return out;
}

/**
 * A private directory: outside the repository, or under its gitignored `.local/`. Any other path inside the
 * repository is refused, because the corpus is brokers' own words and the repository is public.
 */
export function assertPrivateDir(dir: string, repoRoot: string, sep: string): void {
  const local = `${repoRoot}${sep}.local`;
  if ((dir === repoRoot || dir.startsWith(repoRoot + sep)) && dir !== local && !dir.startsWith(local + sep)) {
    throw new Error(`the broker mail corpus holds brokers' own words and the repository is public: a directory inside it must be under .local/ (gitignored): ${dir}`);
  }
}
