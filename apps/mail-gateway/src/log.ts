import type { MailGatewayCycleCounts } from "@silvicom/shared";

/**
 * The gateway's only way to write a log line (§6 Logs): counts and error CLASSES, never an address,
 * a subject, a message id or a token. CloudWatch keeps these 30 days, and anyone who can read the
 * log group would otherwise be reading dispatcher mail.
 *
 * That is enforced by shape, not by care: `LogEvent` has no free-text field, only closed words and
 * numbers, and `log.test.ts` fails if any other file in `src/` calls `console.*`. An error is logged
 * by its class name (`MailboxRefused`, `GraphThrottled`, …) — the names are this program's own.
 *
 * `CANARY_OPENED` is printed bare as well: it is the pattern setup.sh's metric filter and alarm
 * watch (D-BMR14), and it must not depend on JSON parsing.
 */
export type ErrorClass =
  | "MailboxRefused" | "MailboxOverQuota" | "GraphThrottled" | "CursorReset" | "GraphFailed"
  | "RefusedCall" | "DoorNotReady" | "TokenFailed" | "SecretSignInRefused" | "Timeout"
  | "CallTimedOut" | "NetworkFailed" | "DatabaseFailed" | "Unexpected";

export type LogEvent =
  | { event: "cycle_skipped"; reason: "lease_held" | "disabled" | "not_ready" | "secret_window_closed" }
  | { event: "cycle_end"; counts: MailGatewayCycleCounts; ms: number }
  | { event: "mailbox_error"; class: ErrorClass }
  | { event: "cycle_error"; class: ErrorClass }
  | { event: "draft_error"; class: ErrorClass }
  | { event: "canary"; result: "refused" | "opened" | "not_found" | "error" };

export type Logger = (e: LogEvent) => void;

export const consoleLogger: Logger = (e) => {
  if (e.event === "canary" && e.result === "opened") console.log("CANARY_OPENED");
  console.log(JSON.stringify(e));
};

const KNOWN = new Set<ErrorClass>(["MailboxRefused", "MailboxOverQuota", "GraphThrottled", "CursorReset", "GraphFailed", "RefusedCall", "DoorNotReady", "TokenFailed", "SecretSignInRefused", "Timeout"]);

/**
 * An error's class name if it is one of ours, else a word for the runtime's own failures, else "Unexpected".
 * Never its message. The three runtime words were added 2026-12-09: almost every run of the previous day ended
 * as a bare "Unexpected" or a silent 50 s timeout, and nobody could tell which call failed.
 *  · CallTimedOut   — a call passed its own time limit (`AbortSignal.timeout` throws a `TimeoutError`).
 *  · NetworkFailed  — `fetch` itself failed (a TypeError from undici: DNS, reset, TLS).
 *  · DatabaseFailed — the postgres driver's error, from the server or about the connection (the SQLSTATE stays in
 *                     the database's own log).
 */
export function errorClass(e: unknown): ErrorClass {
  const name = (e as { name?: unknown } | null)?.name;
  if (typeof name === "string" && KNOWN.has(name as ErrorClass)) return name as ErrorClass;
  if (name === "TimeoutError" || name === "AbortError") return "CallTimedOut";
  if (name === "PostgresError") return "DatabaseFailed";
  // postgres.js's own connection and protocol errors are plain Errors with a code (CONNECTION_CLOSED,
  // CONNECTION_DESTROYED, CONNECT_TIMEOUT, …, its `errors.js`). They are named too, by the code's family only.
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof code === "string" && /^(CONNECTION_|CONNECT_|UNSAFE_TRANSACTION|MAX_PARAMETERS|SASL_|AUTH_TYPE)/.test(code)) return "DatabaseFailed";
  if (e instanceof TypeError && /fetch failed/i.test(e.message)) return "NetworkFailed";
  return "Unexpected";
}
