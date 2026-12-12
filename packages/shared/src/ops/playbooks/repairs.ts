import { notifyDriverAction } from "../../driverMessagingContract.js";
import { proposeBreakdownIssueAction } from "../../roadRepair/proposeIssueAction.js";
import { chooseBreakdownShopAction } from "../../roadRepair/chooseShopAction.js";
import { sendBreakdownDriverAction } from "../../roadRepair/sendDriverAction.js";
import { closeBreakdownOnCompletionAction } from "../../roadRepair/closeOnCompletionAction.js";
import { draftRepairWorkOrderAction } from "../../repairWorkOrderDraftAction.js";
import { openCaseAction } from "../../followUpCaseAction.js";
import type { BreakdownCloseReason, BreakdownEvent, BreakdownStatus } from "../../roadRepair/breakdownContract.js";
import { definePlaybook, type OpsGateResult } from "../playbookContract.js";
import { opsDataBlock, type OpsDecide } from "../worker.js";
import { REPAIRS_DEFECT_WORDS_MAX, REPAIRS_PLAYBOOK_KEY, type RepairsCodeFact } from "./repairsSignals.js";
import type { RepairsFacts } from "./repairsTools.js";

/**
 * The `repairs` playbook (REPAIR-WORKER-PLAN RW-R3, D-RW3 (3), D-RW12–D-RW14): one breakdown case is one run, and
 * the worker decides the case's next step. The four outcomes are the plan's (§2):
 *   can_wait      — the unit can keep working; the shop gets it on record (`fleetpal.create_issue`, once ruled) and
 *                   the driver is told
 *   shop_now      — it needs a shop today (RW-R4 picks the shop from RS6's ranked list)
 *   tow           — it must not move: handed to a person as `tow_needed` (RW-R5, D-RW80); always a person's
 *                   approval (D-RW9, D-RW24), never an automatic action
 *   not_a_repair  — the signal is not a repair (a sensor after a tire job, a lamp that cleared, a duplicate)
 *
 * ── HOW AN OUTCOME RIDES ON THE TURN'S ONE `decide` (W1's contract, no new engine kind) ──────────────────────
 * `can_wait` and `not_a_repair` end the case's question, so they are `decide: legit` with that key — the harness
 * already refuses a `legit` reason off the card's list (`runTurn.ts`). `shop_now` and `tow` are a PERSON's until
 * RW-R4/RW-R5 build them, so they are `decide: escalate`, whose reason starts with the outcome's key. Anything else —
 * an escalate without a key, a `waiting`, a failed turn — is "a person decides", never read as `can_wait`. That
 * asymmetry is the gate's (D-RW13): a wrong `can_wait` on a unit that needed a shop or a tow is the one error that
 * strands a truck.
 *
 * ── HOW "A PERSON DECIDES" REACHES A PERSON (D-RW67's R#2, audit 2026-12-09) ─────────────────────────────────
 * A held run reaches nobody by itself: the escalation ladder climbs `follow_ups` cases only (`play:<key>`), and a
 * worker's `decide: escalate` ends the turn with no action after it. So the hand-off is an ACTION, `followups.open_case`
 * on the unit (`REPAIRS_HAND_OFF_STEP`), taken in two places:
 *   • the worker calls it before it decides `escalate` (its action tool; the prompt says so);
 *   • the code rule plans it — what runs without a worker, or when a turn fails — so the run's next cycle is
 *     `attempts_exhausted` on a case that is already on the maintenance desk, and the ladder's first rung is due at
 *     once (followUpEscalation.ts rule 5).
 * Under Shadow it is a `would_act` like every action: the desk shows real work only. The case's subject is the unit
 * by its Samsara id — the desk's key (0653 `subject_samsara_id`, not null) — so a unit with none is held
 * `unit_not_on_desk` before anything is decided: a decision that could not be handed to a person is not taken.
 *
 * ── WHAT IT READS PER CYCLE, AND PER TURN ─────────────────────────────────────────────────────────────────────
 * The gate reads the case alone (one row and its events, `readBreakdown`): open and nobody has moved it on. The
 * research facts (`RepairsFacts`, RW-R2) are read once per TURN by the runtime's `prepare`, never on a held cycle —
 * three of their readers are fleet-wide (RW-R2 log), and a held run must cost nothing (D-ORC68).
 *
 * ── SHIPS SWITCHED OFF ─────────────────────────────────────────────────────────────────────────────────────
 * No `ops_playbook_settings` row exists for `repairs`, the `roadrepair` module is off (D-RW18), and neither the
 * runtime nor its run starter is in `opsRegistry.ts` (MAIN's file; the lines are in RW-R3's PR body).
 */

