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
import { driverMessageTemplateKey, notifyDriverAction, REPAIRS_AT_SHOP, REPAIRS_CASE_NOT_FOUND, repairsClosesOnCompletion, REPAIRS_DRIVER_SENT_REASON, REPAIRS_HAND_OFF_ACTION, REPAIRS_HAND_OFF_STEP, REPAIRS_WORKER_READ_TOOLS, repairsCaseSignals, repairsPlaybook, repairsResolved, repairsWorkerCard, type BreakdownDetail, type BreakdownSummary, type OpsReadToolDef, type RepairsCaseFacts, type RepairsDeskSubject, type RepairsFacts, type RepairsHold, type RepairsRunFacts } from "@silvicom/shared";
import { repairsProposeIssueTool } from "./proposeIssue.js";
import { repairsChooseShopTool, repairsDraftWorkOrderTool, repairsSendDriverTool } from "./shopNow.js";
import { repairsClosePlan } from "./closeLoop.js";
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
/** RW-R5 slice 1: per case, its newest completed 360 order (`readCompletedOrdersForCases`). */
export type ReadCompletedOrders = (orgId: string, breakdownIds: readonly string[]) => Promise<Map<string, string>>;
/** A unit's Samsara id and number by its roster id (roster's `readUnitSamsaraId`); null when the org holds no such unit. */
export type ReadRepairsUnit = (orgId: string, unit: { kind: "truck" | "trailer"; id: string }) => Promise<{ samsaraId: string | null; unitNumber: string | null } | null>;
/** How far back the playbook's own closed desk case on the unit is re-opened rather than a new one opened (D-ORC8). */
const HAND_OFF_WINDOW_DAYS = 1;
export type GatherRepairsResearch = (orgId: string, breakdownId: string, now: Date) => Promise<RepairsFacts | null>;

/**
 * RW-R4 (D-RW78): the 360 order a person approved for the case — the newest `linked_repair_work_order` event (0772,
 * written by lane W's approve route through `linkRepairWorkOrder`), or null.
 */
export function approvedOrderOf(events: BreakdownDetail["events"]): string | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.kind !== "linked_repair_work_order") continue;
    const id = (e.payload as { repair_work_order_id?: unknown }).repair_work_order_id;
    if (typeof id === "string" && id) return id;
  }
  return null;
}

export function repairsCaseFactsOf(c: BreakdownDetail | null): RepairsCaseFacts {
  if (!c) return REPAIRS_CASE_NOT_FOUND;
  return {
    found: true, version: c.version, status: c.status, chosenShopId: c.chosenShopId, approvedOrderId: approvedOrderOf(c.events), closeReason: c.closeReason, unitKind: c.unitKind, openedAt: c.createdAt, openedFrom: c.openedFrom,
    chips: c.problemChips, note: c.problemNote, canMove: c.canMove, loaded: c.loaded, hazmat: c.hazmat, reeferRunning: c.reeferRunning,
    signals: repairsCaseSignals(c.events),
  };
}

/** The driver's message: maintenance's category (D-ORC37), keyed by the run so a replay sends nothing twice (D-ORC14). */
export const REPAIRS_MESSAGE_TEMPLATE = driverMessageTemplateKey("maintenance", "repairs.update");
export const repairsMessageId = (runId: string): string => playbookMessageId(`repairs:${runId}:driver`);

/**
 * The truck whose pilot and holdout lists govern the driver text (D-RW65, audit R#1): the truck whose driver it goes
 * to. A truck case is the truck's; a trailer case is its HAULING truck's — the same pairing gather read the driver
 * from and the detectors judge the case on (R#4), so one truck decides the case and the text. No hauling truck, or no
 * research this turn, is `null`: the engine then keeps this driver-facing action at watch (`effectiveMode`'s
 * `driverFacing`), never the run's own null vehicle, which used to skip the lists and send at the org's full mode.
 */
export function repairsPilotVehicleId(f: RepairsRunFacts): string | null {
  const unit = f.research?.unit;
  if (!unit) return null;
  return unit.kind === "truck" ? unit.id : (unit.haulingTruck?.id ?? null);
}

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
      // to a guessed driver. A trailer's driver is its hauling truck's (`gather.ts`, `readTrailersOnLoads`).
      request: { driverId, text: String(input.text), messageId: repairsMessageId(run.id), runId: run.id, templateKey: REPAIRS_MESSAGE_TEMPLATE },
      driverId,
      pilotVehicleId: repairsPilotVehicleId(f),
    };
  },
};

/**
 * The hand-off to a person (shared `repairs.ts`, "how a person decides reaches a person"): the playbook's case on the
 * maintenance desk, on the unit. The gate acts only with a desk subject, so `desk` is set whenever this is planned.
 */
