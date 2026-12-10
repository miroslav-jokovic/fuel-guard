import { definePlaybook, type OpsGateResult } from "../playbookContract.js";

/**
 * `repair_bills` playbook (REPAIR-WORKER-PLAN RW-B4; MAIN rulings D-RW49, D-RW50, D-RW52, D-RW53): a shop's repair
 * bill that arrived by mail — one open row of the bills ledger (`repair_bill_mails`, 0743) — is read, checked,
 * matched against FleetPal, and placed: a 360 work order drafted for approval, attached to an approved one, or
 * handed to a person. The worker never writes FleetPal; an approved 360 order reaches FleetPal through
 * `repair_work_orders` (RW-W4) and lane F's executor.
 *
 * ── THIS VERSION ONLY HANDS OFF (D-RW52, D-RW53) ───────────────────────────────────────────────────────────────
 * The two placing outcomes each wait on lane W:
 * - A bill the matcher puts on an open FleetPal work order (148 of the 301 replayed bills, every pick right, RW-B2)
 *   has no 360 order behind it: the office opened it in FleetPal. A plain draft would make lane F open a SECOND
 *   work order on approval. D-RW52: lane W adds the FleetPal work order and purchase order ids to the draft
 *   (0749) and lane F then reuses the office's order. Until both land: `fleetpal_wo_without_360_order`.
 * - Attaching to an approved 360 order needs lane W's `maintenance.attach_repair_bill` and its reader of a unit's
 *   approved orders at a store (D-RW53); this worker never reads `repair_work_orders` itself.
 * So the only action declared is `followups.open_case`, and the draft and attach steps arrive with their actions,
 * in the follow-up step. Declaring an action nothing plans would be a promise with no test.
 *
 * ── A CODE RULE, NO MODEL ───────────────────────────────────────────────────────────────────────────────────
 * Every decision here is exact code over the bill's read (RW-B1), its arithmetic and the matcher's ladder (RW-B2).
 * The plan's model turn (`prompt.v1.md`) has nothing to decide while every outcome is a hand-off; it comes with the
 * draft path, where it proposes job lines the code then checks.
 *
 * ── WHEN IT IS DONE ────────────────────────────────────────────────────────────────────────────────────────
 * The ledger row is the record (0743: a settled outcome is final). The api runtime settles it from the run's OWN
 * record — the hand-off action this run completed — never from the case's table, which another bill on the same
 * truck attaches to and re-stamps. So Shadow, which completes nothing, settles nothing and writes nothing.
 */

/** The capability a hand-off opens its case through (D-ORC40); lane C's, in `ACTION_REGISTRY`. */
export const REPAIR_BILLS_OPEN_CASE_ACTION = "followups.open_case";

export const REPAIR_BILLS_HOLDS = ["bill_being_read"] as const;
export type RepairBillsHold = (typeof REPAIR_BILLS_HOLDS)[number];

export const REPAIR_BILLS_HOLD_LABELS: Readonly<Record<RepairBillsHold, string>> = {
  bill_being_read: "The bill is still being read",
};

/**
 * Why a bill went to a person, beside the matcher's own reasons (`BILL_HAND_OFF_REASONS`, the api's `matchBill.ts`,
 * which says which rung of the ladder was not exact). Stored on the ledger row (`hand_off_reason`).
 */
export const REPAIR_BILL_WORKER_HAND_OFF_REASONS = [
  // The read failed (refusal, unreadable pages…), or never finished within `REPAIR_BILL_READ_WAIT_HOURS`.
  "read_failed",
  "read_never_finished",
  // 0761 (lane B audit B#2): document intake would not read the file at all (too small, too many pages, encrypted…).
  "intake_refused",
  // An estimate or quote is not a bill: nothing was repaired yet.
  "not_a_bill",
  // Q-RW9: a credit invoice is always a person's in phase 1.
  "credit",
  // The printed lines do not add up to the printed total, or there is too little printed to tell.
  "does_not_add_up",
  "cannot_tell_if_it_adds_up",
  // The same invoice number is already on a purchase order at that store: very likely entered by hand already.
  "invoice_already_in_fleetpal",
  // The same file was already settled by an earlier ledger row. ⚖ Defence in depth (lane B audit B#8, ruled to stay):
  // 0743's `record_repair_bill_mail` makes every later arrival of the same bytes a `duplicate` at insert, org-wide, so
  // an open row is always the first with its SHA-256 and this cannot happen today. It stays so that a change to the
  // insert rule (or a row recorded another way) can never place the same file twice.
  "file_already_settled",
  // D-RW52: an exact match to an open FleetPal work order that no 360 order stands behind.
  "fleetpal_wo_without_360_order",
] as const;
export type RepairBillWorkerHandOffReason = (typeof REPAIR_BILL_WORKER_HAND_OFF_REASONS)[number];

/**
 * How long a bill may wait for its read before a person gets it. Measured, not guessed: a `repair_bill` read takes
 * under two minutes (RW-B1's 304 reads); a day covers a reader switched off overnight (`REPAIR_BILL_READING`, D-RW18)
 * or a queue backlog, and a bill a day late to a person is still days before the shop's terms.
 */