export const REPAIRS_OUTCOMES = ["can_wait", "shop_now", "tow", "not_a_repair"] as const;
export type RepairsOutcome = (typeof REPAIRS_OUTCOMES)[number];
/** The outcomes a turn closes the question with (`decide: legit`): the card's `legitReasons`. */
export const REPAIRS_LEGIT_OUTCOMES = ["can_wait", "not_a_repair"] as const satisfies readonly RepairsOutcome[];
/**
 * RW-R4 (D-RW78, D-RW79 — MAIN's Q9 ruling (a)): the send run's close. A person approved the order at the chosen shop,
 * the driver was told and the case recorded `driver_sent`: the `shop_now` outcome is complete. A legit reason of its
 * own, scored as `shop_now`, so the plan's four outcomes stay four. The harness takes it only when the case's record
 * shows THIS run's own send (`confirmRepairsLegit` in the api's repairs runtime) — never on the model's word.
 */
export const REPAIRS_DRIVER_SENT_REASON = "driver_sent";
/** The card's `legitReasons`: the two closing outcomes, and the send run's close. */
export const REPAIRS_LEGIT_REASONS = [...REPAIRS_LEGIT_OUTCOMES, REPAIRS_DRIVER_SENT_REASON] as const;
/** The outcomes that hand the case to a person (`decide: escalate`, reason starting with the outcome's hand-off key). */
export const REPAIRS_HANDOFF_OUTCOMES = ["shop_now", "tow"] as const satisfies readonly RepairsOutcome[];
/**
 * The key an escalate's reason starts with, per hand-off outcome. RW-R5 slice 4 (orders-v 15, D-RW80): the tow
 * hand-off reads `tow_needed` on the desk — the person approves the tow; no `over_limit` (no limit exists, D-RW24).
 * The one list the parser below and the prompt both read.
 */
export const REPAIRS_HANDOFF_KEYS: Readonly<Record<(typeof REPAIRS_HANDOFF_OUTCOMES)[number], string>> = { shop_now: "shop_now", tow: "tow_needed" };

/** What a turn's `decide` chose: an outcome, `person` (handed off without one), or `undecided` (no decision yet). */
export type RepairsChoice = RepairsOutcome | "person" | "undecided";
const HANDOFF_KEY = new RegExp(`^\\s*(${Object.values(REPAIRS_HANDOFF_KEYS).join("|")})\\b`);
const OUTCOME_OF_KEY = new Map(Object.entries(REPAIRS_HANDOFF_KEYS).map(([o, k]) => [k, o as RepairsOutcome]));

export function repairsChoiceOf(d: OpsDecide): RepairsChoice {
  if (d.outcome === "legit") {
    if (d.reason === REPAIRS_DRIVER_SENT_REASON) return "shop_now";
    return (REPAIRS_LEGIT_OUTCOMES as readonly string[]).includes(d.reason) ? (d.reason as RepairsOutcome) : "person";
  }
  if (d.outcome === "escalate") return OUTCOME_OF_KEY.get(HANDOFF_KEY.exec(d.reason)?.[1] ?? "") ?? "person";
  return "undecided";
}

/** The step key of the worker's `roadrepair.send_driver` act (RW-R4): the api plans it, the Shadow report reads it. */
export const REPAIRS_SEND_DRIVER_STEP = "w_send_driver";

