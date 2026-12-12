// The `repairs_checkback` playbook's runtime, executor and run starter (RW-R5 slice 2; MAIN ruling D-RW85; owner's
// text O12): what only the API can do around the pure declaration in packages/shared (`repairsCheckbackPlaybook`) —
// read the case, the truck and this run's text and answer; plan the text, the reopen or the hand-off; start one run per
// repaired close. The subject of a run is the breakdown case.
import {
  REPAIRS_CHECKBACK_HAND_OFF_STEP,
  REPAIRS_CHECKBACK_POLICY,
  REPAIRS_CHECKBACK_REOPEN_STEP,
  REPAIRS_CHECKBACK_REOPEN_WHY,
  REPAIRS_CHECKBACK_SEND_STEP,
  REPAIRS_CHECKBACK_TEMPLATE,
  REPAIRS_CHECKBACK_AFTER_MS,
  REPAIRS_CHECKBACK_WITHIN_MS,
  REPAIRS_HAND_OFF_ACTION,
  notifyDriverAction,
  reopenBreakdownAction,
  repairsCheckbackPlaybook,
  repairsCheckbackResolved,
  repairsCheckbackStep,
  repairsCheckbackText,
  type BreakdownDetail,
  type BreakdownSummary,
  type RepairsCheckbackFacts,
  type RepairsCheckbackHold,
} from "@silvicom/shared";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { OpsActionExecutor, OpsPlannedAction, OpsRunRow, OpsStore, PlaybookRuntime } from "../../../modules/ops/index.js";
import type { RunTextReply } from "../../../modules/messaging/index.js";
import { isBreakdownFailure, reopenBreakdownAsPolicy } from "../../../modules/roadrepair/index.js";
import { playbookMessageId } from "../messageId.js";
import { startSourceRuns, type LiveSource } from "../sourceRuns.js";

/** A run's source is the close (`<case>~checkback@<closed_at>`); its subject is the case, as the road worker's. */
export const REPAIRS_CHECKBACK_SOURCE_KIND = "breakdown_close";
export const REPAIRS_CHECKBACK_SUBJECT_KIND = "breakdown";
/** D-RW85: one message per close — one run per source, never a second. */
export const REPAIRS_CHECKBACK_MAX_RUNS_PER_SOURCE = 1;
/** How many days back a closed desk case of this playbook may be re-opened by the next unclear answer (D-ORC8). */
const HAND_OFF_WINDOW_DAYS = 7;

export const repairsCheckbackMessageId = (runId: string): string => playbookMessageId(`repairs_checkback:${runId}:driver`);

export interface RepairsCheckbackDeps {
  readCase(orgId: string, id: string): Promise<BreakdownDetail | null>;
  /** The truck as the roster has it now (`readFleetIdentities`); null when not on it. */
  readTruck(orgId: string, vehicleId: string): Promise<{ unitNumber: string; driverId: string | null } | null>;
  /** The truck's Samsara id, the desk's key for a hand-off (0653); null when it has none. */
  readSamsaraId(orgId: string, vehicleId: string): Promise<string | null>;
  /** This run's check-back text and the driver's first answer (messaging `readRunTextReply`). */
  readReply(orgId: string, runId: string): Promise<RunTextReply>;
}

export async function gatherRepairsCheckback(d: RepairsCheckbackDeps, orgId: string, run: OpsRunRow, at: Date): Promise<RepairsCheckbackFacts> {
  const c = run.subject_id ? await d.readCase(orgId, run.subject_id) : null;
  const vehicleId = c?.unitKind === "truck" ? c.vehicleId : null;
  const [truck, samsaraId, replied] = await Promise.all([
    vehicleId ? d.readTruck(orgId, vehicleId) : null,
    vehicleId ? d.readSamsaraId(orgId, vehicleId) : null,
    d.readReply(orgId, run.id),
  ]);
  return {
    at: at.toISOString(),
    case: {
      found: !!c,
      status: c?.status ?? null,
      closeReason: c?.closeReason ?? null,
      closedAt: c?.closedAt ?? null,
      version: c?.version ?? null,
      unitKind: c?.unitKind ?? null,
      vehicleId,
    },
    truck: truck ? { unitNumber: truck.unitNumber, driverId: truck.driverId, samsaraId } : null,
    sentAt: replied.sentAt,
    reply: replied.reply,
  };
}

