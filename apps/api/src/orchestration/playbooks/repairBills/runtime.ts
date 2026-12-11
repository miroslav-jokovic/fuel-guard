// The `repair_bills` playbook's runtime and detector (REPAIR-WORKER-PLAN RW-B4): what only the API can do around the
// pure declaration in packages/shared (`repairBillsPlaybook`) — read the ledger row a run is about, the bill's read,
// the matcher's answer, and plan the hand-off. The subject of a run IS the ledger row (`repair_bill_mails.id`).
//
// ── WIRED (RW-B4w, D-RW48, D-RW54) ──────────────────────────────────────────────────────────────────────────
// The runtime is in `opsRegistry.ts`'s `opsPlaybooks`; the detector (`sweepRepairBills`) rides `repairSweeps.ts`'s
// five-minute pass over the orgs with a `repair_bills` mailbox (lane M's `orgsWithRepairBillMailbox`).
//
// ── THE LEDGER SETTLES FROM THE RUN'S OWN RECORD ─────────────────────────────────────────────────────────────
// `gather` is the one place a cycle looks at the world, so it is where the ledger catches up with it: when THIS
// run's hand-off action has completed (`ops_actions`, `succeeded`), the row is settled `handed_off` with the reason.
// The case's own table cannot say it — a second bill on the same truck attaches to the same case and re-stamps its
// run — and a run in Shadow completes no action, so it settles nothing. Its runs end `held attempts_exhausted`
// after `maxAttempts` watched cycles; D-RW62 (MAIN, the engine's `startSourceRuns`) starts such a source again once
// the playbook is switched above watch, which is what carries a bill that arrived in Shadow to a person.
import {
  isTerminalRunState,
  REPAIR_BILL_READ_WAIT_HOURS,
  REPAIR_BILLS_OPEN_CASE_ACTION,
  repairBillSchema,
  repairBillsPlaybook,
  repairBillsResolved,
  type RepairBill,
  type RepairBillCaseSubject,
  type RepairBillsFacts,
  type RepairBillsHold,
} from "@silvicom/shared";
import type { OpsPlannedAction, OpsRunRow, OpsSourceRun, OpsStore, PlaybookRuntime, RunSucceededAction } from "../../../modules/ops/index.js";
import type { ReadOfBytes } from "../../../modules/document-reading/index.js";
import { isSettledBillMail, type BillMailRow, type BillMatch, type BillUnitSubject } from "../../../modules/fleetpal/index.js";
import { startSourceRuns, type LiveSource } from "../sourceRuns.js";
import { decideRepairBill } from "./decide.js";

/** A run's signal and its subject are both the ledger row. */
export const REPAIR_BILL_SOURCE_KIND = "repair_bill_mail";
export const REPAIR_BILL_SUBJECT_KIND = "repair_bill";
/** The one step this version plans. */
export const REPAIR_BILL_HAND_OFF_STEP = "hand_off";

/**
 * Runs per bill: a run cancelled by a switch, or failed on a read that threw, is started again. Three, not five: a
 * bill is one decision, and a bill whose run failed three times is a person's — the engine's attempts case says so.
 */
export const REPAIR_BILLS_MAX_RUNS_PER_SOURCE = 3;

/** How far back a closed case of this playbook on the same subject is re-opened rather than a new one opened (D-ORC8). */
const CASE_WINDOW_DAYS = 1;

/** The composition root binds each to the admin client (`repairBillsDeps`); tests stand them in. */
export interface RepairBillsDeps {
  readMail(orgId: string, id: string): Promise<BillMailRow | null>;
  /** The newest `repair_bill` read of these bytes (document-reading's `readOfBytes`). */
  readBill(orgId: string, sha256: string): Promise<ReadOfBytes>;
  /** The matcher against FleetPal as it stands now (`matchBill` over `billMatchSources`). */
  matchBill(orgId: string, bill: RepairBill, mail: BillMailRow): Promise<BillMatch>;
  unitSubject(orgId: string, unitFleetpalId: string): Promise<BillUnitSubject | null>;
  /** This run's COMPLETED `followups.open_case` actions, with their results (ops' `readRunSucceededActions`). */
  handOffs(orgId: string, runId: string): Promise<RunSucceededAction[]>;
  /** Settles the row `handed_off`, naming the case the hand-off went to (0770) when the action recorded one. */
  settleHandedOff(orgId: string, id: string, reason: string, followUpId: string | null, now: Date): Promise<unknown>;
  /** When FleetPal's paperwork was last swept whole (`readFleetpalPaperworkSyncedAt`, B#9); null = unknown. */
  fleetpalSyncedAt(orgId: string): Promise<string | null>;
  /** Names this run on the open ledger row (`stampBillMailRun`, B#6). */
  stampRun(orgId: string, id: string, runId: string): Promise<void>;
}