export function repairsHandOff(f: RepairsRunFacts, run: OpsRunRow): OpsPlannedAction {
  const desk = f.desk;
  return {
    stepKey: REPAIRS_HAND_OFF_STEP,
    capability: REPAIRS_HAND_OFF_ACTION,
    request: {
      playbookKey: repairsPlaybook.key,
      engineCase: null,
      category: repairsPlaybook.caseCategory,
      severity: repairsPlaybook.severityOf(f),
      subjectKind: desk?.kind ?? f.case.unitKind,
      subjectKey: desk?.samsaraId ?? "",
      subjectName: desk?.name ?? null,
      // 0695's source kinds name live feeds; a breakdown case is none of them, and the run's subject points at it.
      source: null,
      runId: run.id,
      at: f.case.signals[f.case.signals.length - 1]?.at ?? f.case.openedAt ?? new Date(0).toISOString(),
      windowDays: HAND_OFF_WINDOW_DAYS,
    },
    driverId: null,
  };
}

export const repairsHandOffTool: OpsWorkerActionTool<RepairsRunFacts> = {
  key: REPAIRS_HAND_OFF_ACTION,
  description:
    "Put this breakdown case on the maintenance desk for a person: call it BEFORE you decide escalate (shop_now, tow, or anything you cannot decide). Without it nobody is told. Takes nothing; the unit is the case's own.",
  input: z.object({}).strict() as z.ZodType<Record<string, unknown>>,
  plan: (_input, f, run) => repairsHandOff(f, run),
};

const caseLine = (f: RepairsRunFacts): string => {
  const c = f.case;
  const unit = `${c.unitKind ?? "unit"} ${f.research?.unit.unitNumber ?? "(number not known)"}`;
  const newest = c.signals[c.signals.length - 1];
  return `A breakdown case is open on ${unit}, opened from ${c.openedFrom ?? "?"}${newest ? `; its newest signal: ${newest.words}` : ""}. Read what you need, then decide its next step.`;
};

/**
 * D-RW79 (MAIN's Q9 ruling, orders-v 14): `driver_sent` closes the run only when the case's record shows THIS run's own
 * send — 0772's `sent_to_driver` event, which names the run — read again at the decision, never the model's word. The
 * other legit reasons are the card list's alone, as before.
 */
export async function confirmRepairsLegit(readCase: ReadRepairsCase, reason: string, run: OpsRunRow): Promise<string | null> {
  if (reason !== REPAIRS_DRIVER_SENT_REASON) return null;
  const c = run.subject_id ? await readCase(run.org_id, run.subject_id) : null;
  const sent = c?.events.some((e) => e.kind === "sent_to_driver" && (e.payload as { run_id?: unknown }).run_id === run.id);
  return sent
    ? null
    : "driver_sent needs roadrepair.send_driver to have succeeded in this run, and the case does not show it. Hand the case to a person (followups.open_case, then escalate).";
}

export function repairsWorker(gather: GatherRepairsResearch, readCase?: ReadRepairsCase): OpsWorkerRuntime<RepairsRunFacts> {
  return {
    card: repairsWorkerCard,
    system: repairsSystemPrompt,
    opening: (f) =>
      f.case.status === "open"
        ? caseLine(f)
        : f.case.status === "shop_chosen"
          ? "A person approved the work order at the shop chosen on this breakdown case. Read the_case and chosen_shop, tell the driver where to go, then record it."
          : "This breakdown case is no longer open.",
    readTools: REPAIRS_WORKER_READ_TOOLS.map((t) => ({ def: t.def as unknown as OpsReadToolDef<Record<string, unknown>>, read: t.read })),
    actionTools: [repairsNotifyTool, repairsHandOffTool, repairsProposeIssueTool, repairsChooseShopTool, repairsDraftWorkOrderTool, repairsSendDriverTool],
    async prepare(f, run, now) {
      if (!run.subject_id || !f.case.found) return f;
      return { ...f, research: await gather(run.org_id, run.subject_id, now) };
    },
    // Without a reader `driver_sent` cannot be shown, so it is refused (no reader = nothing confirmed).
    // RW-R5 slice 1: a completed order is a fact, not a judgement — the code rule closes the case, no model is woken.
    skipTurn: (f) => repairsClosesOnCompletion(f),
    confirmLegit: (reason, run) => (readCase ? confirmRepairsLegit(readCase, reason, run) : Promise.resolve(reason === REPAIRS_DRIVER_SENT_REASON ? "driver_sent cannot be confirmed here; hand the case to a person." : null)),
  };
}

