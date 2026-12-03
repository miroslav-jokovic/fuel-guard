import { FOLLOW_UP_CATEGORY_LABELS } from "./followUpContract.js";
import { FOLLOW_UP_CATEGORIES, type FollowUpCategory } from "./followUpRules.js";

/**
 * A driver's STOP on the driver line opens one case for the people who manage the driver (OPERATIONS-ORCHESTRATOR-PLAN
 * Q-ORC22, ruled 2026-12-03: orchestrator-log `2026-12-03-rulings-q16-q23.md`).
 *
 * ── WHY A CASE ─────────────────────────────────────────────────────────────────────────────────────
 * Q-ORC16 stands as built: a STOP ends every text to that number, and silences the app only for the category it
 * answered (D-ORC37). Before Q-ORC22 nothing told a person, so a driver who said STOP became silently harder to
 * reach. The case says "replied STOP to ___" on the desk of the section that owns the stopped message's category
 * (`FOLLOW_UP_CATEGORY_SECTION`), so somebody talks to them.
 *
 * ── ONE CASE PER DRIVER PER STOPPED CATEGORY (D-ORC8) ──────────────────────────────────────────────
 * The rule key carries the category (`stop:idling`), the subject is the driver, so 0653's unique index keeps one
 * open case per (org, driver, category): a second STOP to the same kind of text attaches ("warned again"), a STOP
 * to another kind opens its own. No playbook closes a STOP case, so none re-opens one either: a person's close
 * stands, and the next STOP after it is a new case.
 *
 * ── A STOP TO A TEXT WITH NO CATEGORY ──────────────────────────────────────────────────────────────
 * The office's one-to-one texts and the training links carry no category (their template key has no category
 * namespace, `driverMessageCategory`), and a STOP may come with no text of ours in three days at all. Those open a
 * `compliance` case: the case's fact is the driver withdrawing consent to our texts — the consent record the FCC
 * order D-ORC37 cites — and compliance is owned by the safety section, the one that keeps the driver's
 * qualification file and is on call (FOLLOW_UP_ON_CALL_DESK). Its own rule key (`stop:uncategorised`) keeps it a
 * separate case from a STOP to an HOS reminder, should one ever be sent under `compliance.*`.
 *
 * Pure: no clock, no I/O.
 */
export const FOLLOW_UP_STOP_RULE_PREFIX = "stop:";

/** The category of the case a STOP to an uncategorised text opens — see the header for why compliance. */
export const DRIVER_STOP_UNCATEGORISED_CASE_CATEGORY: FollowUpCategory = "compliance";

const UNCATEGORISED = "uncategorised";

/** `stop:<category>`, or `stop:uncategorised` for a STOP to a text with no category. */
export const driverStopRuleKey = (stopped: FollowUpCategory | null): string => `${FOLLOW_UP_STOP_RULE_PREFIX}${stopped ?? UNCATEGORISED}`;

/** The case's category: the stopped message's own, so its section's desk lists it (FOLLOW_UP_CATEGORY_SECTION). */
export const driverStopCaseCategory = (stopped: FollowUpCategory | null): FollowUpCategory => stopped ?? DRIVER_STOP_UNCATEGORISED_CASE_CATEGORY;

/**
 * The desk's title for a STOP case, from its rule key: "Replied STOP to idling texts", "Replied STOP to our texts".
 * The driver's name is the line's subject beside it. Null for any other rule key.
 */
export function driverStopCaseLabel(ruleKey: string): string | null {
  if (!ruleKey.startsWith(FOLLOW_UP_STOP_RULE_PREFIX)) return null;
  const rest = ruleKey.slice(FOLLOW_UP_STOP_RULE_PREFIX.length);
  if (rest === UNCATEGORISED) return "Replied STOP to our texts";
  if (!(FOLLOW_UP_CATEGORIES as readonly string[]).includes(rest)) return null;
  return `Replied STOP to ${FOLLOW_UP_CATEGORY_LABELS[rest as FollowUpCategory].toLowerCase()} texts`;
}
