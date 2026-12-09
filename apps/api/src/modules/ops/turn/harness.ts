// The harness (OPERATIONS-ORCHESTRATOR-PLAN v2 D-ORC51; ORC-W1): what an action the model asks for must pass
// BEFORE the runner's action path takes it. The first check that says no wins; its key is the `tool` step's
// `hold_reason` and its words (`OPS_HARNESS_WORDS`) are what the model reads back, so it can choose otherwise.
//
// D-ORC51's twelve checks, and where each one lives — the harness restates none of the runner's:
//   1 tool_not_on_card  · 2 wrong_subject · 3 switched_off · 4 stale_data, position_stale/_changed
//   · 5 driving / duty_disagree · 6 in_shop                                                   — HERE, in order
//   7 consent / opt-out · 8 quiet hours                                — the channel's executor (lane M), which answers
//                                                                        `held: opted_out` or `deferred`; the runner
//                                                                        records either and the turn stops there
//   9 limits                                                           — `actOne` (D-ORC11), every mode but off
//  10 frame_failed     · 11 already_done                               — HERE, after the rails above
//  12 needs_approval                                                   — `actOne`: an approval action waits for a person
// So the order holds end to end: everything here runs before `actOne` is asked, and `actOne` asks its own in turn.
// Check 3 is read here AND in `actOne` (D-ORC11: read before every action, never cached) — here only so the model
// is told "switched off" in words instead of the turn ending without a reason it can read.
import { actionReachesDriver, freshnessHold, OPS_HARNESS_WORDS, OPS_MESSAGE_MAX, orgPlaybookMode, type ActionContract, type OpsFact, type OpsHarnessCheck, type OpsMessageSlot, type OpsPosition } from "@silvicom/shared";
import type { OpsRunRow, OpsStore } from "../store.js";
import type { OpsFactsRead, OpsPlannedAction, OpsPositionReader, OpsSuppressionReader, OpsWorkerActionTool, PlaybookRuntime } from "../runtime.js";
import { checkPositionNow } from "../positionRail.js";

export type HarnessVerdict = { ok: true; planned: OpsPlannedAction; positionNow?: OpsPosition } | { ok: false; check: OpsHarnessCheck; words: string };

const no = (check: OpsHarnessCheck, more = ""): HarnessVerdict => ({ ok: false, check, words: more ? `${OPS_HARNESS_WORDS[check]} ${more}` : OPS_HARNESS_WORDS[check] });

/** The step key a model's action is recorded and keyed under: the capability's own name, one per cycle (D-ORC62). */
export const workerActionStepKey = (capability: string) => `w_${capability.split(".").pop()!.replace(/[^a-z0-9_]/g, "_")}`.slice(0, 63);

/**
 * The key one worker action is recorded under (lane P for ORC-I1, on RED's behalf): `w_<capability>`, or, when the
 * tool's plan names a variant, `w_<capability>_<variant>` — idling's `w_notify_driver_first` says WHICH message it
 * was, so the playbook's own record (`ownRecord`) spaces the next one and counts it against the driver's day, as it
 * does the code rule's `first`. A plan key outside that shape is replaced by the base: the model never names a key.
 */
function workerStepKey(name: string, planned: string): string {
  const base = workerActionStepKey(name);
  return planned.startsWith(`${base}_`) && /^[a-z][a-z0-9_]{0,62}$/.test(planned) ? planned : base;
}
const isWorkerStepOf = (name: string, key: string) => key === workerActionStepKey(name) || key.startsWith(`${workerActionStepKey(name)}_`);

const SLOT = /\{([a-z_]+)\}/g;
const LINK = /https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|io|co|us|ly|app)\b/i;

/**
 * D-ORC70: the model's words with each `{slot}` filled from a fact THIS turn read. Any digit outside a slot, a link,
 * an unknown slot or one whose fact was not read, or a filled text over `OPS_MESSAGE_MAX`, fails the frame.
 * Returns the filled text, or why not in words the model can act on.
 */
export function frameMessage(text: string, slots: readonly OpsMessageSlot[], facts: ReadonlyMap<string, OpsFact>): { ok: true; text: string } | { ok: false; why: string } {
  const own = text.replace(SLOT, "");
  if (/\d/.test(own)) return { ok: false, why: "A figure is in your own words; put every number through a slot." };
  if (LINK.test(own)) return { ok: false, why: "A link is in the message; links are added by us, never written." };
  let missing: string | null = null;
  const filled = text.replace(SLOT, (_m, name: string) => {
    const slot = slots.find((s) => s.name === name);
    if (!slot) return (missing ??= `{${name}} is not one of this worker's slots (${slots.map((s) => `{${s.name}}`).join(", ")}).`), "";
    const fact = facts.get(slot.fromFact);
    // Two different answers (the idling recordings, 2026-12-04: 18 of 36 turns lost their message to the first): a fact
    // NOT READ is "read it first"; a fact read and UNKNOWN is "leave the slot out" — re-reading cannot help.
    if (!fact) return (missing ??= `{${name}} needs ${slot.fromFact}; read ${slot.fromFact.split(".")[0]} first.`), "";
    if (fact.value === null || fact.value === undefined) return (missing ??= `{${name}} is unknown for this problem (${slot.fromFact} is empty); write the message without {${name}}.`), "";
    return String(fact.value);
  });
  if (missing) return { ok: false, why: missing };
  if (filled.trim().length === 0) return { ok: false, why: "The message is empty." };
  // D-ORC112 B9 (lane P, on RED's behalf): a slot's VALUE can come from outside (Samsara's geocoder fills {place}),
  // so the link rule is checked again on the filled text — a link reaches a driver only from us. Digits are not:
  // a slot exists to carry a figure, and a street number in a place is the place.
  if (LINK.test(filled)) return { ok: false, why: "A slot's value carries a link; that slot cannot be used in this message." };
  if (filled.length > OPS_MESSAGE_MAX) return { ok: false, why: `Filled, the message is ${filled.length} characters; at most ${OPS_MESSAGE_MAX}.` };
  return { ok: true, text: filled };
}

