// The `repairs` playbook's runtime, worker and run starter (REPAIR-WORKER-PLAN RW-R3): what only the API can do
// around the pure declaration (`repairsPlaybook`, `repairsWorkerCard` in packages/shared). A run's subject IS the
// breakdown case; the gate reads the case each cycle, the worker reads the research once per turn (`prepare`).
//
// ── NOT WIRED, ON PURPOSE (ships switched off) ──────────────────────────────────────────────────────────────────
// Nothing here is called until MAIN adds two lines (they are in RW-R3's PR body): the runtime in `opsRegistry.ts`'s
// `opsPlaybooks`, and `startRepairsRuns` in the five-minute pass. Even then: no `ops_playbook_settings` row exists for
// `repairs` (off), the `roadrepair` module is off (D-RW18), and `worker:` is handed to the runtime only by
// `repairsRuntime(readCase, worker)` — the labelled replay's recordings come first (D-RW13), as idling's did.
//
// ── ONE RUN PER CASE VERSION ───────────────────────────────────────────────────────────────────────────────────
// The run's source is the case at its `updatedAt`: 0740's `breakdown_record_signal` and every person's act move it,
// so a new signal on an open case is a new question and gets a new run, while a case nothing touched never starts a
// second one (`startSourceRuns` refuses a source that already had a decided run). A turn writes nothing to the case.
import { driverMessageTemplateKey, notifyDriverAction, REPAIRS_CASE_NOT_FOUND, REPAIRS_WORKER_READ_TOOLS, repairsCaseSignals, repairsPlaybook, repairsResolved, repairsWorkerCard, type BreakdownDetail, type BreakdownSummary, type OpsReadToolDef, type RepairsCaseFacts, type RepairsFacts, type RepairsHold, type RepairsRunFacts } from "@silvicom/shared";
import { z } from "zod";
import type { OpsPlannedAction, OpsRunRow, OpsStore, OpsWorkerActionTool, OpsWorkerRuntime, PlaybookRuntime } from "../../../modules/ops/index.js";
import { playbookMessageId } from "../messageId.js";
import { startSourceRuns, type LiveSource } from "../sourceRuns.js";
import { repairsSystemPrompt } from "./prompt.js";

export const REPAIRS_SOURCE_KIND = "breakdown";
export const REPAIRS_SUBJECT_KIND = "breakdown";
/** A case version that failed its run (a crash, a switch) is started again, at most this often. */
export const REPAIRS_MAX_RUNS_PER_SOURCE = 2;

export type ReadRepairsCase = (orgId: string, breakdownId: string) => Promise<BreakdownDetail | null>;
export type GatherRepairsResearch = (orgId: string, breakdownId: string, now: Date) => Promise<RepairsFacts | null>;

export function repairsCaseFactsOf(c: BreakdownDetail | null): RepairsCaseFacts {
  if (!c) return REPAIRS_CASE_NOT_FOUND;
  return {
    found: true, status: c.status, closeReason: c.closeReason, unitKind: c.unitKind, openedAt: c.createdAt, openedFrom: c.openedFrom,
    chips: c.problemChips, note: c.problemNote, canMove: c.canMove, loaded: c.loaded, hazmat: c.hazmat, reeferRunning: c.reeferRunning,
    signals: repairsCaseSignals(c.events),
  };
}

/** The driver's message: maintenance's category (D-ORC37), keyed by the run so a replay sends nothing twice (D-ORC14). */
export const REPAIRS_MESSAGE_TEMPLATE = driverMessageTemplateKey("maintenance", "repairs.update");
export const repairsMessageId = (runId: string): string => playbookMessageId(`repairs:${runId}:driver`);

