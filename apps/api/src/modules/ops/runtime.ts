// What the runner (ORC-K3) needs from a playbook and from a capability, beyond their shared declarations.
//
// A playbook's DECLARATION is `PlaybookContract` (packages/shared, ORC-K1): pure, testable without a database.
// Its RUNTIME adds the two things only the API can do — read facts, and say which actions the gate's "act"
// means for this subject. Playbooks live in `orchestration/playbooks/<key>/` (lane P, D-ORC3); the runner
// receives them as a list, so this module never imports `orchestration/` (dependency direction, D-ORC1).
import type { DriverSendOutcome, OpsExecutionHold, OpsHarmFacts, OpsPosition, OpsReadToolDef, OpsReadToolResult, OpsRunOutcome, OpsSourceFreshness, OpsSuppressionHold, OpsWorkerCard, PlaybookContract } from "@silvicom/shared";
import type { z } from "zod";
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
  /**
   * The vehicle whose pilot and holdout lists govern THIS action, read when the run plans it (D-RW65): e.g. a
   * trailer case's text goes to the hauling truck's driver, so the truck is the vehicle. Absent = the run's own
   * vehicle (every playbook before D-RW65). `null` = no vehicle known — a driver-facing action is then only
   * watched (`effectiveMode`'s `driverFacing`).
   */
  pilotVehicleId?: string | null;
}

/**
 * An ACTION tool the model may call (D-ORC49): a capability the card lists, with what the MODEL supplies and how a
 * validated call becomes the runner's planned action. The model never names a driver, a truck or an id: the
 * subject is the run's (D-ORC49's subject scoping), so `plan` takes it from the facts.
 */
export interface OpsWorkerActionTool<TFacts> {
  /** An `ACTION_REGISTRY` key the card lists in `tools.action`. */
  key: string;
  description: string;
  /** What the model fills in. Strict-tool safe (`strictToolSchema` refuses otherwise); validated after the call. */
  input: z.ZodType<Record<string, unknown>>;
  /**
   * The field holding the model's words to the driver, framed by D-ORC70: slots only for figures, our links
   * only, at most `OPS_MESSAGE_MAX` characters once filled. Absent for an action that carries no message.
   */
  messageField?: string;
  /** The planned action, with the message already framed and its slots filled from this turn's facts. */
  plan(input: Record<string, unknown>, facts: TFacts, run: OpsRunRow): OpsPlannedAction;
}

/**
 * ORC-W1 (D-ORC62): what a playbook with a worker card adds. When present, the runner wakes the model only where
 * the deterministic rails have not held (D-ORC68: the gate said act, nothing suppressed) and the turn replaces
 * `plan`'s actions; `plan` stays the FALLBACK rule (D-ORC54), run when a turn cannot. Each action the model asks
 * for still goes through the runner's one action path (`actOne`): outbox, limits, replay, Watch = `would_act`.
 */
export interface OpsWorkerRuntime<TFacts = unknown> {
  card: OpsWorkerCard<TFacts, string, unknown>;
  /** The system prompt with its version (`prompt.v<N>.md`, D-ORC48). */
  system(): { text: string; version: number };
  /** The run's situation in a sentence or two — the first user message. The model reads the rest through tools. */
  opening(facts: TFacts, run: OpsRunRow): string;
  /** Read tools over THIS run's facts (subject-scoped by construction, D-ORC49). */
  readTools: ReadonlyArray<{ def: OpsReadToolDef<Record<string, unknown>>; read(facts: TFacts): OpsReadToolResult }>;
  actionTools: ReadonlyArray<OpsWorkerActionTool<TFacts>>;
  /**
   * Facts only the WORKER reads, added once per turn and never on the minute tick (lane P for ORC-I1, on RED's
   * behalf): a held run never wakes the model (D-ORC68), so reads that only the model needs — a 30-day history,
   * consent per channel — cost nothing on the stops the rails hold. Returns the run's facts with them added; the gate's
   * facts are unchanged, so the code rule and the freshness check decide exactly as before. A read that fails says
   * unknown inside the facts it returns; if `prepare` itself throws, the turn reads the run's facts without them.
   */
  prepare?(facts: TFacts, run: OpsRunRow, now: Date): Promise<TFacts>;
  /**
   * D-RW79: a `legit` close the worker must prove, the way `resolved` must cite a fact read after the act. Called
   * with a reason already on the card's list; returns null when the record shows it, else the words the model is
   * refused with (the turn then decides again, and a second refusal is the code rule's hand-off). A throw refuses.
   */
  confirmLegit?(reason: string, run: OpsRunRow): Promise<string | null>;
  /**
   * RW-R5 slice 1: true when THIS cycle's facts already decide the act, so the runner takes the code rule's plan and
   * wakes no model — a fact needs no judgement, and a turn could only add cost or a wrong answer (D-ORC68's reasoning
   * for held runs, applied to settled ones). The road worker's: a completed order closes the case it was drafted for.
   */
  skipTurn?(facts: TFacts, run: OpsRunRow): boolean;
}