/**
 * D-RW82: what the Shadow report counts a run as — REPORTING ONLY, never the decision. In Shadow the send is a
 * `would_act`, so 0772 records no `sent_to_driver` and D-RW79 refuses `driver_sent`: the run ends as a hand-off. The
 * report counts a run whose send step was `would_act` as the would-be `shop_now` it completes, so a Shadow week reads
 * as the live one would; any other run counts as `repairsChoiceOf` says.
 */
export function repairsShadowChoice(d: OpsDecide, steps: ReadonlyArray<{ stepKey: string; outcome: string }>): RepairsChoice {
  const choice = repairsChoiceOf(d);
  if (choice !== "person") return choice;
  return steps.some((s) => s.stepKey === REPAIRS_SEND_DRIVER_STEP && s.outcome === "would_act") ? "shop_now" : choice;
}

export const REPAIRS_HOLDS = ["person_on_it", "unit_not_on_desk", "order_not_approved"] as const;
export type RepairsHold = (typeof REPAIRS_HOLDS)[number];
export const REPAIRS_HOLD_LABELS: Readonly<Record<RepairsHold, string>> = {
  person_on_it: "Somebody already moved this case on (a shop chosen, the driver sent, or in repair)",
  unit_not_on_desk: "The unit has no Samsara id, so its case cannot be put on the maintenance desk",
  order_not_approved: "A shop is chosen; the work order there waits for a person to price and approve it",
};

/** The hand-off to a person: the playbook's case on the maintenance desk (see the top). */
export const REPAIRS_HAND_OFF_ACTION = openCaseAction.key;
/** One key for the run: a second cycle's hand-off attaches to the case the first opened (0653's open-case index). */
export const REPAIRS_HAND_OFF_STEP = "hand_off";

/** The case's unit as the desk names it: its Samsara id (`follow_ups.subject_samsara_id`) and its number. */
export interface RepairsDeskSubject {
  kind: "truck" | "trailer";
  samsaraId: string;
  name: string | null;
}

/** One signal on the case, in words the model reads (the `the_case` tool). */
export interface RepairsCaseSignal {
  /** An ISO instant, or a calendar day `YYYY-MM-DD` for a trailer air streak (T1#11) — shown as written, never parsed. */
  at: string;
  /** `opened_from` of the event: stop_lamp, dvir, tire_worker, driver_app, unit_page … */
  origin: string;
  words: string;
}

/** The case as the gate and the `the_case` tool read it — 0681's row and its events, nothing else. */
export interface RepairsCaseFacts {
  found: boolean;
  /**
   * The case's version at this cycle's read (0681): what a `can_wait` proposal locks the case at (0753, D-ORC8), so a
   * case a person moved on since is refused (BD002), never proposed on. Optional so facts recorded before RW-R3b read.
   */
  version?: number | null;
  status: BreakdownStatus | null;
  /** RW-R4: the shop chosen on the case (`repair_shops.id`), or null. Optional so older fact sets still read. */
  chosenShopId?: string | null;
  /**
   * RW-R4 (D-RW78): the 360 work order a person approved for this case — the newest `linked_repair_work_order` event
   * (0772). Its presence on a `shop_chosen` case is what lets the run tell the driver; 0772 checks the order again.
   */
  approvedOrderId?: string | null;
  /**
   * RW-R5 slice 1: a 360 order drafted for this case that reached `completed` (0737), or null. On a case that went to
   * a shop it is what closes the case `repaired_in_shop` (0774) — the code rule's act, never the model's.
   */
  completedOrderId?: string | null;
  closeReason: BreakdownCloseReason | null;
  unitKind: "truck" | "trailer" | null;
  openedAt: string | null;
  openedFrom: string | null;
  /** The problem chips somebody chose (`roadRepair/chips.ts`); empty until somebody says. */
  chips: readonly string[];
  /** Words a person or the driver typed (0681 caps them at 500): outside text, shown in a data block. */
  note: string | null;
  canMove: boolean | null;
  loaded: boolean | null;
  hazmat: boolean | null;
  reeferRunning: boolean | null;
  signals: readonly RepairsCaseSignal[];
}

