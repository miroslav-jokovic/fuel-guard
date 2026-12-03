import { z } from "zod";
import { fnv1a32 } from "../ai.js";
import { APP_SECTIONS, type AppSection } from "../auth.js";
import { recordId } from "../recordId.js";
import type { FollowUpCategory } from "../followUpRules.js";
import { OPS_HARM_KINDS } from "./harm.js";
import { OPS_STEP_OUTCOMES } from "./actionState.js";

/**
 * The review ledger (OPERATIONS-ORCHESTRATOR-PLAN D-ORC31, Q-ORC13; ORC-K5, migration 0703 `ops_reviews`): what
 * Q-ORC6's "≥ 100 reviewed at ≥ 95% the problem was real" counts. A person reads a decision the engine recorded
 * — with the facts it decided on — and says whether the problem was real, and whether a send did harm.
 *
 * The API is lane K's (`/api/ops/reviews`); the screen at `/operations/review` is lane R's (ORC-R2b) and parses
 * these schemas, so neither restates the other's shape (D-ARC2).
 */

/** "Was the problem real?" — `cannot_tell` is a review, and counts against: an unsure yes is not a yes. */
export const OPS_REVIEW_VERDICTS = ["real", "not_real", "cannot_tell"] as const;
export type OpsReviewVerdict = (typeof OPS_REVIEW_VERDICTS)[number];

/** D-ORC31's daily cap per org × playbook × version: so review fatigue never becomes the failure (plan §3). */
export const OPS_REVIEW_SAMPLE = { acts: 20, holds: 10 } as const;

/** A step's facts are stored when they fit (D-ORC31: "≤ 4 KB, the facts the hash already covers"). */
export const OPS_FACTS_MAX_BYTES = 4096;

/**
 * What a step stores of the facts it decided on (`detail.facts`, D-ORC31): the facts themselves, or — when a
 * playbook's facts outgrow 4 KB — their size, so the omission is on the record and the reviewer is told why
 * there is nothing to read, instead of the step silently carrying half a world. A decision nobody can re-read
 * cannot be reviewed or replayed, so a playbook whose facts do not fit must slim them; the runner logs it.
 */
export function opsStoredFacts(facts: unknown): { facts: unknown } | { factsOmittedBytes: number } {
  const json = JSON.stringify(facts ?? null);
  const bytes = utf8Bytes(json);
  return bytes <= OPS_FACTS_MAX_BYTES ? { facts: JSON.parse(json) as unknown } : { factsOmittedBytes: bytes };
}

/** UTF-8 length without TextEncoder (shared compiles without the DOM lib): 1–4 bytes per code point. */
function utf8Bytes(text: string): number {
  let n = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
}

/**
 * Which section's managers review a playbook's decisions (D-ORC31: "the roles that `manage` the section owning
 * the playbook's case category", D-ORC41).
 *
 * REPLACE WITH C4's MAP. The category → section map is `FOLLOW_UP_CATEGORY_SECTION`, lane C's, built in parallel
 * by ORC-C4 (D-ORC41). Until it lands this reads only what needs no map: a category that IS a section's name
 * (`maintenance`, `safety`) is owned by that section. Every other category (`compliance`, `route`, and `idling`
 * once it joins the list) answers null, and its decisions have no reviewer — refused with a reason, never given
 * one by a guess. This is not a copy of the map: it states no pairing the map would make. Removed by: the line
 * that reads `FOLLOW_UP_CATEGORY_SECTION[category]` instead, in the PR after C4 merges.
 */
export function opsReviewSection(category: FollowUpCategory | string): AppSection | null {
  return (APP_SECTIONS as readonly string[]).includes(category) ? (category as AppSection) : null;
}

/** One decision the sampler may choose: an act step, or a verify step that held with its facts stored. */
export interface OpsReviewCandidate {
  runId: string;
  runCreatedAt: string;
  stepKey: string;
  attempt: number;
  version: number;
  decision: "act" | "hold";
  /** A driver disputed the message (D-ORC19). Always included. No reply labels exist yet (plan G5). */
  disputed: boolean;
  /** The machine harm checker flagged the send (D-ORC33). Always included. */
  harmFlagged: boolean;
}

export type OpsReviewWhy = "sampled" | "disputed" | "harm_flagged";

/** The seed of one day's sample: the org, the playbook and the carrier's calendar day — nothing a person picks. */
export const opsReviewSeed = (orgId: string, playbookKey: string, day: string): string => `${orgId}|${playbookKey}|${day}`;

const candidateKey = (c: Pick<OpsReviewCandidate, "runId" | "stepKey" | "attempt">) => `${c.runId}:${c.stepKey}:${c.attempt}`;

