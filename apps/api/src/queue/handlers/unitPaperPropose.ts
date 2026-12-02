import type { JobHandler } from "../types.js";
import { proposeOnFilePapers } from "../../modules/evidence/index.js";
import { intakeStoredBytes } from "../../modules/document-reading/index.js";
import { dispatchJob } from "../dispatch.js";

/**
 * `unit_paper_propose` — hand the truck and trailer papers on file with no record to the reader, and open
 * each one's review row (UNIT-RECORDS-PLAN UR1). Payload `{ requestedBy, round }`, written by
 * `POST /api/compliance/unit-papers/read`.
 *
 * A round runs ROUND_MS and then queues the next round while papers remain AND this round got somewhere;
 * a round that queued nothing (every remaining paper refused — a file that never arrived) stops rather
 * than walk the same refusals forever. Each round has its own dedup key, so the continuation is never
 * folded into the round that queued it.
 *
 * IDEMPOTENT: a paper with a review row is not owed one, and the reader folds the same bytes into one source.
 */
const ROUND_MS = 4 * 60_000;

export const unitPaperProposeHandler: JobHandler = async (ctx, job) => {
  const requestedBy = typeof job.payload.requestedBy === "string" ? job.payload.requestedBy : null;
  const round = typeof job.payload.round === "number" ? job.payload.round : 0;
  const tally = await proposeOnFilePapers(ctx.admin, job.org_id, Date.now() + ROUND_MS, {
    queueRead: async (bytes) => {
      const queued = await intakeStoredBytes(ctx.admin, ctx.env, job.org_id, { bytes, profile: "compliance_paper", requestedBy });
      return queued.ok ? { ok: true, sourceId: queued.sourceId } : { ok: false, error: queued.error };
    },
  });
  if (tally.remaining > 0 && tally.queued > 0) {
    await dispatchJob(ctx.admin, ctx.env, "unit_paper_propose", {
      orgId: job.org_id,
      payload: { requestedBy, round: round + 1 },
      dedupKey: `unit_paper_propose:${job.org_id}:${round + 1}`,
      requestedBy,
    });
  }
  return { round, queued: tally.queued, remaining: tally.remaining, ...tally.skipped };
};
