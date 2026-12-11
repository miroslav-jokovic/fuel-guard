import { driverMessageTemplateKey, notifyDriverAction } from "../../driverMessagingContract.js";
import type { BreakdownCloseReason, BreakdownStatus } from "../../roadRepair/breakdownContract.js";
import { reopenBreakdownAction } from "../../roadRepair/reopenBreakdownAction.js";
import { policyPrincipal } from "../modes.js";
import { definePlaybook, type OpsGateResult } from "../playbookContract.js";
import { REPAIRS_HAND_OFF_ACTION } from "./repairs.js";

/**
 * The `repairs_checkback` playbook — RW-R5 slice 2 (REPAIR-WORKER-PLAN; MAIN ruling D-RW85, owner's text O12): a day
 * after a breakdown case is closed `repaired_in_shop`, the truck's driver is asked once whether it is running right.
 * A code rule, no worker and no AI (D-RW85: "No model").
 *
 * ── WHAT IT DOES (D-RW85) ────────────────────────────────────────────────────────────────────────────────────
 * - Sends ONE text per close, the owner's words exactly (`REPAIRS_CHECKBACK_TEXT`), through `messaging.notify_driver`:
 *   the driver's consent, their STOP and category opt-out, the carrier's hours and the pilot list all apply (D-RW65).
 * - An exact YES → the run ends GREEN (`fixed`); the case stays closed.
 * - An exact NO → `reopen_breakdown_as_policy` (0774) with "driver says not fixed"; the case is back on the board.
 * - Any other answer → the case goes on the maintenance desk for a person (`followups.open_case`), and the run ends
 *   `attempts_exhausted` on that case, as the road worker's own hand-off does.
 * - No reply within 24 hours → the run ends quietly, GRAY (`not_a_problem`).
 * Only while the case is still closed `repaired_in_shop`, and only within 7 days of the close: a case someone reopened,
 * or a close nobody asked about in a week, is left alone. One message per close — the run's source is
 * `<case>~checkback@<closed_at>`, one run per source.
 *
 * ── TRUCKS ONLY ──────────────────────────────────────────────────────────────────────────────────────────────
 * The owner's text says "truck {truck}". A trailer's repair has no such sentence, so a trailer case is not started
 * (the run starter) and is held `not_a_truck` if one ever is — never asked in words written for a truck.
 *
 * ── WHO IS ASKED ─────────────────────────────────────────────────────────────────────────────────────────────
 * The truck's driver NOW (the fleet roster, `readFleetIdentities`), who is the one who knows whether it runs right a day
 * later; a truck with nobody on it is held `no_driver` (GRAY), never texted to a guess.
 */
export const REPAIRS_CHECKBACK_PLAYBOOK_KEY = "repairs_checkback";
export const REPAIRS_CHECKBACK_POLICY = policyPrincipal(REPAIRS_CHECKBACK_PLAYBOOK_KEY);

/**
 * The owner's words, approved word for word (O12, board orders-v 21, 2026-12-11). `{truck}` is the truck's unit number,
 * filled by the plan (there is no model here to fill a slot). The driver line adds "Reply STOP to end." (B6,
 * `frameDriverText`), and adds the carrier's name in front only when it is not the text's own first word.
 */
export const REPAIRS_CHECKBACK_TEXT = "Silvicom: truck {truck} was repaired at the shop yesterday. Is it running right? Reply YES or NO.";
export const REPAIRS_CHECKBACK_TEMPLATE = driverMessageTemplateKey("maintenance", "repairs.checkback");
export const REPAIRS_CHECKBACK_REOPEN_WHY = "driver says not fixed";

export const REPAIRS_CHECKBACK_AFTER_MS = 24 * 60 * 60_000;
export const REPAIRS_CHECKBACK_WITHIN_MS = 7 * 24 * 60 * 60_000;
export const REPAIRS_CHECKBACK_REPLY_WAIT_MS = 24 * 60 * 60_000;

export const REPAIRS_CHECKBACK_SEND_STEP = "send_checkback";
export const REPAIRS_CHECKBACK_REOPEN_STEP = "reopen_case";
export const REPAIRS_CHECKBACK_HAND_OFF_STEP = "hand_off";

export const repairsCheckbackText = (truck: string): string => REPAIRS_CHECKBACK_TEXT.replace("{truck}", truck);

/**
 * D-RW85's "exact": YES or NO alone, in any case, with at most a closing "." or "!" — the words the text asks for.
 * "Yes it's fine but the light came back" is NOT a yes: anything more than the word is a person's to read.
 */
export function repairsCheckbackAnswer(body: string): "yes" | "no" | "other" {
  const word = body.trim().replace(/[.!]$/, "").trim().toUpperCase();
  return word === "YES" ? "yes" : word === "NO" ? "no" : "other";
}

export const REPAIRS_CHECKBACK_HOLDS = ["too_early", "awaiting_reply", "no_driver", "unit_not_on_desk", "not_a_truck"] as const;
export type RepairsCheckbackHold = (typeof REPAIRS_CHECKBACK_HOLDS)[number];

export const REPAIRS_CHECKBACK_HOLD_LABELS: Readonly<Record<RepairsCheckbackHold, string>> = {
  too_early: "Less than a day since the repair",
  awaiting_reply: "Waiting for the driver's answer",
  no_driver: "Nobody is on the truck to ask",
  unit_not_on_desk: "The truck has no Samsara id, so its answer could not reach the desk",
  not_a_truck: "A trailer's repair is not asked about",
};

