import { executeManualAnalysis } from "../../modules/hazmat/index.js";
import type { JobHandler } from "../types.js";

/**
 * Manual (declared-lines) analysis handler (WQ2b). Idempotent (plan Q9): the run records a `hazmat_runs` row keyed by
 * the payload's runId, so a lease-expiry retry finds it and does nothing. No vision, so no model spend. The photo
 * extraction handler that sat beside it retired with `hazmatExtraction` (LOAD-WIZARD-PLAN W5b): a record's BOL pages
 * are read by the document reader (`hazmat_capture_read`).
 */
export const hazmatAnalyzeHandler: JobHandler = async (ctx, job) => {
  const loadId = typeof job.payload.loadId === "string" ? job.payload.loadId : "";
  const runId = typeof job.payload.runId === "string" ? job.payload.runId : job.id;
  const { data: existing } = await ctx.admin.from("hazmat_runs").select("id").eq("id", runId).maybeSingle();
  if (existing) return { loadId, runId, skipped: "run already recorded" };
  const flags = Array.isArray(job.payload.flags) ? job.payload.flags.filter((f): f is string => typeof f === "string") : [];
  await executeManualAnalysis(ctx.admin, job.org_id, loadId, runId, flags);
  return { loadId, runId };
};