/**
 * A run's facts: the case and its desk subject (every cycle), and the research (once per turn; null before `prepare`,
 * or if it failed). `desk` is null when the case is not open, or its unit has no Samsara id.
 */
export interface RepairsRunFacts {
  case: RepairsCaseFacts;
  desk: RepairsDeskSubject | null;
  research: RepairsFacts | null;
}

export const REPAIRS_CASE_NOT_FOUND: RepairsCaseFacts = {
  found: false, version: null, status: null, chosenShopId: null, approvedOrderId: null, completedOrderId: null, closeReason: null, unitKind: null, openedAt: null, openedFrom: null, chips: [], note: null,
  canMove: null, loaded: null, hazmat: null, reeferRunning: null, signals: [],
};

type SignalPayload = { opened_from?: string; signal?: { at?: string; facts?: Record<string, unknown> } };

/** What one `opened`/`signal` event says, in words. Our own figures are words; anybody's typing is a data block. */
function signalWords(facts: Record<string, unknown> | undefined): string {
  if (!facts || Object.keys(facts).length === 0) return "reported, with no detail recorded";
  const codes = Array.isArray(facts.codes) ? (facts.codes as RepairsCodeFact[]) : [];
  if (codes.length > 0) {
    const maker = codes.filter((c) => c.makerSpecific || !c.description).length;
    const omitted = typeof facts.codesOmitted === "number" ? facts.codesOmitted : 0;
    return `red STOP lamp with ${codes.length + omitted} fault code(s), ${maker} of the kept ones maker-specific (read fault_codes)`;
  }
  if (typeof facts.defect === "string") return `DVIR defect: ${opsDataBlock("driver", facts.defect.slice(0, REPAIRS_DEFECT_WORDS_MAX))}`;
  if (typeof facts.kind === "string") {
    const rest = Object.entries(facts)
      .filter(([k, v]) => k !== "kind" && v !== null && ["number", "string", "boolean"].includes(typeof v))
      .map(([k, v]) => `${k.replace(/_/g, " ")} ${String(v)}`);
    return `tire hand-off: ${facts.kind.replace(/_/g, " ")}${rest.length ? ` (${rest.join(", ")})` : ""}`;
  }
  return "reported, with detail this worker does not read";
}

/** The case's signals, oldest first, from its `opened` and `signal` events. */
export function repairsCaseSignals(events: readonly BreakdownEvent[]): RepairsCaseSignal[] {
  return events
    .filter((e) => e.kind === "opened" || e.kind === "signal")
    .map((e) => {
      const p = e.payload as SignalPayload;
      return { at: p.signal?.at ?? e.at, origin: p.opened_from ?? (e.policy ? "detector" : "person"), words: signalWords(p.signal?.facts) };
    });
}

const FIXED_CLOSES: readonly (BreakdownCloseReason | null)[] = ["repaired_on_road", "repaired_in_shop", "towed_in"];

/** Is the case's question gone? Closed after a repair or a tow (GREEN), closed otherwise or gone (GRAY). */
export function repairsResolved(f: RepairsRunFacts): "fixed" | "not_a_problem" | null {
  if (!f.case.found) return "not_a_problem";
  if (f.case.status !== "closed") return null;
  return FIXED_CLOSES.includes(f.case.closeReason) ? "fixed" : "not_a_problem";
}

/**
 * Act while the case is open and nobody has moved it on, or (RW-R4, D-RW78) once a person approved the work order at
 * the chosen shop, to tell the driver. Anything else a person moved on is the run's end. A case whose unit the desk
 * cannot name is held before anything is decided (see the top).
 */
/** The statuses of a case that went to a shop: where a completed order closes it (RW-R5 slice 1, 0774). */
export const REPAIRS_AT_SHOP: readonly BreakdownStatus[] = ["shop_chosen", "driver_sent", "in_repair"];

