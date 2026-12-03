// What the runner (ORC-K3) needs from a playbook and from a capability, beyond their shared declarations.
//
// A playbook's DECLARATION is `PlaybookContract` (packages/shared, ORC-K1): pure, testable without a database.
// Its RUNTIME adds the two things only the API can do — read facts, and say which actions the gate's "act"
// means for this subject. Playbooks live in `orchestration/playbooks/<key>/` (lane P, D-ORC3); the runner
// receives them as a list, so this module never imports `orchestration/` (dependency direction, D-ORC1).
import type { OpsHarmFacts, OpsRunOutcome, PlaybookContract } from "@silvicom/shared";
import type { OpsRunRow } from "./store.js";

export interface OpsFactsRead<TFacts> {
  facts: TFacts;
  /** When each declared fact was true at its source (sample time, not fetch time); null = missing (D-ORC6). */
  observedAt: Readonly<Record<string, string | null | undefined>>;
}

/** One action the gate's "act" means for this subject, in the order they should happen. */
export interface OpsPlannedAction {
  /** Stable within the playbook (`message_driver`); with the run's cycle it makes the idempotency key. */
  stepKey: string;
  /** An `ACTION_REGISTRY` key the playbook declares in `contract.actions`. */
  capability: string;
  /** Input as it will be sent — and as it is stored on the outbox row, so redact before returning it. */
  request: Record<string, unknown>;
  /** Who receives it, for the per-driver limit (D-ORC11); null for an action on no driver. */
  driverId: string | null;
}

export interface PlaybookRuntime<TFacts = unknown, THold extends string = string> {
  contract: PlaybookContract<TFacts, THold, unknown>;
  /** Read the facts the gate needs for this run's subject. Org-scoped: `orgId` is the run's. */
  gather(orgId: string, run: OpsRunRow, now: Date): Promise<OpsFactsRead<TFacts>>;
  /** Checked after freshness and before the gate: is the problem gone? Null = still there. */
  resolved(facts: TFacts): OpsRunOutcome | null;
  plan(facts: TFacts, run: OpsRunRow): readonly OpsPlannedAction[];
  /**
   * What this cycle's facts say about the recipient of a send, for D-ORC33's machine harm check (ORC-K5): opted
   * out, outside the window, driving, who HOS puts on the truck, in the shop. Read from the facts the playbook
   * ALREADY gathered — never a second read at send time, which would judge the send on facts it was not decided
   * on. Optional: a playbook that does not say leaves those kinds UNCHECKED, which promotion counts
   * (`harmUnchecked`) and refuses `confirm → act` on, rather than reading silence as "fine".
   */
  harmFacts?(facts: TFacts, action: OpsPlannedAction): OpsHarmFacts;
}

/**
 * One capability's effect (D-ORC13): the collector that owns the credential implements it
 * (`modules/samsara/actions/messageDriver.ts`, lane M). `unknown` means the call may or may not have reached
 * the vendor — the outbox records it `unverified` and the reconcile decides, never a resend (D-ORC15).
 */
export type OpsExecution =
  | { kind: "succeeded"; result: Record<string, unknown> }
  | { kind: "failed"; error: string }
  | { kind: "unknown"; error: string };

export interface OpsActionExecutor {
  execute(a: { orgId: string; actionId: string; idempotencyKey: string; request: Record<string, unknown> }): Promise<OpsExecution>;
}

/**
 * A playbook in a LIST: each one's facts type is its own, and the runner only ever hands a runtime's facts
 * back to that same runtime's gate, so the list erases it. Said once here instead of at every use.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the erasure described above
export type AnyPlaybookRuntime = PlaybookRuntime<any, string>;
