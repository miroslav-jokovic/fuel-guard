import { z } from "zod";
import { defineAction, type ActionContract } from "./capabilities/action.js";
import { recordId } from "./recordId.js";
import { FOLLOW_UP_CATEGORIES, FOLLOW_UP_SEVERITIES, FOLLOW_UP_SOURCE_KINDS, FOLLOW_UP_SUBJECTS } from "./followUpRules.js";
import { playbookRuleKey } from "./followUpEscalation.js";

/**
 * `followups.open_case` — a playbook opens, attaches to or re-opens its case through the capability registry,
 * under the runner's mode (OPERATIONS-ORCHESTRATOR-PLAN D-ORC40, D-ORC13; ORC-C4). Since Q-ORC22 a driver's STOP on
 * the driver line opens its case through the same capability, as the second input shape below: no playbook, so no
 * mode and no runner — the driver's own act, called by `orchestration/driverStopCases.ts`.
 *
 * ── WHY A CAPABILITY AND NOT A CALL ────────────────────────────────────────────────────────────────
 * The runner mode-gates capabilities and nothing else (ORC-K3). A playbook that called `openOrAttachCase`
 * itself would need its own copy of the mode rule to keep Watch from opening cases — P2's rejected shortcut
 * (orchestrator-log 2026-12-03-ORC-P2.md, "Not done" 1(c)). As a capability, Watch records `would_act` like any
 * other action and the desk shows only real work; `confirm` and `act` open the case, and the executor
 * (modules/followups/actions/openCase.ts) runs only there.
 *
 * ── THE DECLARATION ────────────────────────────────────────────────────────────────────────────────
 * - `reversible`: a case is a desk line a person closes "not a problem"; nothing outside our data moves.
 * - `approval: none`: the case IS the human checkpoint, so opening it asks no person first (D-ORC40).
 * - `sectionRequired: admin`: the field names who confirms, and nobody should. Until the runner runs an
 *   approval-`none` action in `confirm` without waiting (ORC-K6; today it waits for every action, ORC-K3), a
 *   case held for confirmation is the admins' to release — the narrowest section, never a desk's managers
 *   confirming their own desk's work into existence.
 * - Browser-safe, like messaging's declaration (driverMessagingContract.ts): the registry (`ACTION_REGISTRY`)
 *   and the confirm route read it in shared; the effect lives in the api module that owns `follow_ups`.
 */

/**
 * The engine's own cases (D-ORC40): they report on the engine, so they open in every mode but `off`, one per
 * org × playbook × kind. Their rule key carries the kind (`play:idling:limit_breach`), so each kind dedupes on
 * its own (D-ORC8) and a playbook's ladder never climbs one (`playbookOfRuleKey` reads it as no playbook).
 */
export const FOLLOW_UP_ENGINE_CASE_KINDS = ["limit_breach", "connector_stale", "harmful_send", "breaker_tripped"] as const;
export type FollowUpEngineCaseKind = (typeof FOLLOW_UP_ENGINE_CASE_KINDS)[number];

const PLAYBOOK_KEY_RE = /^[a-z][a-z0-9_]{1,40}$/;

/** A playbook's case, or one of the engine's own (D-ORC40). */
export const openPlaybookCaseInputSchema = z
  .object({
    /** The playbook whose case it is: the rule key is `play:<key>` and the principal `policy:<key>`. */
    playbookKey: z.string().regex(PLAYBOOK_KEY_RE),
    /** Null for the playbook's own case; an engine case names its kind (D-ORC40). */
    engineCase: z.enum(FOLLOW_UP_ENGINE_CASE_KINDS).nullable().default(null),
    category: z.enum(FOLLOW_UP_CATEGORIES),
    /** D-ORC12: a critical signal is `urgent`. */
    severity: z.enum(FOLLOW_UP_SEVERITIES),
    subjectKind: z.enum(FOLLOW_UP_SUBJECTS),
    /** Samsara's id for a unit or driver, the canonical card id, or the connector's name (0695). */
    subjectKey: z.string().trim().min(1).max(200),
    subjectName: z.string().trim().max(200).nullable(),
    /** The signal row the case points at (D-ORC7); null for an engine case that has none. */
    source: z.object({ kind: z.enum(FOLLOW_UP_SOURCE_KINDS), id: z.string().trim().min(1).max(200) }).nullable(),
    runId: recordId().nullable(),
    /** When the signal happened. */
    at: z.iso.datetime({ offset: true }),
    /** How many days back the playbook may re-open its own close (D-ORC8). */
    windowDays: z.number().int().min(1).max(30),
  })
  .strict();
export type OpenPlaybookCaseInput = z.infer<typeof openPlaybookCaseInputSchema>;

/**
 * A driver's STOP on the driver line (Q-ORC22, followUpStopCase.ts): no playbook decided it, so it names none —
 * the case's rule key, category and severity are derived from the stopped category by the executor, never sent.
 */
export const openDriverStopCaseInputSchema = z
  .object({
    driverStop: z.object({
      /** The category of the text the STOP answered (`driverMessageCategory`); null for an uncategorised one. */
      stoppedCategory: z.enum(FOLLOW_UP_CATEGORIES).nullable(),
    }).strict(),
    /** Samsara's id for the driver — the desk's key for a driver subject (0653 D-WD4). */
    subjectKey: z.string().trim().min(1).max(200),
    subjectName: z.string().trim().max(200).nullable(),
    /** When the STOP arrived. */
    at: z.iso.datetime({ offset: true }),
  })
  .strict();
export type OpenDriverStopCaseInput = z.infer<typeof openDriverStopCaseInputSchema>;

export const openCaseInputSchema = z.union([openPlaybookCaseInputSchema, openDriverStopCaseInputSchema]);
export type OpenCaseInput = z.infer<typeof openCaseInputSchema>;

/** The case's rule key: `play:<playbook>`, or `play:<playbook>:<kind>` for an engine case. */
export function openCaseRuleKey(i: Pick<OpenPlaybookCaseInput, "playbookKey" | "engineCase">): string {
  return i.engineCase ? `${playbookRuleKey(i.playbookKey)}:${i.engineCase}` : playbookRuleKey(i.playbookKey);
}

/**
 * A playbook case's title on the desk, from its rule key: "Automatic check · idling", and for an engine case
 * "Automatic check · idling · limit breach". Null for a Samsara rule's key. A playbook case has no rule in the
 * warning desk's catalogue, so without this it read "Samsara alert".
 */
export function playbookCaseLabel(ruleKey: string): string | null {
  const m = /^play:([a-z][a-z0-9_]{1,40})(?::([a-z_]+))?$/.exec(ruleKey);
  if (!m) return null;
  return [`Automatic check · ${m[1]!.replace(/_/g, " ")}`, ...(m[2] ? [m[2].replace(/_/g, " ")] : [])].join(" · ");
}

export const openCaseAction = defineAction({
  key: "followups.open_case",
  module: "followups",
  target: "followups.case",
  intent: "open_case",
  input: openCaseInputSchema,
  risk: "reversible",
  approval: "none",
  idempotency: "required",
  timeoutMs: 10_000,
  auditAction: "followups.case_opened",
  sectionRequired: "admin",
});

/** Spread into `ACTION_REGISTRY` (capabilities/index.ts) with one line. */
export function followUpCaseActions(): ActionContract[] {
  return [openCaseAction];
}
