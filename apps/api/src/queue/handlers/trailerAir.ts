import { NoSamsaraTokenError, syncTrailerAir } from "../../modules/samsara/index.js";
import type { JobHandler } from "../types.js";

/**
 * `sync_trailer_air` on the queue (JOB_EXECUTION_MODE=queue): the same run the scheduler makes in process
 * (trailerAirSync.ts). A scheduler run carries an empty payload; an org without a Samsara token is a skipped
 * completion, as the other Samsara tiers record it.
 */
export const syncTrailerAirHandler: JobHandler = async (ctx, job) => {
  try {
    return { ...(await syncTrailerAir(ctx.admin, ctx.env, job.org_id)) };
  } catch (e) {
    if (e instanceof NoSamsaraTokenError) return { skipped: "no_samsara_token" };
    throw e;
  }
};