export interface PlaybookRuntime<TFacts = unknown, THold extends string = string> {
  contract: PlaybookContract<TFacts, THold, unknown>;
  /** ORC-W1: the worker, when the playbook has a card with a prompt. Absent = the code rule alone, as before. */
  worker?: OpsWorkerRuntime<TFacts>;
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
  /**
   * D-ORC43: the facts as the DECISION reads them, without the clock — what the facts hash is taken over, so an
   * unchanged hold on unchanged facts is not written again on every re-check. Facts that carry the read's own
   * time (`now`, minutes so far, a sample's timestamp) hash differently every minute; without this, every
   * re-check is a "change" and the heartbeat saves nothing. Optional: absent, the whole facts are hashed.
   * Reviewers still see the whole facts (D-ORC31), stored whenever this projection changes.
   */
  decisionFacts?(facts: TFacts): unknown;
  /**
   * D-ORC118: where the decision put the truck — the sample its gate judged — so the runner can read the truck's
   * live-map row again right before an action and hold if it is stale or elsewhere (`positionRecheck`). Absent, or
   * null for these facts, = the playbook decides nothing on a position, and nothing is re-read.
   */
  usedPosition?(facts: TFacts): OpsPosition | null;
  /**
   * D-ORC118 (owner 2026-12-09): the driver's duty status the decision rested on — what the message would tell the
   * driver ("you are in the sleeper") — so the suppression right before an action holds unless the live clock and
   * the ELD log both still say exactly that. Absent, or null for these facts, = nothing is compared.
   */
  usedDutyStatus?(facts: TFacts): string | null;
}

/**
 * One capability's effect (D-ORC13): the collector that owns the credential implements it
 * (`modules/samsara/actions/messageDriver.ts`, lane M). `unknown` means the call may or may not have reached
 * the vendor — the outbox records it `unverified` and the reconcile decides, never a resend (D-ORC15).
 *
 * ORC-K6 (D-ORC38) adds the two answers that say, definitively, that NOTHING went out — so neither is a failure
 * and neither spends an attempt:
 * - `deferred`: not now — quiet hours, a 429's Retry-After, the app's motion lock. The action stays `pending`
 *   with its not-before at `until` (0704 `ops_defer_action`); the run waits until then, re-runs its gate on fresh
 *   facts and cancels the action if the gate now holds. Past the playbook's `maxDeferMin` it ends `expired`.
 * - `held`: never, for a reason the engine records as a hold — lane M's `opted_out` (D-ORC37). The action ends
 *   `cancelled`, the run ends `held` with that reason (GRAY, never RED), and nothing is judged as a send.
 * An executor that is unsure whether anything went out answers `unknown`, never one of these.
 */
export type OpsExecution =
  | { kind: "succeeded"; result: Record<string, unknown> }
  | { kind: "failed"; error: string }
  | { kind: "unknown"; error: string }
  | { kind: "deferred"; until: string; reason: string }
  | { kind: "held"; reason: OpsExecutionHold };

/**
 * What the runner hands an executor (D-ORC39, ORC-K6): the call, and who is making it. The runner sets
 * `principal` and `approvedBy` on every call (runner.test.ts "every executor is told the playbook, its version
 * and who approved"); they are optional in the type only so an executor's own tests may call it bare, and every
 * executor already reads an absent one as "not told" (`followups.open_case`, lane P's driver seam).
 */
export interface OpsExecuteCall {
  orgId: string;
  actionId: string;
  idempotencyKey: string;
  request: Record<string, unknown>;
  /**
   * `policy:<key>@<version>` — the playbook and the version that decided it (AI-NATIVE §10, audit E3). The
   * communication row and the audit row name it; `followups.open_case` refuses one of another playbook.
   */
  principal?: string;
  /** The person who confirmed it in `confirm` mode; null when the policy acted on its own. */
  approvedBy?: string | null;
}

export interface OpsActionExecutor {
  execute(a: OpsExecuteCall): Promise<OpsExecution>;
  /**
   * D-ORC110: Shadow runs every check and stops only at the executor, so the executor's OWN doors — consent, the
   * category opt-out, quiet hours (D-ORC51 checks 7–8, lane M's) — are asked without sending. Returns the reason the
   * real call would have been held or deferred (`no_consent`, `opted_out`, `quiet_hours` …), or null when it would
   * have gone. Reads only; never sends, never writes. Absent on a driver-facing executor = the shadow record says
   * `unchecked`, which is a measured gap, never "fine".
   *
   * It may also say WHERE the action would have gone (`OpsShadowAnswer.target`, D-ORC118): the driver and the number
   * a text would have reached, read by the same doors. Shadow's wrong-fact check compares those with the records at
   * that moment; the runner stores them on the `would_act` step beside `wouldStop`.
   */
  precheck?(a: OpsExecuteCall): Promise<string | null | OpsShadowAnswer>;
}