type ReadVerdict = { read: "pending" } | { read: "failed"; reason: string } | { read: "done"; bill: RepairBill };

function readVerdict(r: ReadOfBytes, mail: BillMailRow, now: Date): ReadVerdict {
  if (r.status === "done") {
    const parsed = repairBillSchema.safeParse(r.result);
    return parsed.success ? { read: "done", bill: parsed.data } : { read: "failed", reason: "read_failed" };
  }
  if (r.status === "failed") return { read: "failed", reason: "read_failed" };
  const waitedMs = now.getTime() - Date.parse(mail.firstSeenAt);
  return waitedMs > REPAIR_BILL_READ_WAIT_HOURS * 3_600_000 ? { read: "failed", reason: "read_never_finished" } : { read: "pending" };
}

function billSubject(mail: BillMailRow, bill: RepairBill | null): RepairBillCaseSubject {
  const printed = [bill?.vendor?.name, bill?.invoiceNumber ? `#${bill.invoiceNumber}` : null].filter(Boolean).join(" ");
  return { kind: "repair_bill", key: mail.id, name: (printed || mail.fileName || "Repair bill").slice(0, 200) };
}

const NOT_FOUND = (id: string, fleetpalSyncedAt: string | null): RepairBillsFacts => ({
  found: false, settled: false, read: "pending", handOffReason: null,
  subject: { kind: "repair_bill", key: id, name: null }, receivedAt: new Date(0).toISOString(), handedOff: false, fleetpalSyncedAt,
});

/** The case `followups.open_case` answered (`{ caseId }`); anything else is no case, and the row still settles. */
function caseIdOf(result: Record<string, unknown> | null): string | null {
  const id = result?.caseId;
  return typeof id === "string" && id.length > 0 ? id : null;
}

export async function gatherRepairBill(deps: RepairBillsDeps, orgId: string, run: OpsRunRow, now: Date): Promise<RepairBillsFacts> {
  // Read first: the matcher below reads FleetPal's staged tables, and this is how old they are (B#9).
  const fleetpalSyncedAt = await deps.fleetpalSyncedAt(orgId);
  const mail = await deps.readMail(orgId, run.subject_id);
  if (!mail) return NOT_FOUND(run.subject_id, fleetpalSyncedAt);
  const base = { found: true, receivedAt: mail.receivedAt, handedOff: false, fleetpalSyncedAt };
  if (isSettledBillMail(mail.state)) return { ...base, settled: true, read: "done", handOffReason: null, subject: billSubject(mail, null) };
  // B#6: the row names the run carrying it, from the run's first look (a restarted run names itself again).
  if (mail.runId !== run.id) await deps.stampRun(orgId, mail.id, run.id);

  // 0761 (B#2): intake refused the file, so there is no source and no read to wait for — a person's, at once.
  const verdict: ReadVerdict = mail.intakeRefusal
    ? { read: "failed", reason: "intake_refused" }
    : readVerdict(await deps.readBill(orgId, mail.fileSha256), mail, now);
  let facts: RepairBillsFacts;
  if (verdict.read === "pending") facts = { ...base, settled: false, read: "pending", handOffReason: null, subject: billSubject(mail, null) };
  else if (verdict.read === "failed") facts = { ...base, settled: false, read: "failed", handOffReason: verdict.reason, subject: billSubject(mail, null) };
  else {
    const decision = decideRepairBill(verdict.bill, await deps.matchBill(orgId, verdict.bill, mail));
    const unit = decision.unitFleetpalId ? await deps.unitSubject(orgId, decision.unitFleetpalId) : null;
    facts = { ...base, settled: false, read: "done", handOffReason: decision.reason, subject: unit ?? billSubject(mail, verdict.bill) };
  }

  // The run's own record: its hand-off completed, so the ledger says so (see the top) — and names the case it went
  // to (0770, lane B audit B#3), so the desk lists every bill on that case, one line each.
  const handOff = (await deps.handOffs(orgId, run.id)).find((a) => a.stepKey === REPAIR_BILL_HAND_OFF_STEP);
  const handedOff = handOff !== undefined;
  if (handOff && facts.handOffReason) {
    await deps.settleHandedOff(orgId, mail.id, facts.handOffReason, caseIdOf(handOff.result), now);
    return { ...facts, handedOff: true, settled: true };
  }
  return { ...facts, handedOff };
}

