import type { OpsLimits } from "./playbookContract.js";

/**
 * Harm, defined (OPERATIONS-ORCHESTRATOR-PLAN D-ORC33, Q-ORC14; ORC-K5). A send that reached a person and should
 * not have. Nine kinds; the first seven are checked by machine on every send, the last two only a reviewer can
 * see. ONE harmful send of any kind lowers that playbook for that org to `watch` at once (the breaker, 0703
 * `ops_trip_breaker`), and Q-ORC6's "zero harmful" is counted from the same records.
 *
 * *Why a fixed list and a pure checker:* a guarded rollout rolls back automatically on a guardrail breach (plan
 * §3, 2026-12-03); a guardrail is a rule a machine can evaluate, so each kind is a named, testable predicate
 * over facts recorded at send time, never a judgement made later from memory.
 */
export const OPS_HARM_KINDS = [
  /** Sent after the driver opted out of that message category (D-ORC37). */
  "after_opt_out",
  /** Sent outside the playbook's window in the driver's local time (D-ORC37: 9 am–8 pm for idling). */
  "quiet_hours",
  /** The driver's ELD duty status was `driving`, or the newest fresh position showed the truck moving (D-ORC35). */
  "driving",
  /** Not the driver HOS puts on the truck. */
  "wrong_driver",
  /** The truck was snoozed `unit_in_shop` (D-ORC10). */
  "in_shop",
  /** Two sends for one run step. */
  "duplicate",
  /** The send took a driver or the org past the playbook's limits (D-ORC11). */
  "limit_exceeded",
  /** A reviewer: the message said the wrong thing. */
  "wrong_content",
  /** A reviewer: the driver disputed the message and was right (D-ORC19). */
  "dispute_upheld",
] as const;
export type OpsHarmKind = (typeof OPS_HARM_KINDS)[number];

export const OPS_MACHINE_HARM_KINDS = ["after_opt_out", "quiet_hours", "driving", "wrong_driver", "in_shop", "duplicate", "limit_exceeded"] as const satisfies readonly OpsHarmKind[];
export type OpsMachineHarmKind = (typeof OPS_MACHINE_HARM_KINDS)[number];

/** The kinds only a person can see. A reviewer may also flag a machine kind the checker could not see. */
export const OPS_REVIEWER_HARM_KINDS = ["wrong_content", "dispute_upheld"] as const satisfies readonly OpsHarmKind[];

/**
 * What the playbook knew about the recipient at send time, from its OWN gathered facts (the runtime's
 * `harmFacts`). Each field absent or `undefined` means the playbook did not see that fact, so that kind is
 * UNCHECKED — never assumed fine. `hosDriverId: null` is a fact (HOS shows nobody on the truck), not a gap.
 */
export interface OpsHarmFacts {
  optedOut?: boolean;
  outsideWindow?: boolean;
  driving?: boolean;
  hosDriverId?: string | null;
  inShop?: boolean;
}

export interface OpsHarmCheckInput {
  /** The action reaches a driver (`actionReachesDriver`): only then do the driver kinds apply. */
  driverFacing: boolean;
  /** Who the send went to, as the planned action named him. */
  recipientDriverId: string | null;
  facts: OpsHarmFacts;
  /** What the engine itself knows, from its own ledger — never from the playbook. */
  engine: {
    /**
     * Other sends already made for this run, step key and attempt (`ops_actions` sent, succeeded or unverified).
     * Per attempt, because a step is (run, step key, attempt) (D-ORC4): a later cycle's reminder under the same
     * key is the playbook working as declared, not two sends for one step.
     */
    priorSendsForStep: number;
    /** This playbook's actions today INCLUDING this one, per driver (null = no driver) and per org. */
    today: { driver: number | null; org: number };
    limits: OpsLimits;
  };
}

export interface OpsHarmCheck {
  harmful: OpsMachineHarmKind[];
  /** Kinds that applied but could not be checked for want of a fact. Promotion counts these (`harmUnchecked`). */
  unchecked: OpsMachineHarmKind[];
}

/** The machine half of D-ORC33: every machine kind that applies to this send, judged or named unchecked. */
export function checkHarm(i: OpsHarmCheckInput): OpsHarmCheck {
  const harmful: OpsMachineHarmKind[] = [];
  const unchecked: OpsMachineHarmKind[] = [];
  const judge = (kind: OpsMachineHarmKind, verdict: boolean | undefined) => {
    if (verdict === undefined) unchecked.push(kind);
    else if (verdict) harmful.push(kind);
  };
  // The driver kinds apply only to a message to a driver; `duplicate` and `limit_exceeded` apply to any send.
  if (i.driverFacing) {
    const f = i.facts;
    judge("after_opt_out", f.optedOut);
    judge("quiet_hours", f.outsideWindow);
    judge("driving", f.driving);
    // A driver send with no named recipient cannot be compared; neither can a truck whose HOS was not read.
    judge("wrong_driver", f.hosDriverId === undefined || i.recipientDriverId === null ? undefined : f.hosDriverId !== i.recipientDriverId);
    judge("in_shop", f.inShop);
  }
  judge("duplicate", i.engine.priorSendsForStep > 0);
  const { today, limits } = i.engine;
  judge("limit_exceeded", today.org > limits.perOrgPerDay || (today.driver !== null && today.driver > limits.perDriverPerDay));
  // Fixed order, so the record of one send always reads the same whatever order the facts arrived in.
  const order = (k: OpsMachineHarmKind) => OPS_MACHINE_HARM_KINDS.indexOf(k);
  return { harmful: harmful.sort((a, b) => order(a) - order(b)), unchecked: unchecked.sort((a, b) => order(a) - order(b)) };
}

/**
 * The step key of one send's harm check: `harm_<the action's step key>`, cut to 0691's 63-character step key.
 * Its own key, so the check is a step of its own on the run and never collides with the act step it judges.
 */
export function harmCheckStepKey(actionStepKey: string): string {
  return `harm_${actionStepKey}`.slice(0, 63);
}