/**
 * D-ORC31's bounded random sample, per version: up to 20 act decisions and 10 holds, plus EVERY disputed
 * decision and every send the harm checker flagged. Pure and seeded, so the same day's candidates and seed draw
 * the same sample on every call and for every reviewer — reproducible from its seed, and nobody chooses which
 * decisions get graded.
 *
 * How it draws: each candidate's rank is FNV-1a of seed + its key (bottom-k sampling); the lowest ranks are
 * taken. The rank depends only on the candidate itself, so the order candidates arrive in never matters.
 */
export function opsReviewSample(
  candidates: readonly OpsReviewCandidate[],
  seed: string,
  caps: { acts: number; holds: number } = OPS_REVIEW_SAMPLE,
): Array<OpsReviewCandidate & { why: OpsReviewWhy }> {
  const rank = (c: OpsReviewCandidate) => fnv1a32(`${seed}|${c.version}|${candidateKey(c)}`);
  const byRank = (a: OpsReviewCandidate, b: OpsReviewCandidate) => rank(a) - rank(b) || candidateKey(a).localeCompare(candidateKey(b));
  const out: Array<OpsReviewCandidate & { why: OpsReviewWhy }> = [];
  const versions = [...new Set(candidates.map((c) => c.version))].sort((a, b) => a - b);
  for (const v of versions) {
    const mine = candidates.filter((c) => c.version === v);
    const always = mine.filter((c) => c.harmFlagged || c.disputed).sort(byRank);
    for (const c of always) out.push({ ...c, why: c.harmFlagged ? "harm_flagged" : "disputed" });
    const rest = mine.filter((c) => !c.harmFlagged && !c.disputed);
    for (const [decision, cap] of [["act", caps.acts], ["hold", caps.holds]] as const) {
      for (const c of rest.filter((x) => x.decision === decision).sort(byRank).slice(0, cap)) out.push({ ...c, why: "sampled" });
    }
  }
  return out;
}

const isoInstant = z.string().datetime({ offset: true });
const stepKey = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);

/** `POST /api/ops/reviews` — one person's verdict on one decision. A correction is a new review (D-ORC31). */
export const opsReviewRequestSchema = z
  .object({
    playbook: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/),
    runId: recordId(),
    runCreatedAt: isoInstant,
    stepKey,
    attempt: z.number().int().min(1),
    verdict: z.enum(OPS_REVIEW_VERDICTS),
    /** Set when the send did harm (D-ORC33); a reviewer may name any kind, and only a send can be harmful. */
    harmKind: z.enum(OPS_HARM_KINDS).nullable().default(null),
    note: z.string().trim().max(500).optional(),
  })
  .strict();
export type OpsReviewRequest = z.infer<typeof opsReviewRequestSchema>;

export const opsReviewResultSchema = z.object({
  reviewId: recordId(),
  /** True when this review tripped the breaker: the playbook is back in Watch for this org (D-ORC33). */
  demoted: z.boolean(),
});
export type OpsReviewResult = z.infer<typeof opsReviewResultSchema>;

/** One decision in the day's sample, with what the reviewer needs to judge it. */
export const opsReviewItemSchema = z.object({
  runId: z.string(),
  runCreatedAt: z.string(),
  stepKey: z.string(),
  attempt: z.number().int(),
  version: z.number().int(),
  decision: z.enum(["act", "hold"]),
  outcome: z.enum(OPS_STEP_OUTCOMES),
  holdReason: z.string().nullable(),
  at: z.string(),
  why: z.enum(["sampled", "disputed", "harm_flagged"]),
  /** The facts the step decided on (D-ORC31); null when they were not stored. */
  facts: z.unknown().nullable(),
  factsOmittedBytes: z.number().int().nullable(),
  /** The caller's own newest verdict on it, if any. */
  myVerdict: z.enum(OPS_REVIEW_VERDICTS).nullable(),
  /** How many people have reviewed it. */
  reviewers: z.number().int().nonnegative(),
  /** The caller approved this action in confirm, so may not grade it (D-ORC31). */
  ownApproval: z.boolean(),
});
export type OpsReviewItem = z.infer<typeof opsReviewItemSchema>;

/** `GET /api/ops/reviews/sample?playbook=<key>&day=<YYYY-MM-DD>`. */
export const opsReviewSampleSchema = z.object({
  playbook: z.string(),
  /** The carrier's calendar day whose decisions were sampled; by default yesterday, a day that is complete. */
  day: z.string(),
  seed: z.string(),
  /** The section whose managers review this playbook (`opsReviewSection`). */
  section: z.enum(APP_SECTIONS),
  items: z.array(opsReviewItemSchema),
  /** More candidates existed than one request reads; the sample was drawn from the first ones read. */
  truncated: z.boolean(),
});
export type OpsReviewSample = z.infer<typeof opsReviewSampleSchema>;