export function planRepairBill(f: RepairBillsFacts, run: OpsRunRow): OpsPlannedAction[] {
  if (!f.handOffReason) return [];
  return [
    {
      // One key for the run: a cycle is its own attempt (the cycle is in the action's key), and the case dedupes on
      // its subject, so a second cycle attaches to the case the first one opened.
      stepKey: REPAIR_BILL_HAND_OFF_STEP,
      capability: REPAIR_BILLS_OPEN_CASE_ACTION,
      request: {
        playbookKey: repairBillsPlaybook.key,
        engineCase: null,
        category: repairBillsPlaybook.caseCategory,
        severity: "normal",
        subjectKind: f.subject.kind,
        subjectKey: f.subject.key,
        subjectName: f.subject.name,
        // 0695's source kinds name live signals (a warning, an idle stop); a bill is none of them, and its run and
        // its subject already point at it.
        source: null,
        runId: run.id,
        at: f.receivedAt,
        windowDays: CASE_WINDOW_DAYS,
      },
      driverId: null,
    },
  ];
}

export function repairBillsRuntime(deps: RepairBillsDeps): PlaybookRuntime<RepairBillsFacts, RepairBillsHold> {
  return {
    contract: repairBillsPlaybook,
    async gather(orgId: string, run: OpsRunRow, now: Date) {
      // Our own ledger and the reader's own row are read now; FleetPal's paperwork is as old as its last whole sweep
      // (B#9) — past the bound the runner holds before acting on a match made against a stalled collector.
      const facts = await gatherRepairBill(deps, orgId, run, now);
      return { facts, observedAt: { fleetpalSyncedAt: facts.fleetpalSyncedAt } };
    },
    resolved: repairBillsResolved,
    plan: planRepairBill,
  };
}

/** Every open ledger row is a live signal: one run per bill. */
export function liveRepairBills(rows: readonly BillMailRow[]): LiveSource[] {
  return rows.map((r) => ({
    sourceId: r.id,
    subjectKind: REPAIR_BILL_SUBJECT_KIND,
    subjectId: r.id,
    // The subject is a bill, not a vehicle (`vehicleSubjects: false`): no pilot list reads it.
    vehicleId: null,
    since: r.firstSeenAt,
  }));
}

/** The detector's sweep of one org: a run per open bill, none twice (`startSourceRuns`). */
export async function startRepairBillRuns(store: OpsStore, orgId: string, openRows: readonly BillMailRow[]): Promise<{ started: number }> {
  return startSourceRuns(store, orgId, repairBillsPlaybook, REPAIR_BILL_SOURCE_KIND, REPAIR_BILLS_MAX_RUNS_PER_SOURCE, liveRepairBills(openRows));
}

/**
 * The open bills whose runs are used up with no outcome (lane B audit B#6): `REPAIR_BILLS_MAX_RUNS_PER_SOURCE` runs,
 * all ended, the last on a failure — a read that threw, a switch that cancelled it, data that never came. Those the
 * detector will not start again (`startSourceRuns`), so the ledger must say so rather than keep them `received`.
 * Not a run held `attempts_exhausted`: in Shadow that is how every bill's runs end, and D-RW62 (MAIN, the engine)
 * restarts those once the playbook is switched up — a bill is not "failed" for having been watched.
 */
export function usedUpBills(prior: readonly OpsSourceRun[], rows: readonly BillMailRow[]): Array<{ id: string; why: string; runs: number }> {
  const out: Array<{ id: string; why: string; runs: number }> = [];
  for (const row of rows) {
    if (row.state !== "received") continue;
    const runs = prior.filter((r) => r.sourceId === row.id);
    if (runs.length < REPAIR_BILLS_MAX_RUNS_PER_SOURCE || runs.some((r) => !isTerminalRunState(r.state))) continue;
    const last = runs[runs.length - 1]!;
    if (last.state === "resolved" || (last.state === "held" && last.reason === "attempts_exhausted")) continue;
    out.push({ id: row.id, why: `${runs.length} runs ended without an outcome; the last: ${last.state}${last.reason ? ` — ${last.reason}` : ""}`, runs: runs.length });
  }
  return out;
}
