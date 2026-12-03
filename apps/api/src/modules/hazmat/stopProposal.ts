import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadDataset } from "@hazmat/data";
import { declaresLimitedQuantity } from "@hazmat/engine";
import {
  hmtRefsOfEvidence, readBolLines, stopPlacardDecision,
  type FieldEvidence, type HazmatLoadStatus, type StopPlacardDecision, type StopReadVerdict,
} from "@silvicom/shared";
import type { Env } from "../../env.js";
import { loginForDriver, notify } from "../messaging/index.js";
import { placardApproverFor } from "../loads/index.js";
import { startManualAnalysis } from "./hazmatAnalysis.js";
import { readEquipmentKind } from "./hazmatEquipment.js";
import { createLoad, linkDispatchLoad, transitionLoad } from "./hazmatLoads.js";
import { productsByRef } from "./hazmatProducts.js";

/**
 * A driver's accepted stop BOL read becomes a placard proposal on the HazmatGuard record (LOAD-WIZARD-PLAN W6b,
 * D-LW7). The proposal is not a new kind of thing: it is a `hazmat_loads` record carrying `source_read_id` (0704),
 * linked to the dispatch load, whose engine run is held for a person by `HAZMAT_PERSON_APPROVES_FLAG` — so the
 * reviewer queue, the notification to the trained reviewers (`notifyReviewersOfFlag`), the attested clear and the
 * driver's outcome push are HazmatGuard's own, already built and already tested.
 *
 * IDEMPOTENT. The record's id is derived from the read, so a replayed job finds the record it made
 * (`createLoad` ignores a duplicate id), and 0704's unique index refuses a second record for the same read under
 * any other id. Each later step looks at the record's status first and does only what is still undone.
 */

export interface StopProposalInput {
  readId: string;
  evidence: readonly FieldEvidence[];
  status: string;
  result: unknown;
  verdict: StopReadVerdict;
  loadId: string;
  vehicleId: string | null;
  trailerId: string | null;
  driverId: string | null;
  plannedPickupAt: string | null;
}

export type StopProposalOutcome =
  | { outcome: "no_hazmat" }
  | { outcome: "not_proposed"; why: Extract<StopPlacardDecision, { kind: "not_proposed" }>["why"] }
  | { outcome: "proposed"; hazmatLoadId: string; status: HazmatLoadStatus; linked: boolean; runId: string | null };

/** The read's record id: a UUID made from the read's, so the same read always names the same record. */
export function proposalIdFor(readId: string): string {
  const h = createHash("sha256").update(`hazmat-stop-proposal:${readId}`).digest("hex");
  // RFC 4122 shape, version 5-style nibble and variant bits, so `recordId()` validators accept it.
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${h.slice(18, 20)}-${h.slice(20, 32)}`;
}

/** The decision for a read: the shared verdict → lines → products → engine lines chain, with the trailer's type. */
export async function decideStopPlacards(admin: SupabaseClient, orgId: string, input: StopProposalInput): Promise<StopPlacardDecision> {
  const lines = readBolLines({ status: input.status, result: input.result, evidence: input.evidence }, { declaresLimitedQuantity });
  const dataset = loadDataset();
  const refs = hmtRefsOfEvidence(input.evidence);
  const products = refs.length ? productsByRef(dataset.entries, refs, dataset.marinePollutants) : [];
  const equipment = await readEquipmentKind(admin, orgId, { trailer_id: input.trailerId, vehicle_id: input.vehicleId });
  return stopPlacardDecision({ verdict: input.verdict, lines, products, trailerType: equipment.trailerType });
}

export async function proposeStopPlacards(
  admin: SupabaseClient, env: Env, orgId: string, input: StopProposalInput,
): Promise<StopProposalOutcome> {
  const decision = await decideStopPlacards(admin, orgId, input);
  if (decision.kind === "no_hazmat") return { outcome: "no_hazmat" };
  if (decision.kind === "not_proposed") return { outcome: "not_proposed", why: decision.why };

  const id = proposalIdFor(input.readId);
  const createdBy = input.driverId ? await loginForDriver(admin, orgId, input.driverId) : null;
  const created = await createLoad(admin, orgId, createdBy, {
    id,
    vehicleId: input.vehicleId, trailerId: input.trailerId, driverId: input.driverId,
    tankState: "loaded", carrierRelationship: "unknown",
    plannedPickupAt: input.plannedPickupAt,
    declaredLines: decision.engineLines,
    specialPermitNumbers: [], claimedNoPlacards: false, supersedesLoadId: null,
  }, { sourceReadId: input.readId });
  if ("error" in created) throw new Error(`[hazmat] stop proposal for read ${input.readId}: ${created.error}`);

  const { data: row, error } = await admin
    .from("hazmat_loads").select("status, load_id").eq("org_id", orgId).eq("id", id).maybeSingle();
  if (error) throw new Error(`hazmat_loads: ${error.message}`);
  if (!row) throw new Error(`[hazmat] stop proposal ${id} for read ${input.readId} was not written`);
  let status = (row as { status: HazmatLoadStatus }).status;

  // The dispatch load gets this record only through `link_hazmat_load` (0148), which refuses to take a load another
  // record already holds outside the supersede chain. A refusal leaves the proposal in the queue unlinked — the
  // reviewer still sees it, named by its read — and is reported, never forced.
  let linked = (row as { load_id: string | null }).load_id === input.loadId;
  if (!linked) {
    const link = await linkDispatchLoad(admin, orgId, id, input.loadId);
    linked = !("error" in link);
    if (!linked) console.warn(`[hazmat] stop proposal ${id} not linked to load ${input.loadId}: ${"error" in link ? link.error : ""}`);
  }

  if (status === "draft") {
    const t = await transitionLoad(admin, orgId, id, "submit");
    if ("error" in t) throw new Error(`[hazmat] stop proposal ${id} submit: ${t.error}`);
    status = t.to;
  }
  // Only a `submitted` record still waits for its first run; anything later already has one.
  const runId = status === "submitted" ? startManualAnalysis(admin, orgId, id, env).runId : null;
  if (runId) await notifyPlacardApprover(admin, orgId, id, input.loadId);
  return { outcome: "proposed", hazmatLoadId: id, status, linked, runId };
}

/**
 * D-LW15: the load's dispatcher is asked to approve, by name, the moment the proposal exists. The HazmatGuard
 * reviewers are told by the run's flag (`notifyReviewersOfFlag`) as for every record; this one is the person whose
 * load it is. Best-effort, like every hazmat notification: a push never fails the proposal, and the dedupe key makes a
 * replay one push. A load with no linked dispatcher leaves the reviewers as the only approvers.
 */
async function notifyPlacardApprover(admin: SupabaseClient, orgId: string, hazmatLoadId: string, loadId: string): Promise<void> {
  const userId = await placardApproverFor(admin, orgId, loadId).catch(() => null);
  if (!userId) return;
  await notify(admin, {
    orgId, userId, category: "hazmat_review",
    title: "Approve placards for your load",
    body: "The driver scanned the BOL. Check the proposed placards against the paper and approve them.",
    severity: "warning", entityType: "hazmat_load", entityId: hazmatLoadId,
    dedupeKey: `hazmat_placard_approver:${hazmatLoadId}`,
  }).catch(() => null);
}