export const REPAIR_BILL_READ_WAIT_HOURS = 24;

/**
 * How old FleetPal's paperwork may be when a bill is matched against it (lane B audit B#9). Measured on production
 * 2026-12-09: units, work orders, purchase orders and their invoices are swept hourly (`FLEETPAL_SYNC_HOURS`, each
 * 13 minutes old when read); three hours is two missed sweeps. Past it the matcher would read a collector that
 * stopped — every bill `nothing_open` or `no_unit`, handed to a person for the wrong reason — so the run waits on the
 * breaker instead (`fleetpal`, one `connector_stale` case per org). Stores and vendors are swept daily and are not
 * in this bound: a store opened since yesterday is a `no_store` hand-off, never a wrong pick.
 */
export const FLEETPAL_PAPERWORK_FRESH_MS = 3 * 3_600_000;
/**
 * The fact's own bound sits past the breaker's (`targetMs` + one tick opens it, `opsBreaker`), so a stale FleetPal
 * holds the run on the breaker — a wait that spends nothing — and the fact's hold (which ends the run) answers
 * only when the breaker could not be read.
 */
const FLEETPAL_FACT_MAX_AGE_MS = FLEETPAL_PAPERWORK_FRESH_MS + 30 * 60_000;

/** Who the case is about (D-RW49): the matched truck or trailer, else the bill itself (`repair_bill`, 0747). */
export interface RepairBillCaseSubject {
  kind: "truck" | "trailer" | "repair_bill";
  /** Samsara's id for a truck or trailer — the desk's key — or the ledger row's id for a bill. */
  key: string;
  name: string | null;
}

export interface RepairBillsFacts {
  /** The ledger row is this org's and still exists. */
  found: boolean;
  /** The ledger row's outcome is final (0743): a person or a 360 order has the bill. */
  settled: boolean;
  /** `pending` = no finished read yet; `done` = read and decided; `failed` = the read itself failed or never came. */
  read: "pending" | "done" | "failed";
  /** Why it goes to a person — every outcome in this version (see the top). Null only while `read` is `pending`. */
  handOffReason: string | null;
  subject: RepairBillCaseSubject;
  /** When the mail arrived: the case's `at`. */
  receivedAt: string;
  /** This run's hand-off action completed (the run's own record, read from the ops engine). */
  handedOff: boolean;
  /** When FleetPal's paperwork was last swept whole (`readFleetpalPaperworkSyncedAt`); null when never, or failing (B#9). */
  fleetpalSyncedAt: string | null;
}

export function repairBillsResolved(f: RepairBillsFacts): "fixed" | "not_a_problem" | null {
  if (!f.found) return "not_a_problem";
  // A person (the case) or a 360 order has it: the bill is where it belongs.
  if (f.settled || f.handedOff) return "fixed";
  return null;
}

function gate(f: RepairBillsFacts): OpsGateResult<RepairBillsHold> {
  if (f.read === "pending") return { hold: "bill_being_read" };
  return { act: true };
}

export const repairBillsPlaybook = definePlaybook<RepairBillsFacts, RepairBillsHold>({
  key: "repair_bills",
  label: "Repair bills from the shops",
  version: 1,
  // The subject is a ledger row (a bill), never a vehicle: no pilot or holdout list applies (D-ORC34). A matched
  // truck is only the CASE's subject (D-RW49).
  vehicleSubjects: false,
  signals: ["repair_bill_mails"],
  // Our own ledger and the reader's own row are read at the decision; FleetPal's paperwork is the one feed (B#9).
  facts: [{ key: "fleetpalSyncedAt", maxAgeMs: FLEETPAL_FACT_MAX_AGE_MS, source: "fleetpal" }],
  holdReasons: REPAIR_BILLS_HOLDS,
  recheckHolds: REPAIR_BILLS_HOLDS,
  // A read takes under two minutes; ten is soon enough and costs one read of two rows.
  holdRecheckMin: 10,
  holdLabels: REPAIR_BILLS_HOLD_LABELS,
  gate,
  actions: [REPAIR_BILLS_OPEN_CASE_ACTION],
  // After the hand-off, look again: the action's record is there by then and the run settles the ledger.
  recheckAfterMin: 5,
  // Three cycles whose hand-off never completed end the run `held attempts_exhausted` (runner.ts); the bill's ledger
  // row is marked `failed` once its runs are used up (lane B audit B#6, `usedUpBills`).
  maxAttempts: 3,
  // The hand-off IS the person's turn; no ladder above it until the bills desk asks for one.
  escalation: [],
  caseCategory: "maintenance",
  severityOf: () => "normal",
  weeklyReport: { metrics: ["bills_handed_off", "holds_by_reason", "attempts_exhausted"] },
  limits: {
    // No driver is ever reached; the field must be at least one.
    perDriverPerDay: 1,
    // REPAIR-WORKER-PLAN's measure: about 140 bills a month, so ~7 a working day. A hundred in a day is a mailbox loop
    // or a detector bug, never a busy shop — and a limit hit opens the engine's own case (D-ORC40).
    perOrgPerDay: 100,
  },
});
