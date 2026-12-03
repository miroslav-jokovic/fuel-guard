import type { z } from "zod";
import type { AppSection } from "../auth.js";

/**
 * One typed action on an outside system or on our own data — the WRITE half of the capability registry
 * (OPERATIONS-ORCHESTRATOR-PLAN D-ORC13, building AI-NATIVE-PLATFORM-PLAN D-AIN3's write fields).
 *
 * ── Why this is a declaration and not a function ─────────────────────────────────────────────────
 * Browser-safe by construction, like EFS's `CapabilityContract` (`efs/types.ts`), which this generalises:
 * Zod and plain data, nothing that reaches a vendor. The behaviour — the vendor call — lives in the
 * collector module that owns the credential (`modules/messaging/actions/messageDriver.ts`), so a playbook
 * can name an action and the runner can check its risk, approval and mode ceiling without ever being
 * able to import the SDK that performs it (D-ORC1; OWASP LLM06: authorisation enforced in code, below
 * the decision).
 *
 * ── Risk decides the ceiling, not the playbook ───────────────────────────────────────────────────
 * `risk` is a property of the ACTION, so two playbooks calling the same action cannot disagree about how
 * dangerous it is. `money` and `irreversible` can never run in `act` in this plan's horizon (D-ORC13: card
 * holds stay `confirm` with a second approver, AIN-7/CCF6); `modeCeilingForRisk` is the one place that rule
 * is written, and `effectiveMode` (ops/modes.ts) applies it before every action.
 */

/** How much damage one wrong call does — OpenAI's tool-risk axes, collapsed to the four this fleet needs. */
export const ACTION_RISKS = ["read", "reversible", "irreversible", "money"] as const;
export type ActionRisk = (typeof ACTION_RISKS)[number];

/** Who must say yes before the action runs in `confirm`. */
export const ACTION_APPROVALS = ["none", "user_confirm", "second_approver"] as const;
export type ActionApproval = (typeof ACTION_APPROVALS)[number];

/**
 * The highest mode an action of this risk may ever run in. `confirm` means a person with the action's
 * section confirms each one on the desk; `act` means a policy principal runs it alone.
 *
 * Returned as the literal so callers compare ranks through `OPS_MODE_RANK` rather than restating the
 * order here.
 */
export function modeCeilingForRisk(risk: ActionRisk): "act" | "confirm" {
  return risk === "money" || risk === "irreversible" ? "confirm" : "act";
}

/** `<module>.<verb_object>` — the module is the collector that owns the credential (D-ORC13). */
const ACTION_KEY_RE = /^[a-z][a-z0-9_-]*\.[a-z][a-z0-9_]*$/;

/** Longest a single outside call may block a runner tick. The runner ticks every 30 s (D-ORC4). */
export const ACTION_MAX_TIMEOUT_MS = 120_000;

export interface ActionContract<TInput extends z.ZodType = z.ZodType> {
  /** Unique across the registry, `<module>.<verb>` — e.g. `messaging.message_driver`, `efs.card_lock`. */
  key: string;
  /** The module that owns the credential and implements the call. */
  module: string;
  /** What kind of thing is changed — `samsara.driver`, `efs.card`, `fleetpal.work_order`. */
  target: string;
  /** Coarse verb for reports; several keys may share one (EFS's two `override_clear` mechanisms). */
  intent: string;
  input: TInput;
  risk: ActionRisk;
  approval: ActionApproval;
  /**
   * Always `required`. A field, not an assumption, so a reader of the declaration sees it and the
   * registry test can assert it: the key is persisted BEFORE the outside call (D-ORC14, brandur.org).
   */
  idempotency: "required";
  timeoutMs: number;
  /** `audit_logs.action` written when it runs. */
  auditAction: string;
  /**
   * The section whose work the action is (D-ORC13's declaration). Since Q-ORC23 (2026-12-03) it no longer
   * decides who CONFIRMS a held action — that is the managers of the desk listing the case
   * (`canDecideHeldAction`, ops/deciders.ts), so nothing gates on this field today. Kept because D-ORC13
   * declares it and other lanes' actions carry it; whether to drop it is recorded in orchestrator-log
   * 2026-12-03-orc-q23-desk-confirm.md for the coordinator.
   */
  sectionRequired: AppSection;
}

export class ActionContractError extends Error {
  constructor(key: string, problem: string) {
    super(`Action "${key}": ${problem}`);
    this.name = "ActionContractError";
  }
}

/**
 * Declares an action, refusing one that breaks the registry's rules at module load — a malformed action
 * fails the first test that imports it, never a live run.
 *
 * Pins `TInput` the way `defineContract` does, so the implementation and the runner infer the same body.
 */
export function defineAction<TInput extends z.ZodType>(contract: ActionContract<TInput>): ActionContract<TInput> {
  const { key } = contract;
  if (!ACTION_KEY_RE.test(key)) throw new ActionContractError(key, "key must be <module>.<verb>, lower snake case");
  if (!key.startsWith(`${contract.module}.`)) throw new ActionContractError(key, `key must start with its module "${contract.module}."`);
  if (!(ACTION_RISKS as readonly string[]).includes(contract.risk)) throw new ActionContractError(key, `unknown risk "${contract.risk}"`);
  if (!(ACTION_APPROVALS as readonly string[]).includes(contract.approval)) throw new ActionContractError(key, `unknown approval "${contract.approval}"`);
  if (contract.idempotency !== "required") throw new ActionContractError(key, "idempotency must be required");
  if (!Number.isInteger(contract.timeoutMs) || contract.timeoutMs <= 0 || contract.timeoutMs > ACTION_MAX_TIMEOUT_MS) {
    throw new ActionContractError(key, `timeoutMs must be an integer in 1..${ACTION_MAX_TIMEOUT_MS}`);
  }
  // A read changes nothing, so asking a person to approve one is ceremony; anything that moves money or
  // cannot be undone must name who approves it. Both directions are refused rather than defaulted.
  if (contract.risk === "read" && contract.approval !== "none") throw new ActionContractError(key, "a read needs no approval");
  if ((contract.risk === "money" || contract.risk === "irreversible") && contract.approval === "none") {
    throw new ActionContractError(key, `a ${contract.risk} action must name an approval`);
  }
  if (!contract.auditAction.trim()) throw new ActionContractError(key, "auditAction is required");
  return contract;
}

/**
 * Does this action reach a driver (D-ORC33's driver kinds, D-ORC34's counsel attestation)? Read off the
 * declaration's own `target` — "what kind of thing is changed" — whose object is `driver` for every action that
 * puts something in front of a driver (`messaging.driver`, `samsara.driver`). Derived, not a second flag a
 * collector could forget to set: a new driver-messaging action is driver-facing by the target it must declare.
 */
export function actionReachesDriver(contract: Pick<ActionContract, "target">): boolean {
  return contract.target.split(".").pop() === "driver";
}

/** A keyed, frozen set of actions; refuses a duplicate key instead of letting the second one win. */
export function buildActionRegistry(actions: readonly ActionContract[]): Readonly<Record<string, ActionContract>> {
  const out: Record<string, ActionContract> = {};
  for (const a of actions) {
    if (out[a.key]) throw new ActionContractError(a.key, "declared twice");
    out[a.key] = a;
  }
  return Object.freeze(out);
}