export interface RepairsCheckbackFacts {
  /** When this cycle read (the gather's clock): the windows are measured from it. */
  at: string;
  case: {
    found: boolean;
    status: BreakdownStatus | null;
    closeReason: BreakdownCloseReason | null;
    closedAt: string | null;
    version: number | null;
    unitKind: "truck" | "trailer" | null;
    vehicleId: string | null;
  };
  /** The truck as the roster has it now; null when not read (a trailer case) or not found. */
  truck: { unitNumber: string; driverId: string | null; samsaraId: string | null } | null;
  /** When this run's check-back text was recorded in the ledger; null = not sent. */
  sentAt: string | null;
  /** The driver's first reply to it, as the ledger holds it; null = none yet. */
  reply: { body: string; at: string } | null;
}

const ms = (iso: string | null) => (iso === null ? Number.NaN : Date.parse(iso));
const stillRepaired = (f: RepairsCheckbackFacts) => f.case.status === "closed" && f.case.closeReason === "repaired_in_shop";

/**
 * Is the run done? GREEN when the driver said YES, or said NO and the case is open again (this run's reopen, or a
 * person's). GRAY when there is nothing to ask about any more, or the driver did not answer in a day.
 */
export function repairsCheckbackResolved(f: RepairsCheckbackFacts): "fixed" | "not_a_problem" | null {
  if (!f.case.found) return "not_a_problem";
  const answer = f.reply ? repairsCheckbackAnswer(f.reply.body) : null;
  if (answer === "no" && f.case.status !== "closed") return "fixed";
  if (!stillRepaired(f)) return "not_a_problem";
  if (answer === "yes") return "fixed";
  const at = ms(f.at);
  if (f.sentAt !== null && f.reply === null && at >= ms(f.sentAt) + REPAIRS_CHECKBACK_REPLY_WAIT_MS) return "not_a_problem";
  if (f.sentAt === null && at > ms(f.case.closedAt) + REPAIRS_CHECKBACK_WITHIN_MS) return "not_a_problem";
  return null;
}

/** What this cycle does once the gate lets it act: ask, reopen on a NO, or hand any other answer to a person. */
export function repairsCheckbackStep(f: RepairsCheckbackFacts): "send" | "reopen" | "hand_off" {
  if (f.sentAt === null) return "send";
  return f.reply && repairsCheckbackAnswer(f.reply.body) === "no" ? "reopen" : "hand_off";
}

function gate(f: RepairsCheckbackFacts): OpsGateResult<RepairsCheckbackHold> {
  if (f.case.unitKind !== "truck" || !f.case.vehicleId) return { hold: "not_a_truck" };
  if (f.sentAt === null) {
    if (ms(f.at) < ms(f.case.closedAt) + REPAIRS_CHECKBACK_AFTER_MS) return { hold: "too_early" };
    if (!f.truck?.driverId) return { hold: "no_driver" };
    return { act: true };
  }
  if (f.reply === null) return { hold: "awaiting_reply" };
  // Any answer but YES/NO is a person's, and the desk keys a case by the unit's Samsara id (0653).
  if (repairsCheckbackStep(f) === "hand_off" && !f.truck?.samsaraId) return { hold: "unit_not_on_desk" };
  return { act: true };
}

export const repairsCheckbackPlaybook = definePlaybook<RepairsCheckbackFacts, RepairsCheckbackHold>({
  key: REPAIRS_CHECKBACK_PLAYBOOK_KEY,
  label: "Breakdown repair check-back",
  version: 1,
  signals: ["breakdowns"],
  // The case and the ledger are our own tables, read at the decision: no feed to go stale.
  facts: [],
  holdReasons: REPAIRS_CHECKBACK_HOLDS,
  // A day not yet passed, and an answer not yet come, are asked again; the others end the run GRAY.
  recheckHolds: ["too_early", "awaiting_reply"],
  // An hour: a reply also wakes the run at once (ORC-W2's `replied` sweep), so this only bounds the 24-hour silence.
  holdRecheckMin: 60,
  holdLabels: REPAIRS_CHECKBACK_HOLD_LABELS,
  gate,
  actions: [notifyDriverAction.key, reopenBreakdownAction.key, REPAIRS_HAND_OFF_ACTION],
  recheckAfterMin: 60,
  // Cycles, not acts (the engine counts every cycle but a re-check): 1 sends; 2 ends on YES, or reopens on NO, or hands
  // any other answer to a person; 3 sees the reopened case and ends GREEN — or, on a handed-off answer, hands it again,
  // which ATTACHES to the desk case cycle 2 opened (`openOrAttachCase`: a retry if that open failed, never a second
  // case). The fourth is `attempts_exhausted` on that desk case, as the road worker's own hand-off ends. With 2, a NO
  // ended `attempts_exhausted` before the run could see its own reopen.
  maxAttempts: 3,
  // No ladder is ruled for an unclear answer; the desk case is where the maintenance team already looks.
  escalation: [],
  caseCategory: "maintenance",
  severityOf: () => "normal",
  weeklyReport: { metrics: ["checkbacks_sent", "answered_yes", "reopened", "handed_to_person", "no_reply"] },
  limits: {
    // One text per close, and a truck has one case at a time (0681).
    perDriverPerDay: 1,
    // ESTIMATE: repaired-in-shop closes are a handful a week on this fleet; past 30 in a day is a starter bug.
    perOrgPerDay: 30,
  },
});
