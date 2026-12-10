import { FleetpalError } from "../errors.js";
import type { FleetpalIdsToRecord } from "./ports.js";

/**
 * What one FleetPal write run says happened (REPAIR-WORKER-PLAN D-RW8), in this module's words.
 * `orchestration/fleetpalWriteExecutor.ts` turns it into the ops runner's (`OpsExecution`), as
 * `notifyDriverExecutor.ts` does for messaging — `fleetpal` imports nothing of `ops` (`lint:boundaries`).
 *
 * The kinds are strict about what went out, because the runner is:
 *   • `refused` and `retry_later` both mean NOTHING reached FleetPal in this run — the runner reads its `failed`
 *     as "reached nobody" and its `deferred` as no attempt spent. So they are answered ONLY while this run has sent
 *     no write. Once one has, every later stop is `unconfirmed` (the runner's `unknown`: recorded `unverified`,
 *     never resent), and the next run's look-ups find what landed. The lookup-first rule is what makes a re-run
 *     safe, never a retry.
 *   • A write that times out or meets a 5xx MAY have landed: `unconfirmed`, never retried (`client.ts` attempts a
 *     write once). That is exactly the case FleetPal's missing idempotency key makes dangerous (M16).
 *   • A READ that cannot reach FleetPal wrote nothing: `retry_later`, in `LOOKUP_RETRY_MS`.
 *   • A 429 is answered before the vendor acts: `retry_later` at its `Retry-After`, while nothing went out yet.
 *   • A READ of 360's own data that fails (a table, the bill's storage, a port) wrote nothing either: `retry_later`,
 *     in `LOOKUP_RETRY_MS` — an outage is never "refused" (audit 2026-12-09 F#4: it was, spending an attempt).
 *   • 401/403/404/400 are answers, not accidents: `refused`, naming the kind and the vendor's stable field codes.
 *     The exact shape of a refused ROLE is an RW-F0 item; the spec documents 403 as `{detail}` (`Error.required =
 *     [detail]`), which `errors.ts` already reads.
 */
export type FleetpalWriteOutcome =
  /** `approvedBy` + `approvedVersion`: the person and the 360 order version the write was proved against (D-RW41 §4). */
  | { kind: "done"; ids: FleetpalIdsToRecord & { issueId?: string }; wrote: string[]; approvedBy: string; approvedVersion: number }
  | { kind: "refused"; reason: string }
  | { kind: "retry_later"; until: string; reason: string }
  | { kind: "unconfirmed"; detail: string; wrote: string[] };

export const LOOKUP_RETRY_MS = 5 * 60_000;
/** `parseRetryAfter`'s own fallback, for a 429 that named no wait. */
const RATE_LIMIT_FALLBACK_MS = 30_000;

/** A step that cannot go on. Thrown inside a run, turned into an outcome once, at its edge. */
export class WriteStop extends Error {
  constructor(readonly reason: string, readonly retryAt: string | null = null) {
    super(reason);
    this.name = "WriteStop";
  }
}

/**
 * A read of 360's OWN data failed — a staging table, the bill's storage, the order or case port (F#4). Not a
 * refusal: nothing is wrong with the order, the database or storage just did not answer. Before any write it is
 * `retry_later`; after one it is `unconfirmed`, like every stop once something went out.
 */
export class ReadFailed extends Error {
  constructor(readonly what: string, cause: unknown) {
    super(`360_read_failed: ${what}: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = "ReadFailed";
  }
}

/** Runs a read of 360's own data; anything it throws that is not already a stop becomes `ReadFailed`. */
export async function read360<T>(what: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (e) {
    if (e instanceof WriteStop || e instanceof ReadFailed || e instanceof WriteUnconfirmed) throw e;
    throw new ReadFailed(what, e);
  }
}

/** A write FleetPal may have received without our seeing the answer. */
export class WriteUnconfirmed extends Error {
  constructor(readonly detail: string) {
    super(detail);
    this.name = "WriteUnconfirmed";
  }
}

const waitOf = (e: FleetpalError, now: Date): string =>
  new Date(now.getTime() + (e.retryAfterSec !== null ? e.retryAfterSec * 1000 : RATE_LIMIT_FALLBACK_MS)).toISOString();

function refusal(e: FleetpalError): string {
  const codes = Object.entries(e.codes).map(([field, code]) => `${field}=${code}`).join(",");
  return `fleetpal_${e.kind}${e.status ? `_${e.status}` : ""}${codes ? ` (${codes})` : ""}: ${e.message}`;
}

/** A FleetPal error answering a look-up: that call sent nothing. */
export function stopOfRead(e: unknown, now: Date): WriteStop {
  if (!(e instanceof FleetpalError)) return new WriteStop(`fleetpal_read_failed: ${String(e)}`);
  if (e.kind === "rate_limit") return new WriteStop("fleetpal_rate_limit", waitOf(e, now));
  if (e.kind === "transport" || e.kind === "server") {
    return new WriteStop(`fleetpal_unreachable: ${e.message}`, new Date(now.getTime() + LOOKUP_RETRY_MS).toISOString());
  }
  return new WriteStop(refusal(e));
}

/** A FleetPal error answering a write: whether it may have landed decides unconfirmed versus a refusal. */
export function stopOfWrite(e: unknown, now: Date): WriteStop | WriteUnconfirmed {
  if (!(e instanceof FleetpalError)) return new WriteUnconfirmed(`fleetpal_write_unconfirmed: ${String(e)}`);
  if (e.kind === "transport" || e.kind === "server") return new WriteUnconfirmed(`fleetpal_write_unconfirmed: ${e.message}`);
  if (e.kind === "rate_limit") return new WriteStop("fleetpal_rate_limit", waitOf(e, now));
  return new WriteStop(refusal(e));
}

/** The outcome of a run that threw `err` after sending the writes named in `wrote`. */
export function outcomeOfStop(err: unknown, wrote: readonly string[], now: Date): FleetpalWriteOutcome {
  const sent = wrote.length > 0 ? ` (this run already wrote: ${wrote.join(", ")})` : "";
  if (err instanceof WriteUnconfirmed) return { kind: "unconfirmed", detail: `${err.detail}${sent}`, wrote: [...wrote] };
  if (err instanceof ReadFailed && wrote.length === 0) {
    return { kind: "retry_later", until: new Date(now.getTime() + LOOKUP_RETRY_MS).toISOString(), reason: "360_read_failed" };
  }
  if (err instanceof WriteStop) {
    if (wrote.length > 0) return { kind: "unconfirmed", detail: `stopped: ${err.reason}${sent}`, wrote: [...wrote] };
    if (err.retryAt) return { kind: "retry_later", until: err.retryAt, reason: err.reason.split(":")[0]! };
    return { kind: "refused", reason: err.reason };
  }
  // Our own bug, or the order port refusing (`order_record_refused`, e.g. RW006 a different id already recorded): never "nothing went
  // out" once a write was sent — the id that failed to record is found again by the next run's look-up.
  const message = err instanceof Error ? err.message : String(err);
  return wrote.length > 0 ? { kind: "unconfirmed", detail: `${message}${sent}`, wrote: [...wrote] } : { kind: "refused", reason: message };
}
