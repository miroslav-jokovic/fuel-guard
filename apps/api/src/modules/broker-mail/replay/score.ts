import { readAsks, readReferenceTokens, type BrokerMailRead } from "@silvicom/shared";
import type { BrokerMailLabel } from "./corpus.js";

/**
 * The broker-mail read's score against the replay corpus's answer key (BROKER-MAIL-WORKER-PLAN BMW-0, D-BMW12). Pure:
 * `scoreReads.ts` calls the model and this compares. Every comparison is made after the read stage's own normal form,
 * the one production stores (`readAsks`, `readReferenceTokens`), so the score is the score of what would be stored,
 * not of what the model typed.
 *
 * ── WHAT EACH FIELD SCORES ───────────────────────────────────────────────────────────────────────────────────
 * - kind, urgency: exact.
 * - asks: as sets. Precision and recall are summed over the corpus (micro), because most emails carry one ask and a
 *   per-email F1 would score a one-ask email as all or nothing.
 * - references: does the read name the load? An email whose label names reference tokens is `found` when the read's
 *   tokens share at least one with the label: production hands every token to `mailgw_match_loads`, and one token of
 *   the load is enough for it to name the load. A token the label does not hold is counted as `extra`: shown, not
 *   gated, because the database, not the read, refuses a token that is no load of ours (D-BMW2).
 */
export interface ReadScore {
  kind: boolean;
  urgency: boolean;
  asks: { right: number; read: number; labelled: number };
  references: { labelled: boolean; found: boolean; extra: number };
}

export function scoreRead(label: BrokerMailLabel, read: BrokerMailRead): ReadScore {
  const got = new Set(readAsks(read.asks));
  const want = new Set(readAsks(label.asks));
  const tokens = readReferenceTokens(read.references);
  const expected = new Set(readReferenceTokens(label.references));
  return {
    kind: read.kind === label.kind,
    urgency: read.urgency === label.urgency,
    asks: { right: [...got].filter((a) => want.has(a)).length, read: got.size, labelled: want.size },
    references: {
      labelled: expected.size > 0,
      found: expected.size > 0 && tokens.some((t) => expected.has(t)),
      extra: tokens.filter((t) => !expected.has(t)).length,
    },
  };
}

/**
 * What a model must reach on the corpus before the reads are shown to a dispatcher (D-BMW12). Not lowered to let a
 * cheaper model pass: the cheapest model that reaches them is the one production uses (D-BMW5).
 * - kind 0.95: a `load` read wrong as noise would hide a broker's question from the queue.
 * - asks F1 0.85: the ask ranks the row (D-BMW7) and picks the reply's facts (BMW-5).
 * - urgency 0.80: it orders rows inside an ask; a miss moves a row, it hides none.
 * - references 0.90 of the emails whose label names a load number: §5's "≥ 80 % linked to one load" counts code's
 *   subject match too, so the read, which sees the whole text, is held higher.
 */
export const READ_PASS = { kind: 0.95, asksF1: 0.85, urgency: 0.8, references: 0.9 } as const;

export interface ReadSummary {
  scored: number;
  notRead: number;
  kind: number;
  urgency: number;
  asks: { precision: number; recall: number; f1: number };
  references: { labelled: number; found: number; rate: number; extra: number };
  passes: boolean;
  misses: string[];
}

const ratio = (n: number, d: number): number => (d === 0 ? 1 : n / d);

/**
 * An email the model would not finish (off schema, no tool use, refused): it named nothing, so it counts as wrong on
 * kind and urgency, as a miss for each labelled ask, and as not found when its label names a load number.
 */
export function unreadScore(label: BrokerMailLabel): ReadScore {
  const labelled = readAsks(label.asks).length;
  return {
    kind: false,
    urgency: false,
    asks: { right: 0, read: 0, labelled },
    references: { labelled: readReferenceTokens(label.references).length > 0, found: false, extra: 0 },
  };
}

/** The corpus's totals and whether they pass. Unread emails come in as `unreadScore`, counted in `notRead`. */
export function summarise(scores: readonly ReadScore[], notRead = 0): ReadSummary {
  const asks = { right: 0, read: 0, labelled: 0 };
  let labelled = 0;
  let found = 0;
  let extra = 0;
  for (const s of scores) {
    asks.right += s.asks.right;
    asks.read += s.asks.read;
    asks.labelled += s.asks.labelled;
    if (s.references.labelled) labelled += 1;
    if (s.references.found) found += 1;
    extra += s.references.extra;
  }
  const precision = ratio(asks.right, asks.read);
  const recall = ratio(asks.right, asks.labelled);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  const kind = ratio(scores.filter((s) => s.kind).length, scores.length);
  const urgency = ratio(scores.filter((s) => s.urgency).length, scores.length);
  const rate = ratio(found, labelled);
  const misses: string[] = [];
  if (scores.length === 0) misses.push("no labelled email");
  if (kind < READ_PASS.kind) misses.push(`kind ${pct(kind)} < ${pct(READ_PASS.kind)}`);
  if (f1 < READ_PASS.asksF1) misses.push(`asks F1 ${pct(f1)} < ${pct(READ_PASS.asksF1)}`);
  if (urgency < READ_PASS.urgency) misses.push(`urgency ${pct(urgency)} < ${pct(READ_PASS.urgency)}`);
  if (rate < READ_PASS.references) misses.push(`references ${pct(rate)} < ${pct(READ_PASS.references)}`);
  return {
    scored: scores.length - notRead,
    notRead,
    kind,
    urgency,
    asks: { precision, recall, f1 },
    references: { labelled, found, rate, extra },
    passes: misses.length === 0,
    misses,
  };
}

export const pct = (x: number): string => `${(x * 100).toFixed(1)} %`;