export interface HarnessContext {
  run: OpsRunRow;
  pb: PlaybookRuntime<unknown>;
  read: OpsFactsRead<unknown>;
  /** The drivers the run's own code rule would reach — the run's subject, derived, never named by the model. */
  subjectDrivers: ReadonlySet<string>;
  /** Facts this turn has read, by id. */
  facts: ReadonlyMap<string, OpsFact>;
  /** Action step keys already taken this cycle, this turn included. */
  taken: ReadonlySet<string>;
  registry: Readonly<Record<string, ActionContract>>;
  store: OpsStore;
  suppression?: OpsSuppressionReader;
  /** D-ORC118: the live map's row for the truck, read again at this call. */
  position?: OpsPositionReader;
  now: Date;
}

/** Checks 1–6, 10 and 11 of D-ORC51 for one action call, in order. */
export async function checkAction(h: HarnessContext, tool: OpsWorkerActionTool<unknown> | undefined, name: string, rawInput: unknown): Promise<HarnessVerdict> {
  const card = h.pb.worker!.card;
  const c = h.pb.contract;
  // 1. The card lists it, the playbook declares it, the registry has it.
  const contract = h.registry[name];
  if (!tool || !card.tools.action.includes(name) || !c.actions.includes(name) || !contract) return no("tool_not_on_card");
  const input = tool.input.safeParse(rawInput);
  if (!input.success) return no("frame_failed", `The call's input is not valid: ${input.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}.`);

  // 10 (framed early, so `plan` gets the filled text; its verdict is still reported after checks 2–6). A plan
  // cannot be built from unframed words, and the subject check needs the plan.
  let values = input.data;
  let frame: { ok: true; text: string } | { ok: false; why: string } | null = null;
  if (tool.messageField) {
    frame = frameMessage(String(values[tool.messageField] ?? ""), card.slots, h.facts);
    if (frame.ok) values = { ...values, [tool.messageField]: frame.text };
  }
  const planned = tool.plan(values, h.read.facts, h.run);

  // 2. The subject: the action reaches only the run's own driver, and its capability is the tool's.
  if (planned.capability !== name || (planned.driverId !== null && !h.subjectDrivers.has(planned.driverId))) return no("wrong_subject");
  // 3. The switches, read now.
  const sw = await h.store.readSwitches(h.run.org_id, c.key);
  if (sw.globalDisabled || orgPlaybookMode(sw.playbookMode, sw.orgCap) === "off") return no("switched_off");
  // 4. The facts the run decided on are still inside their bounds (D-ORC6).
  if (freshnessHold(c.facts, h.read.observedAt, h.now)) return no("stale_data");
  // 4b. D-ORC118: the truck is still where the decision put it, NOW — its live-map row read again at this call, fresh
  // and within the gate's own same-place radius. A turn that took two minutes acted on a 2 min 5 s old sample (12-05).
  const pos = await checkPositionNow(h.position, h.run, h.pb, h.read.facts, h.now);
  if (pos?.verdict) {
    const d = pos.verdict.detail;
    return no(pos.verdict.hold, d.ageMs === null ? "" : `Read ${Math.round(d.ageMs / 1000)} s ago, ${d.movedMeters} m from where these facts put it.`);
  }
  // 5–6. The one suppression (D-ORC35, D-ORC71), for an action that reaches a driver.
  if (actionReachesDriver(contract) && h.suppression) {
    const s = await h.suppression(h.run.org_id, { vehicleId: h.run.vehicle_id, driverId: planned.driverId, dutyUsed: h.pb.usedDutyStatus?.(h.read.facts) ?? null }, h.now);
    if (s) return s.hold === "driving" || s.hold === "duty_unknown" ? no("driving") : s.hold === "duty_disagree" ? no("duty_disagree") : no("in_shop");
  }
  // 10. The frame.
  if (frame && !frame.ok) return no("frame_failed", frame.why);
  // 11. Once per cycle.
  if ([...h.taken].some((k) => isWorkerStepOf(name, k))) return no("already_done");
  return { ok: true, planned: { ...planned, stepKey: workerStepKey(name, planned.stepKey) }, ...(pos?.live ? { positionNow: pos.live } : {}) };
}