/** A precheck's answer with where the action would have gone (D-ORC118). Values are plain strings, read at the time. */
export interface OpsShadowAnswer {
  wouldStop: string | null;
  target: Readonly<Record<string, string | null>>;
}

/** Why a driver may not be messaged now (D-ORC35), with what says so — the in-shop line and its date, the status. */
export interface OpsSuppression {
  hold: OpsSuppressionHold;
  detail?: Record<string, unknown>;
}

/**
 * `subjectSuppression(orgId, vehicleId, driverId, now)` (D-ORC35, ORC-K6): asked before every driver-facing
 * action. The modules that know — the desk's `vehicleInShop` (lane C), the roster's truck status, the driver's
 * newest ELD duty status — are composed in `orchestration/opsRails.ts`, because this module imports no other
 * (D-ORC1); the runner is handed the function, as it is handed playbooks and executors.
 */
export type OpsSuppressionReader = (
  orgId: string,
  /** `dutyUsed`: the duty status the action's words rest on (`PlaybookRuntime.usedDutyStatus`); it must be the one in force now. */
  subject: { vehicleId: string | null; driverId: string | null; dutyUsed?: string | null },
  now: Date,
) => Promise<OpsSuppression | null>;

/**
 * D-ORC118: the truck's current position as the live map holds it (`vehicle_positions`, samsara's `readVehiclePosition`),
 * composed in `orchestration/opsRails.ts`. Null = no row. Throws when it cannot read: a failed read is not "fresh".
 */
export type OpsPositionReader = (orgId: string, vehicleId: string) => Promise<OpsPosition | null>;

/** The runner's tick (ORC-K3). Here, not in scheduler.ts, because the breaker's "2 ticks in a row" reads it too. */
export const OPS_RUNNER_INTERVAL_MS = 30_000;

/**
 * D-ORC36 (ORC-K6): how fresh each fact source is for one org, from the freshness readers that already exist
 * (`readSamsaraFeedHealth`, composed in `orchestration/opsRails.ts`). The runner derives each breaker from it
 * (`opsBreaker`); it never stores one. Throws when it cannot read — an empty list would read as "nothing stale".
 */
export type OpsSourceHealthReader = (orgId: string, now: Date) => Promise<readonly OpsSourceFreshness[]>;

/** The deferral an error carries (lane M's `samsaraDeferralOf`: a 429's Retry-After, an empty bucket), or null. */
export type OpsDeferralOf = (e: unknown) => { until: string; reason: string } | null;

/**
 * A playbook in a LIST: each one's facts type is its own, and the runner only ever hands a runtime's facts
 * back to that same runtime's gate, so the list erases it. Said once here instead of at every use.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the erasure described above
export type AnyPlaybookRuntime = PlaybookRuntime<any, string>;

/**
 * Lane M's driver-send outcome in the runner's words (D-ORC38, ORC-K6), so a driver-channel executor (lane P's
 * seam, `orchestration/playbooks/executors.ts`) maps it with one call instead of each seam choosing:
 * - `sent`, `replayed` → succeeded, with the ledger row's id;
 * - `uncertain` → unknown: recorded `unverified`, never re-sent (D-ORC15);
 * - `opted_out` → a recorded hold (D-ORC37): not a failure, no attempt spent, nothing judged as a send;
 * - `held` (quiet hours) → deferred until the window opens, which the caller knows and passes as
 *   `quietHoursEnd` (the carrier's zone and the playbook's window are not the runner's). Without one it is a
 *   failure, as before ORC-K6 — never a deferral to a guessed time;
 * - `refused` → failed, with lane M's reason code.
 */
export function opsExecutionOfDriverSend(out: DriverSendOutcome, quietHoursEnd: string | null): OpsExecution {
  switch (out.outcome) {
    case "sent":
    case "replayed":
      return { kind: "succeeded", result: { outcome: out.outcome, communicationId: out.communicationId } };
    case "uncertain":
      return { kind: "unknown", error: `uncertain (communication ${out.communicationId ?? "not recorded"})` };
    case "opted_out":
      return { kind: "held", reason: "opted_out" };
    case "held":
      return quietHoursEnd ? { kind: "deferred", until: quietHoursEnd, reason: out.reason } : { kind: "failed", error: `held: ${out.reason}` };
    case "refused":
      return { kind: "failed", error: `refused: ${out.reason}` };
  }
}