export const repairsNotifyTool: OpsWorkerActionTool<RepairsRunFacts> = {
  key: notifyDriverAction.key,
  description:
    "Message the truck's driver in the app and by text, together: what happens next with the problem on this case, in plain words. Write the body only; the carrier's name and how to stop texts are added for you. The truck's number goes through the {truck} slot, never typed, and no other figure is written. Once per turn, and only after you decided.",
  input: z.object({ text: z.string() }).strict() as z.ZodType<Record<string, unknown>>,
  messageField: "text",
  plan(input, f: RepairsRunFacts, run: OpsRunRow): OpsPlannedAction {
    const driverId = f.research?.unit.driverId ?? null;
    return {
      stepKey: "w_notify_driver",
      capability: notifyDriverAction.key,
      // No driver on the roster: the request carries none and the action's input refuses it — a message never goes
      // to a guessed driver (a trailer's hauling driver is not known yet, RW-R2's BLOCKED-ON).
      request: { driverId, text: String(input.text), messageId: repairsMessageId(run.id), runId: run.id, templateKey: REPAIRS_MESSAGE_TEMPLATE },
      driverId,
    };
  },
};

const caseLine = (f: RepairsRunFacts): string => {
  const c = f.case;
  const unit = `${c.unitKind ?? "unit"} ${f.research?.unit.unitNumber ?? "(number not known)"}`;
  const newest = c.signals[c.signals.length - 1];
  return `A breakdown case is open on ${unit}, opened from ${c.openedFrom ?? "?"}${newest ? `; its newest signal: ${newest.words}` : ""}. Read what you need, then decide its next step.`;
};

export function repairsWorker(gather: GatherRepairsResearch): OpsWorkerRuntime<RepairsRunFacts> {
  return {
    card: repairsWorkerCard,
    system: repairsSystemPrompt,
    opening: (f) => (f.case.status === "open" ? caseLine(f) : "This breakdown case is no longer open."),
    readTools: REPAIRS_WORKER_READ_TOOLS.map((t) => ({ def: t.def as unknown as OpsReadToolDef<Record<string, unknown>>, read: t.read })),
    actionTools: [repairsNotifyTool],
    async prepare(f, run, now) {
      if (!run.subject_id || !f.case.found) return f;
      return { ...f, research: await gather(run.org_id, run.subject_id, now) };
    },
  };
}

export function repairsRuntime(readCase: ReadRepairsCase, worker?: OpsWorkerRuntime<RepairsRunFacts>): PlaybookRuntime<RepairsRunFacts, RepairsHold> {
  return {
    contract: repairsPlaybook,
    ...(worker ? { worker } : {}),
    async gather(orgId: string, run: OpsRunRow) {
      const c = run.subject_id ? await readCase(orgId, run.subject_id) : null;
      // Our own table, read now: the playbook declares no fact with a freshness bound, so none is dated.
      return { facts: { case: repairsCaseFactsOf(c), research: null }, observedAt: {} };
    },
    resolved: repairsResolved,
    // No code rule decides a repair (D-RW3 (3)): the fallback plans nothing, and the second cycle hands the case to a
    // person (`maxAttempts: 1` → attempts_exhausted).
    plan: () => [],
    // What the decision reads: the case's state and how many signals it has, not the research's clock.
    decisionFacts: (f) => ({ found: f.case.found, status: f.case.status, signals: f.case.signals.length }),
  };
}

/** Every OPEN case (nobody moved it on) as the engine's live signals: one run per case version. */
export function liveRepairCases(cases: readonly BreakdownSummary[]): LiveSource[] {
  return cases
    .filter((c) => c.status === "open")
    .map((c) => ({
      sourceId: `${c.id}@${c.updatedAt}`,
      subjectKind: REPAIRS_SUBJECT_KIND,
      subjectId: c.id,
      // A truck case is the truck's (pilot and holdout lists read it); a trailer case names no truck yet (RW-R2).
      vehicleId: c.unitKind === "truck" ? c.vehicleId : null,
      since: c.updatedAt,
    }));
}

/** The run starter for one org: a run per open case version, none twice (`startSourceRuns`; off = nothing started). */
export async function startRepairsRuns(store: OpsStore, orgId: string, cases: readonly BreakdownSummary[]): Promise<{ started: number }> {
  return startSourceRuns(store, orgId, repairsPlaybook, REPAIRS_SOURCE_KIND, REPAIRS_MAX_RUNS_PER_SOURCE, liveRepairCases(cases));
}
