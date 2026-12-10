import type { SupabaseClient } from "@supabase/supabase-js";
import { fleetpalIssueCreateSchema, fleetpalIssueMarker, fleetpalIssueRequestSchema, fleetpalIssueSchema } from "@silvicom/shared";
import { proveRecordApproval } from "./approval.js";
import { outcomeOfStop, read360, WriteStop, type FleetpalWriteOutcome } from "./outcome.js";
import type { BreakdownForIssue, BreakdownIssuePort, FleetpalWriter } from "./ports.js";
import { create, lookup, one } from "./steps.js";
import { fleetpalUnitOf } from "./targets.js";

/**
 * `fleetpal.create_issue` (REPAIR-WORKER-PLAN D-RW36, D-RW55): a breakdown case a person decided "can wait" becomes a
 * FleetPal issue on its unit. It is written from the CASE, not from a 360 repair work order: an issue needs no work
 * order (D-RW36), and the name, description, component, unit and priority are what was approved on the case.
 *
 * ── THE SAME PROOF AS AN ORDER'S (D-RW41) ─────────────────────────────────────────────────────────
 * Before any FleetPal call the executor proves, through `proveRecordApproval` (the one rule `fleetpal.open_work_order`
 * uses): the case names an approver; its version is the planned one plus only this run's own recorded acts; the
 * approver still holds `maintenance.approve_work_orders` in this org. Then, as every FleetPal write: look up first
 * (FleetPal takes no idempotency key, M16), create at most once, record the id on the case before returning.
 *
 * ── ⚠ NOTHING IS SENT TODAY ──────────────────────────────────────────────────────────────────────
 * `BreakdownIssuePort` is typed only; MAIN adapts it to lane R's reader after 0753, and no FleetPal write leaves 360
 * before RB1 + RB8 + the owner's look at each request (RW-F0). Until then this runs against a recorder.
 */

export interface FleetpalIssueDeps {
  admin: SupabaseClient;
  breakdowns: BreakdownIssuePort;
  /** This org's FleetPal writer, or null when the org has no enabled key. */
  writerFor: (orgId: string) => Promise<FleetpalWriter | null>;
  now?: () => Date;
}

type Gate = { ok: true; breakdown: BreakdownForIssue; unit: string; approvedBy: string; approvedVersion: number } | { ok: false; reason: string };

/**
 * The parse, the case read, the approval proof and the pre-write check (the case's name, component and priority,
 * and exactly one FleetPal unit) — everything the write and Shadow's precheck both ask (F#3), read-only. A failed
 * read throws; it is not a refusal.
 */
export async function gateFleetpalIssue(deps: Pick<FleetpalIssueDeps, "admin" | "breakdowns">, orgId: string, request: unknown): Promise<Gate> {
  const parsed = fleetpalIssueRequestSchema.safeParse(request);
  if (!parsed.success) return { ok: false, reason: `bad_request: ${parsed.error.issues[0]?.message ?? "invalid"}` };
  const { breakdownId, runId, version } = parsed.data;
  const breakdown = await read360("breakdown case", () => deps.breakdowns.read(orgId, breakdownId));
  if (!breakdown) return { ok: false, reason: "case_not_found" };
  const ownActs = await read360("breakdown case approval", () => deps.breakdowns.readApproval(orgId, breakdownId, runId));
  const facts = ownActs ? { approvedBy: breakdown.approvedBy, version: breakdown.version, recordedByRun: ownActs.recordedByRun } : null;
  const proof = await proveRecordApproval(deps.admin, orgId, "case", facts, version);
  if (!proof.ok) return proof;
  // 0753 holds the name to 1–150 characters; asked again so a name FleetPal would refuse, or that we would have to
  // cut, stops the write before FleetPal rather than sending words nobody approved (R#5).
  const name = breakdown.name.trim();
  if (!name) return { ok: false, reason: "case_missing_name" };
  if (name.length > 150) return { ok: false, reason: `case_name_too_long: ${name.length} characters, FleetPal takes 150` };
  if (!breakdown.componentFleetpalId) return { ok: false, reason: "case_missing_component" };
  if (!breakdown.priority) return { ok: false, reason: "case_missing_priority" };
  let unit: string;
  try {
    unit = await fleetpalUnitOf(deps.admin, orgId, breakdown.unit);
  } catch (e) {
    if (e instanceof WriteStop) return { ok: false, reason: e.reason };
    throw e;
  }
  return { ok: true, breakdown, unit, approvedBy: proof.approvedBy, approvedVersion: proof.approvedVersion };
}

export async function runFleetpalIssue(deps: FleetpalIssueDeps, call: { orgId: string; request: unknown }): Promise<FleetpalWriteOutcome> {
  const now = (deps.now ?? (() => new Date()))();
  const wrote: string[] = [];
  try {
    const gate = await gateFleetpalIssue(deps, call.orgId, call.request);
    if (!gate.ok) return { kind: "refused", reason: gate.reason };
    const fleetpal = await deps.writerFor(call.orgId);
    if (!fleetpal) return { kind: "refused", reason: "fleetpal_not_connected" };
    const { runId } = fleetpalIssueRequestSchema.parse(call.request);
    const issueId = await ensureIssue({ deps, orgId: call.orgId, runId, fleetpal, now, wrote }, gate.breakdown, gate.unit);
    return { kind: "done", ids: { issueId }, wrote: [...wrote], approvedBy: gate.approvedBy, approvedVersion: gate.approvedVersion };
  } catch (e) {
    return outcomeOfStop(e, wrote, now);
  }
}

interface IssueRun {
  deps: Pick<FleetpalIssueDeps, "admin" | "breakdowns">;
  orgId: string;
  runId: string;
  fleetpal: FleetpalWriter;
  now: Date;
  wrote: string[];
}

/**
 * The issue for the case's unit: found by the case's marker among the unit's issues, else created once, then recorded
 * on the case. Name and description are the ones a person approved (0753), sent as they are with our marker after the
 * description; the component and priority the case's — the gate has already refused a case missing one, and found
 * its one FleetPal unit.
 */
async function ensureIssue(run: IssueRun, breakdown: BreakdownForIssue, unit: string): Promise<string> {
  const marker = fleetpalIssueMarker(breakdown.id);
  const found = one(
    (await lookup(run, () => run.fleetpal.walk("/v1/issues/", fleetpalIssueSchema, { unit }))).filter((i) => i.description.includes(marker)),
    "issue",
  );
  const body = fleetpalIssueCreateSchema.parse({
    unit,
    name: breakdown.name.trim(),
    description: `${breakdown.description.trim()} ${marker}`.trim(),
    priority: breakdown.priority,
    component: breakdown.componentFleetpalId,
  });
  const id = found ? found.id : (await create(run, "issue", () => run.fleetpal.send("POST", "/v1/issues", body, fleetpalIssueSchema))).id;
  const answer = await run.deps.breakdowns.record(run.orgId, run.runId, breakdown.id, id);
  if ("refused" in answer) throw new Error(`case_record_refused: ${answer.code}: ${answer.message}`);
  return id;
}
