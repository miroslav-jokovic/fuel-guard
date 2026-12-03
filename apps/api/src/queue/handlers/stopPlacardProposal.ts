import type { SupabaseClient } from "@supabase/supabase-js";
import { bolTieOut, stopReadVerdict, type BolTieOut, type StopReadVerdict } from "@silvicom/shared";
import type { Env } from "../../env.js";
import { driverScanOfRead, getRead } from "../../modules/document-reading/index.js";
import { captureOfRead, proposeStopPlacards, settleCaptureRead, type CaptureSettled, type StopProposalOutcome } from "../../modules/hazmat/index.js";
import { stopReadContext } from "../../modules/loads/index.js";
import { JobConflictError } from "../../modules/org/index.js";
import { dispatchJob } from "../dispatch.js";
import type { JobHandler } from "../types.js";

/**
 * `stop_placard_proposal` — once a read is done, if it is a driver's pickup BOL, judge it and propose its placards
 * (LOAD-WIZARD-PLAN W6b, D-LW7). Payload `{ readId }`.
 *
 * The composition root for three modules that do not import each other: document-reading says which driver-scan
 * photos the read was made of, loads says which stop and order they belong to, hazmat turns an accepted read into
 * the record a person approves. Between them sit the shared pure steps — W6b0's tie-out and W4's verdict.
 *
 * Queued for EVERY finished read (`queueStopPlacardProposal`, from `document_read`) and for a stop read that reused
 * an already-finished one (`stop_document_read`): the reader knows no consumer (D-DR1), so it cannot tell a stop's
 * read from an office upload — this job tells, in its first query, and ends there for anything else.
 *
 * W5: a read whose pages are a driver's own hazmat check (`hazmat_documents`, not a stop) settles that record instead
 * (`settleCaptureRead`) — on a FAILED read too, so a record is never left "Analyzing": `document_read` queues this job
 * for every finished read, done or failed, and a stop's failed read ends here as `read_not_done`, as before.
 *
 * Not here yet: the POD's verdict (it has no proposal; the missed-POD reminder is W8), and the verdict's way back
 * to the driver's stop screen ("retake page 2", W7). The verdict is returned in the job's stats meanwhile.
 * `declaredPages` is the driver's "how many pages?" answer (W3), posted with the pages since W7a (0706); an older
 * build's pages carry none, and the page check is then the paper's own "Page n of N" (`paper_page_complete`).
 */
export const STOP_PLACARD_PROPOSAL_JOB = "stop_placard_proposal" as const;

export type StopPlacardJobOutcome =
  | { outcome: "not_a_stop_read" | "not_a_pickup_bol" | "read_not_done"; readId: string }
  | { outcome: "capture"; readId: string; capture: CaptureSettled }
  | { outcome: "judged"; readId: string; stopId: string; verdict: StopReadVerdict; tieOut: BolTieOut; proposal: StopProposalOutcome };

export async function runStopPlacardProposal(admin: SupabaseClient, env: Env, orgId: string, readId: string): Promise<StopPlacardJobOutcome> {
  const scan = await driverScanOfRead(admin, orgId, readId);
  if (!scan) return { outcome: "not_a_stop_read", readId };
  const ctx = await stopReadContext(admin, orgId, scan.photoIds);
  if (!ctx) {
    const hazmatLoadId = await captureOfRead(admin, orgId, scan.photoIds);
    if (!hazmatLoadId) return { outcome: "not_a_stop_read", readId };
    return { outcome: "capture", readId, capture: await settleCaptureRead(admin, env, orgId, hazmatLoadId, readId, scan.imageCount) };
  }
  if (ctx.slot !== "bol" || ctx.stopKind !== "pickup") return { outcome: "not_a_pickup_bol", readId };

  const read = await getRead(admin, orgId, readId);
  // A query or page-signing failure is transient: throw, and the queue retries.
  if ("code" in read) throw new Error(`[stop-placards] read ${readId}: ${read.code}`);
  if (read.status !== "done") return { outcome: "read_not_done", readId };

  const tieOut = bolTieOut(read.evidence, ctx.order);
  const verdict = stopReadVerdict({
    slot: "bol", evidence: read.evidence, audit: read.paperAudit,
    declaredPages: ctx.declaredPages, imageCount: scan.imageCount, tieOut: tieOut.tieOut,
  });
  const proposal = await proposeStopPlacards(admin, env, orgId, {
    readId, status: read.status, result: read.result, evidence: read.evidence, verdict,
    loadId: ctx.loadId, vehicleId: ctx.vehicleId, trailerId: ctx.trailerId, driverId: ctx.driverId,
    plannedPickupAt: ctx.appointmentAt,
  });
  return { outcome: "judged", readId, stopId: ctx.stopId, verdict, tieOut, proposal };
}

/** Queue the job for a finished read. One per read (the dedup key); an already-queued one is not an error. */
export async function queueStopPlacardProposal(admin: SupabaseClient, env: Env, orgId: string, readId: string): Promise<void> {
  try {
    await dispatchJob(admin, env, STOP_PLACARD_PROPOSAL_JOB, { orgId, payload: { readId }, dedupKey: `${STOP_PLACARD_PROPOSAL_JOB}:${readId}` });
  } catch (e) {
    if (!(e instanceof JobConflictError)) throw e;
  }
}

export const stopPlacardProposalHandler: JobHandler = async (ctx, job) => {
  const readId = typeof job.payload.readId === "string" ? job.payload.readId : "";
  if (!readId) throw new Error("stop_placard_proposal job has no readId");
  return { ...(await runStopPlacardProposal(ctx.admin, ctx.env, job.org_id, readId)) };
};