/** RW-R5 slice 1: the case went to a shop and its order is completed — the code rule closes it, no turn asked. */
export function repairsClosesOnCompletion(f: RepairsRunFacts): boolean {
  return !!f.case.completedOrderId && f.case.status !== null && REPAIRS_AT_SHOP.includes(f.case.status);
}

function gate(f: RepairsRunFacts): OpsGateResult<RepairsHold> {
  // RW-R5 slice 1: a completed order closes the case; no desk case is needed for that (nothing is handed off).
  if (repairsClosesOnCompletion(f)) return { act: true };
  // RW-R4 (D-RW78): a chosen shop whose order a person approved is the send run's; until approved, it waits.
  if (f.case.status === "shop_chosen" && !f.case.approvedOrderId) return { hold: "order_not_approved" };
  if (f.case.status !== "open" && f.case.status !== "shop_chosen") return { hold: "person_on_it" };
  return f.desk ? { act: true } : { hold: "unit_not_on_desk" };
}

export const repairsPlaybook = definePlaybook<RepairsRunFacts, RepairsHold>({
  key: REPAIRS_PLAYBOOK_KEY,
  label: "Road repairs",
  // 2: RW-R3b added `roadrepair.propose_issue`, and RW-R4 `roadrepair.choose_shop`, the 360 draft and
  // `roadrepair.send_driver`, to the actions.
  // No decision was ever recorded under 1 or 2: the playbook is not wired yet.
  version: 2,
  signals: ["breakdowns"],
  // The case is our own table, read at the decision: no feed to go stale. The research facts carry each source's own
  // time and the tools say "too old" or "unknown" in words (D-RW12); none is a gate fact.
  facts: [],
  holdReasons: REPAIRS_HOLDS,
  holdLabels: REPAIRS_HOLD_LABELS,
  gate,
  // The driver message, the hand-off to a person (see the top), and RW-R3b's `can_wait` proposal of the FleetPal
  // issue a person then approves (`roadrepair.propose_issue`).
  // RW-R4's `shop_now`: choose a shop from repair search's list, and draft the 360 work order there for a person to
  // price, submit and approve (D-RW75–D-RW77); after that approval, the driver is told and the case records it (D-RW78).
  // RW-R5 slice 1: the order completed, the code rule closes the case `repaired_in_shop` (0774).
  actions: [notifyDriverAction.key, REPAIRS_HAND_OFF_ACTION, proposeBreakdownIssueAction.key, chooseBreakdownShopAction.key, draftRepairWorkOrderAction.key, sendBreakdownDriverAction.key, closeBreakdownOnCompletionAction.key],
  // One decision per run: a new signal on the case starts a new run (the run starter's source is the case's
  // version of the moment), so a run never loops on its own case.
  recheckAfterMin: 30,
  // A turn that cannot decide falls back to the code rule, which only hands the case to a person (the desk case), waits,
  // and on its second cycle is `attempts_exhausted` on that case. A guess is never the fallback.
  maxAttempts: 1,
  // ESTIMATE until the maintenance manager sets it (Q-RW5): a case nobody took in an hour is the fleet manager's. The
  // rung climbs the desk case the hand-off opens; a held run with no case climbs nothing.
  escalation: [{ afterMin: 60, toRole: "fleet_manager" }],
  caseCategory: "maintenance",
  severityOf: () => "high",
  weeklyReport: { metrics: ["cases_by_outcome", "handed_to_person", "can_wait_issues", "driver_messages"] },
  limits: {
    // One message per decision, and a unit has one open case (0681): two a day is a second signal on a new case.
    perDriverPerDay: 2,
    // ESTIMATE: M7 counted 30 stop-lamp episodes and 51 open DVIRs in 30 days on the fleet — a handful a day. Past 60
    // in a day is a detector bug, and the engine holds rather than counts on (OWASP ASI08).
    perOrgPerDay: 60,
  },
});
