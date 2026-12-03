import type { Request, Response, Router } from "express";
import {
  callerCanManage,
  dayRangeInstants,
  opsReviewRequestSchema,
  opsReviewSample,
  opsReviewSection,
  opsReviewSeed,
  shiftDay,
  todayInZone,
  type AppSection,
  type OpsReviewItem,
  type OpsReviewResult,
  type OpsReviewSample,
} from "@silvicom/shared";
import { apiError, asyncHandler, validateBody } from "../../lib/http.js";
import type { getSupabaseAdmin } from "../../lib/supabaseAdmin.js";
import type { AuditEntry } from "../../lib/audit.js";
import type { OpsRouterDeps } from "./routes.js";
import { readReviewCandidates, readReviewDetails, recordReview, recordReviewSample } from "./reviewsStore.js";

/**
 * `/api/ops/reviews` — the review ledger (OPERATIONS-ORCHESTRATOR-PLAN D-ORC31, Q-ORC13; ORC-K5). API only: the
 * screen at `/operations/review` is lane R's (ORC-R2b).
 *
 *  · `GET  /reviews/sample?playbook=<key>&day=<YYYY-MM-DD>` — one carrier day's seeded sample of the playbook's
 *    decisions (`opsReviewSample`): up to 20 acts and 10 holds per version, plus every flagged send. `day`
 *    defaults to yesterday in the carrier's zone, and must be a day that is over: today's decisions are still
 *    arriving, so its draw would move, and since 0707 the draw is RECORDED (`ops_record_review_sample`) — only a
 *    decision it holds can be graded or counted as evidence (D-ORC31; engine audit 2026-12-03, defect 2).
 *  · `POST /reviews` — one verdict on one decision, through 0703 `ops_record_review`. A correction is a new
 *    review; a harmful verdict trips the breaker in the same transaction (D-ORC33).
 *
 * WHO reviews is derived, never listed: the managers of the section that owns the playbook's case category
 * (D-ORC31, D-ORC41) — `opsReviewSection`, which reads lane C's `FOLLOW_UP_CATEGORY_SECTION`. The section
 * is a fact of the playbook's declaration, which no static gate at the mount can know, so both routes gate in
 * the handler (routeLedger.ts OPEN_ROUTES), exactly as confirming an action does (D-ORC13).
 */

type Admin = ReturnType<typeof getSupabaseAdmin>;
type AnyContract = ReturnType<OpsRouterDeps["contracts"]>[number];
interface Helpers {
  admin(req: Request): Admin;
  audited(admin: Admin, entry: AuditEntry): Promise<void>;
  refused(res: Response, e: unknown): boolean;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The playbook and its reviewing section, or the refusal already sent. */
function reviewerOf(req: Request, res: Response, deps: OpsRouterDeps, key: unknown): { c: AnyContract; section: AppSection } | null {
  const c = typeof key === "string" ? deps.contracts().find((p) => p.key === key) : undefined;
  if (!c) {
    res.status(404).json(apiError("not_found", "No such automatic check"));
    return null;
  }
  const section = opsReviewSection(c.caseCategory);
  if (!callerCanManage(req.auth!.role ?? null, section, req.auth!.sections ?? null)) {
    res.status(403).json(apiError("forbidden", "Insufficient role"));
    return null;
  }
  return { c, section };
}

export function mountReviewRoutes(router: Router, deps: OpsRouterDeps, h: Helpers): void {
  router.get(
    "/reviews/sample",
    asyncHandler(async (req, res) => {
      const who = reviewerOf(req, res, deps, req.query.playbook);
      if (!who) return;
      const orgId = req.auth!.orgId!;
      const userId = req.auth!.userId;
      const zone = await deps.timezone(orgId);
      const today = todayInZone(new Date(), zone);
      const asked = req.query.day;
      if (asked !== undefined && (typeof asked !== "string" || !DAY.test(asked) || asked >= today)) {
        res.status(400).json(apiError("invalid_request", "day must be a day that is over, as YYYY-MM-DD"));
        return;
      }
      const day = asked ?? shiftDay(today, -1);
      const db = h.admin(req);
      const { candidates, truncated } = await readReviewCandidates(db, orgId, who.c.key, dayRangeInstants(day, day, zone));
      const seed = opsReviewSeed(orgId, who.c.key, day);
      const chosen = opsReviewSample(candidates, seed);
      await recordReviewSample(db, { orgId, playbookKey: who.c.key, day, seed, chosen });
      const { steps, reviews, ownApprovals } = await readReviewDetails(db, orgId, chosen, userId);
      const items: OpsReviewItem[] = chosen.flatMap((x) => {
        const k = `${x.runId}:${x.stepKey}:${x.attempt}`;
        const s = steps.get(k);
        if (!s) return [];
        const r = reviews.get(k);
        const omitted = s.detail?.factsOmittedBytes;
        return [{
          runId: x.runId,
          runCreatedAt: x.runCreatedAt,
          stepKey: x.stepKey,
          attempt: x.attempt,
          version: x.version,
          decision: x.decision,
          outcome: s.outcome,
          holdReason: s.holdReason,
          at: s.at,
          why: x.why,
          facts: s.detail?.facts ?? null,
          factsOmittedBytes: typeof omitted === "number" ? omitted : null,
          myVerdict: r?.mine ?? null,
          reviewers: r?.reviewers ?? 0,
          ownApproval: s.actionId !== null && ownApprovals.has(s.actionId),
        }];
      });
      const holdLabels = Object.fromEntries(Object.entries(who.c.holdLabels ?? {}).filter((e): e is [string, string] => typeof e[1] === "string"));
      const body: OpsReviewSample = { playbook: who.c.key, day, seed, section: who.section, holdLabels, items, truncated };
      res.json(body);
    }),
  );

  router.post(
    "/reviews",
    validateBody(opsReviewRequestSchema),
    asyncHandler(async (req, res) => {
      const r = opsReviewRequestSchema.parse(req.body);
      const who = reviewerOf(req, res, deps, r.playbook);
      if (!who) return;
      const orgId = req.auth!.orgId!;
      const userId = req.auth!.userId;
      const db = h.admin(req);
      try {
        const out = await recordReview(db, {
          orgId,
          userId,
          playbookKey: who.c.key,
          runId: r.runId,
          runCreatedAt: r.runCreatedAt,
          stepKey: r.stepKey,
          attempt: r.attempt,
          verdict: r.verdict,
          harmKind: r.harmKind,
          note: r.note ?? null,
        });
        await h.audited(db, {
          orgId,
          actorId: userId,
          action: "ops.review.record",
          entity: "ops_reviews",
          entityId: out.reviewId,
          meta: { playbook: who.c.key, runId: r.runId, stepKey: r.stepKey, attempt: r.attempt, verdict: r.verdict, harmKind: r.harmKind, demoted: out.demoted },
        });
        const body: OpsReviewResult = out;
        res.json(body);
      } catch (e) {
        if (!h.refused(res, e)) throw e;
      }
    }),
  );
}
