import { runStopDocumentRead } from "../../modules/loads/index.js";
import type { JobHandler } from "../types.js";
import { queueStopPlacardProposal } from "./stopPlacardProposal.js";

/**
 * `stop_document_read` — file one stop slot's scanned pages as reader sources, assemble them in capture
 * order and request their read (LOAD-WIZARD-PLAN D-LW1, W1). Payload `{ stopId, slot, requestedBy }`,
 * written by the driver's stop routes after the stop function recorded the photos. Idempotent; a
 * refusal is a result in the job's stats, a Storage or query failure throws and is retried.
 */
export const stopDocumentReadHandler: JobHandler = async (ctx, job) => {
  const p = job.payload;
  const stopId = typeof p.stopId === "string" ? p.stopId : "";
  const slot = typeof p.slot === "string" ? p.slot : "";
  const requestedBy = typeof p.requestedBy === "string" ? p.requestedBy : "";
  if (!stopId || !slot || !requestedBy) throw new Error("stop_document_read job has no stopId, slot or requestedBy");
  const out = await runStopDocumentRead(ctx.admin, ctx.env, job.org_id, { stopId, slot, requestedBy });
  // A reused read may already be done, and then no `document_read` job runs to queue the proposal (W6b). The
  // proposal job checks the read's status itself, so queueing one for a read still in flight costs one query.
  if (out.outcome === "read_requested" && out.reused) await queueStopPlacardProposal(ctx.admin, ctx.env, job.org_id, out.readId);
  return { ...out };
};
