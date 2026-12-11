import {
  FOLLOW_UP_RUN_STATE_LABELS,
  REPAIR_WORK_ORDERS_HOLD_LABELS,
  runHoldText,
  REPAIR_ISSUE_PRIORITIES,
  REPAIR_PRIORITY_CLASSES,
  REPAIR_WORK_ORDER_PRIORITIES,
  type RepairPriorityClass,
  type RepairWorkOrderGap,
  type RepairWorkOrderRunDto,
  type RepairWorkOrderDto,
  type RepairWorkOrderPriority,
} from "@silvicom/shared";

/**
 * How a 360 repair work order is named on the Open work orders page and in its drawer (RW-W2). One place, so
 * the table row and the drawer title never say the same order two ways.
 */

/** "Truck 702", "Trailer 5310"; a unit the roster no longer names keeps its kind. */
export function repairUnitLabel(o: Pick<RepairWorkOrderDto, "unit">): string {
  const kind = o.unit.kind === "truck" ? "Truck" : "Trailer";
  return o.unit.number ? `${kind} ${o.unit.number}` : `${kind} (not on the roster)`;
}

/** Where the work is done: our own shop, a named FleetPal store, or not decided yet. */
export function repairPlaceLabel(o: Pick<RepairWorkOrderDto, "workPlace" | "vendorPlace" | "fleetpalVendorLocationId">): string {
  if (o.workPlace === "own_shop") return "Our shop";
  if (o.workPlace !== "vendor") return "Not chosen yet";
  const p = o.vendorPlace;
  if (!p) return "A FleetPal shop no longer on the list";
  const name = p.name ?? p.vendorName ?? "FleetPal shop";
  const town = [p.city, p.state].filter(Boolean).join(", ");
  return town ? `${name} · ${town}` : name;
}

/** Who drafted it and from what: a worker from a bill or a breakdown, or a person by hand. */
export function repairSourceLabel(o: Pick<RepairWorkOrderDto, "source" | "draftedBy">): string {
  const from = o.source === "bill" ? "A repair bill" : o.source === "case" ? "A breakdown" : "Entered by hand";
  if (o.draftedBy.kind === "run") return `${from} · drafted automatically`;
  return o.draftedBy.name ? `${from} · ${o.draftedBy.name}` : from;
}

/**
 * FleetPal's two enums in office words (D-RW33). The labels follow the spec's own descriptions — "`SCHEDULED`
 * planned work, `NON_SCHEDULED` unplanned, `EMERGENCY` roadside or breakdown" — and the option list is the
 * contract's, so a value FleetPal adds reaches this map through a type error, not a silent gap.
 */
export const REPAIR_PRIORITY_WORDS: Record<RepairWorkOrderPriority, string> = { HIGH: "High", MEDIUM: "Medium", LOW: "Low" };
export const REPAIR_CLASS_WORDS: Record<RepairPriorityClass, string> = {
  SCHEDULED: "Scheduled — planned work",
  NON_SCHEDULED: "Not scheduled — unplanned",
  EMERGENCY: "Emergency — roadside or breakdown",
};
/** A proposed FleetPal issue's priority (0753: FleetPal's `IssueRequest` enum, D-RW56); an unknown one reads as sent. */
const ISSUE_PRIORITY_WORDS: Record<(typeof REPAIR_ISSUE_PRIORITIES)[number], string> = { CRITICAL: "Critical", HIGH: "High", MEDIUM: "Medium", LOW: "Low" };
export const repairIssuePriorityWords = (p: string): string => ISSUE_PRIORITY_WORDS[p as keyof typeof ISSUE_PRIORITY_WORDS] ?? p;
export const repairPriorityOptions = () => REPAIR_WORK_ORDER_PRIORITIES.map((v) => ({ value: v, label: REPAIR_PRIORITY_WORDS[v] }));
export const repairClassOptions = () => REPAIR_PRIORITY_CLASSES.map((v) => ({ value: v, label: REPAIR_CLASS_WORDS[v] }));

/** "a, b and c". */
const list = (words: string[]) => (words.length <= 1 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);

const FIELD_WORDS = { priority: "priority", repairPriorityClass: "repair class", started: "when the work began" } as const;

/** "priority, repair class and when the work began" — what an approval still needs, in one sentence's words. */
export function repairMissingWords(missing: ReadonlyArray<keyof typeof FIELD_WORDS>): string {
  return list(missing.map((k) => FIELD_WORDS[k]));
}

/**
 * What a draft still needs before it can be sent for approval (audit W#7), in one sentence's words — "where the work
 * is done, the part for 2 repairs and an estimate". The gaps are 0737's own checks (`repairWorkOrderGaps`).
 */
export function repairGapWords(gaps: readonly RepairWorkOrderGap[]): string {
  return list(
    gaps.map((g) => {
      if (g.kind === "place") return "where the work is done";
      if (g.kind === "jobLines") return "at least one repair";
      if (g.kind === "amount") return "an estimate";
      return g.lines === 1 ? "the part for 1 repair" : `the part for ${g.lines} repairs`;
    }),
  );
}

/**
 * Why an approved order is not in FleetPal, in words (D-RW66): "Held — Ran out of attempts". The state's words and
 * the engine's hold words are the Follow-ups desk's (`FOLLOW_UP_RUN_STATE_LABELS`, `runHoldText`); the playbook's own
 * holds read as its declaration names them (`REPAIR_WORK_ORDERS_HOLD_LABELS`) — the same three sources the desk's
 * drawer reads, so the two pages never word one run two ways.
 */
export function repairRunWords(run: Pick<RepairWorkOrderRunDto, "state" | "reason">, holdLabels: Readonly<Record<string, string>> = REPAIR_WORK_ORDERS_HOLD_LABELS): string {
  const state = FOLLOW_UP_RUN_STATE_LABELS[run.state];
  return run.reason ? `${state} — ${runHoldText(run.reason, holdLabels)}` : state;
}