/** The one act this cycle takes, per `repairsCheckbackStep`; the gate has already said the facts allow it. */
export function repairsCheckbackPlan(f: RepairsCheckbackFacts, run: OpsRunRow): readonly OpsPlannedAction[] {
  const step = repairsCheckbackStep(f);
  if (step === "send") {
    const driverId = f.truck?.driverId ?? null;
    return [
      {
        stepKey: REPAIRS_CHECKBACK_SEND_STEP,
        capability: notifyDriverAction.key,
        // The owner's words with the truck's number (O12); the line frames them (carrier's name, STOP sentence).
        request: { driverId, text: repairsCheckbackText(f.truck?.unitNumber ?? ""), messageId: repairsCheckbackMessageId(run.id), runId: run.id, templateKey: REPAIRS_CHECKBACK_TEMPLATE },
        driverId,
        // D-RW65: the truck's pilot and holdout lists decide this driver-facing text.
        pilotVehicleId: f.case.vehicleId,
      },
    ];
  }
  if (step === "reopen") {
    if (f.case.version === null) return [];
    return [
      {
        stepKey: REPAIRS_CHECKBACK_REOPEN_STEP,
        capability: reopenBreakdownAction.key,
        request: { breakdownId: run.subject_id, version: f.case.version, runId: run.id, why: REPAIRS_CHECKBACK_REOPEN_WHY },
        driverId: null,
      },
    ];
  }
  return [
    {
      stepKey: REPAIRS_CHECKBACK_HAND_OFF_STEP,
      capability: REPAIRS_HAND_OFF_ACTION,
      // The person reads the driver's words on the desk case's messages (`readCaseCommunications`: the driver's texts).
      request: {
        playbookKey: repairsCheckbackPlaybook.key,
        engineCase: null,
        category: repairsCheckbackPlaybook.caseCategory,
        severity: repairsCheckbackPlaybook.severityOf(f),
        subjectKind: "truck",
        subjectKey: f.truck?.samsaraId ?? "",
        subjectName: f.truck?.unitNumber ?? null,
        source: null,
        runId: run.id,
        at: f.reply?.at ?? f.at,
        windowDays: HAND_OFF_WINDOW_DAYS,
      },
      driverId: null,
    },
  ];
}

export function repairsCheckbackRuntime(d: RepairsCheckbackDeps): PlaybookRuntime<RepairsCheckbackFacts, RepairsCheckbackHold> {
  return {
    contract: repairsCheckbackPlaybook,
    // Our own tables, read now: the playbook declares no fact with a freshness bound, so none is dated.
    gather: async (orgId, run, at) => ({ facts: await gatherRepairsCheckback(d, orgId, run, at), observedAt: {} }),
    resolved: repairsCheckbackResolved,
    plan: repairsCheckbackPlan,
    // What the decision reads: the clock moves every cycle, so it is left out (a wait is not a new decision).
    decisionFacts: (f) => ({ status: f.case.status, closeReason: f.case.closeReason, sent: f.sentAt !== null, answer: f.reply?.body ?? null }),
  };
}

/** The executor the runner registers under `roadrepair.reopen`. */
export function reopenBreakdownExecutor(admin: SupabaseClient): OpsActionExecutor {
  const KEY = reopenBreakdownAction.key;
  return {
    async execute({ orgId, request }) {
      const parsed = reopenBreakdownAction.input.safeParse(request);
      if (!parsed.success) return { kind: "failed", error: `${KEY}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}` };
      const r = parsed.data;
      let out: Awaited<ReturnType<typeof reopenBreakdownAsPolicy>>;
      try {
        out = await reopenBreakdownAsPolicy(admin, orgId, REPAIRS_CHECKBACK_POLICY, r.runId, r.breakdownId, r.version, r.why);
      } catch (e) {
        // May have landed before the error: `unknown`, never repeated (D-ORC15); a repeat is refused anyway (BD003).
        return { kind: "unknown", error: e instanceof Error ? e.message : String(e) };
      }
      // A refusal — moved on (BD002), not closed as repaired or another case open on the unit (BD003).
      if (isBreakdownFailure(out)) return { kind: "failed", error: `${KEY}: ${out.code}: ${out.message}` };
      return { kind: "succeeded", result: { breakdownId: out.id, status: out.status, version: out.version } };
    },
  };
}

/** Every repaired close in the window as a live source: one run per close (D-RW85). */
export function liveRepairCloses(closes: readonly BreakdownSummary[]): LiveSource[] {
  return closes
    .filter((c) => c.unitKind === "truck" && c.vehicleId && c.closedAt && c.closeReason === "repaired_in_shop")
    .map((c) => ({
      sourceId: `${c.id}~checkback@${c.closedAt}`,
      subjectKind: REPAIRS_CHECKBACK_SUBJECT_KIND,
      subjectId: c.id,
      vehicleId: c.vehicleId,
      since: c.closedAt!,
    }));
}

/** The window the starter reads: closed at least a day ago, and at most seven (D-RW85). */
export function repairsCheckbackWindow(now: Date): { fromIso: string; toIso: string } {
  return { fromIso: new Date(now.getTime() - REPAIRS_CHECKBACK_WITHIN_MS).toISOString(), toIso: new Date(now.getTime() - REPAIRS_CHECKBACK_AFTER_MS).toISOString() };
}

export async function startRepairsCheckbackRuns(store: OpsStore, orgId: string, closes: readonly BreakdownSummary[]): Promise<{ started: number }> {
  return startSourceRuns(store, orgId, repairsCheckbackPlaybook, REPAIRS_CHECKBACK_SOURCE_KIND, REPAIRS_CHECKBACK_MAX_RUNS_PER_SOURCE, liveRepairCloses(closes));
}
