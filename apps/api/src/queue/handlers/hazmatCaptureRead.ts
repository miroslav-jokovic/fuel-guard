import { runCaptureRead } from "../../modules/hazmat/index.js";
import type { JobHandler } from "../types.js";
import { queueStopPlacardProposal } from "./stopPlacardProposal.js";

/**
 * `hazmat_capture_read` — a driver's own hazmat check reads its BOL through the document reader (LOAD-WIZARD-PLAN
 * W5). Payload `{ hazmatLoadId, requestedBy }`. The read's end queues the record's settling (`stop_placard_proposal`,
 * from `document_read`); a read reused from the same pages may already be done, so that one is queued from here.
 */
export const hazmatCaptureReadHandler: JobHandler = async (ctx, job) => {
  const hazmatLoadId = typeof job.payload.hazmatLoadId === "string" ? job.payload.hazmatLoadId : "";
  const requestedBy = typeof job.payload.requestedBy === "string" ? job.payload.requestedBy : "";
  if (!hazmatLoadId || !requestedBy) throw new Error("hazmat_capture_read job has no hazmatLoadId or requestedBy");
  const out = await runCaptureRead(ctx.admin, ctx.env, job.org_id, hazmatLoadId, requestedBy);
  if (out.outcome === "read_requested" && out.reused) await queueStopPlacardProposal(ctx.admin, ctx.env, job.org_id, out.readId);
  return { hazmatLoadId, ...out };
};
