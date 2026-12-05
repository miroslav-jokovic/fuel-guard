// How the idling playbook's step keys name a text's kind — the code rule's `first`, the worker's
// `w_notify_driver_first`. Its own file, out of `world.ts`, so a reader of recorded steps (the Shadow comparison,
// replay/shadowCompare.ts) can name them without loading the world's live reads and their module graph.
import type { IdleTextKind } from "@silvicom/shared";

const KINDS: readonly string[] = ["first", "second", "evening"] satisfies IdleTextKind[];

/**
 * The worker's message of one kind is recorded as `w_notify_driver_<kind>` (`idlingWorkerKind`, harness
 * `workerStepKey`): the turn wakes only when the rule says that kind is due, and the model's message stands in for it.
 */
export const IDLING_WORKER_STEP_PREFIX = "w_notify_driver_";

/** The kind a step key records: the code rule's `first`, or the worker's `w_notify_driver_first`; else null. */
export function idlingStepKind(stepKey: string): IdleTextKind | null {
  const k = stepKey.startsWith(IDLING_WORKER_STEP_PREFIX) ? stepKey.slice(IDLING_WORKER_STEP_PREFIX.length) : stepKey;
  return KINDS.includes(k) ? (k as IdleTextKind) : null;
}