/** The open case's unit as the desk names it, or null (no unit, or never matched to Samsara). */
async function deskSubjectOf(readUnit: ReadRepairsUnit, orgId: string, c: BreakdownDetail | null): Promise<RepairsDeskSubject | null> {
  // RW-R4 (D-RW78): a chosen shop is still the worker's to tell the driver about, once a person approved its order.
  if (!c || (c.status !== "open" && c.status !== "shop_chosen")) return null;
  const id = c.unitKind === "truck" ? c.vehicleId : c.trailerId;
  if (!id) return null;
  const u = await readUnit(orgId, { kind: c.unitKind, id });
  return u?.samsaraId ? { kind: c.unitKind, samsaraId: u.samsaraId, name: u.unitNumber ? `${c.unitKind === "truck" ? "Truck" : "Trailer"} ${u.unitNumber}` : null } : null;
}

export function repairsRuntime(
  readCase: ReadRepairsCase,
  readUnit: ReadRepairsUnit,
  worker?: OpsWorkerRuntime<RepairsRunFacts>,
  readCompleted?: ReadCompletedOrders,
): PlaybookRuntime<RepairsRunFacts, RepairsHold> {
  return {
    contract: repairsPlaybook,
    ...(worker ? { worker } : {}),
    async gather(orgId: string, run: OpsRunRow) {
      const c = run.subject_id ? await readCase(orgId, run.subject_id) : null;
      // Our own tables, read now: the playbook declares no fact with a freshness bound, so none is dated. A failed read
      // throws, and the runner records the cycle as failed — never "nothing to do".
      // RW-R5 slice 1: a case at a shop reads whether its order completed — the fact that closes it.
      const completedOrderId = c && readCompleted && REPAIRS_AT_SHOP.includes(c.status) ? ((await readCompleted(orgId, [c.id])).get(c.id) ?? null) : null;
      const facts = { case: { ...repairsCaseFactsOf(c), completedOrderId }, desk: await deskSubjectOf(readUnit, orgId, c), research: null };
      return { facts, observedAt: {} };
    },
    resolved: repairsResolved,
    // No code rule decides a repair (D-RW3 (3)): the fallback only hands the case to a person — the desk case — and the
    // second cycle is `attempts_exhausted` on it (`maxAttempts: 1`), which pulls the ladder's first rung forward.
    // RW-R5 slice 1 is no decision but a fact: a completed order closes the case it was drafted for.
    plan: (f, run) => [repairsClosesOnCompletion(f) ? (repairsClosePlan(f, run) ?? repairsHandOff(f, run)) : repairsHandOff(f, run)],
    // What the decision reads: the case's state and how many signals it has, not the research's clock.
    decisionFacts: (f) => ({ found: f.case.found, status: f.case.status, signals: f.case.signals.length, desk: f.desk?.samsaraId ?? null }),
  };
}

/** Every OPEN case (nobody moved it on) as the engine's live signals: one run per case version. */
export function liveRepairCases(cases: readonly BreakdownSummary[], completed: ReadonlyMap<string, string> = new Map()): LiveSource[] {
  return cases
    // RW-R4 (D-RW78): a `shop_chosen` version too — a person's approval links the order and moves the case, which
    // starts the run that tells the driver; without the link its gate holds `order_not_approved` at no cost.
    // RW-R5 slice 1: and a case at a shop whose order completed — the completion moves no case column, so the order
    // is in the source id: a new run per (case version, completed order), none twice.
    .filter((c) => c.status === "open" || c.status === "shop_chosen" || (REPAIRS_AT_SHOP.includes(c.status) && completed.has(c.id)))
    .map((c) => ({
      sourceId: completed.has(c.id) && REPAIRS_AT_SHOP.includes(c.status) ? `${c.id}@${c.updatedAt}~wo:${completed.get(c.id)}` : `${c.id}@${c.updatedAt}`,
      subjectKind: REPAIRS_SUBJECT_KIND,
      subjectId: c.id,
      // A truck case is the truck's (pilot and holdout lists read it). A trailer case's run names no truck: its driver
      // text names its own — the hauling truck, read when the run plans it (`repairsPilotVehicleId`, D-RW65).
      vehicleId: c.unitKind === "truck" ? c.vehicleId : null,
      since: c.updatedAt,
    }));
}

/** The run starter for one org: a run per open case version, none twice (`startSourceRuns`; off = nothing started). */
export async function startRepairsRuns(store: OpsStore, orgId: string, cases: readonly BreakdownSummary[], completed: ReadonlyMap<string, string> = new Map()): Promise<{ started: number }> {
  return startSourceRuns(store, orgId, repairsPlaybook, REPAIRS_SOURCE_KIND, REPAIRS_MAX_RUNS_PER_SOURCE, liveRepairCases(cases, completed));
}
