/**
 * The one ledger interface every action goes through, whatever table records it (D-ORC14, Q-ORC9 (a)).
 *
 * ── Generalised from EFS, not invented ───────────────────────────────────────────────────────────
 * `apps/api/src/modules/efs/orchestrator/ledger.ts` has run card writes through this exact sequence since
 * Step 3.4 — `assertOrgCapacity → assertNoneInFlight → insertPending → markSent → settle` — and its header
 * already describes the second adapter as "a seam, not a second table". This is that seam with the card
 * types lifted out: the method names and order are EFS's, so `cardLedger()` satisfies
 * `LedgerAdapter<CardMutationContext, PendingRow>` structurally without a line of EFS changing.
 *
 * Storage per target where a plan already ruled it:
 *   - EFS keeps `efs_card_mutations` (frozen evidence).
 *   - McLeod keeps `mcleod_write_requests/_events` (D-MK6 — the register outranks the orchestrator plan).
 *   - Everything else uses the generic outbox `ops_actions` + `ops_action_events` (ORC-K2) — PH-62's outbox.
 *
 * ── The order is the contract ────────────────────────────────────────────────────────────────────
 * 1. The two `assert*` checks are COUNTS over the ledger and fail closed: a ledger that cannot be read is a
 *    reason not to act.
 * 2. `insertPending` writes the row, carrying the idempotency key, BEFORE anything leaves. A replayed key
 *    returns the first outcome or refuses; it never sends twice.
 * 3. `markSent` is written immediately before each outside call and fails closed — nothing has left yet.
 * 4. `settle` is the terminal write and is loud but never fatal: the call already happened, and failing now
 *    would tell the operator nothing happened when something did.
 */
export interface LedgerAdapter<TCtx, TPendingRow, TSettlePatch = Record<string, unknown>> {
  /** The org-wide ceiling for this target. Fail-closed. */
  assertOrgCapacity(ctx: TCtx): Promise<void>;
  /** Refuse a second action while one is unresolved on the same subject. Fail-closed. */
  assertNoneInFlight(ctx: TCtx): Promise<void>;
  /** Opens the row BEFORE anything is dispatched. Throws on a refused or replayed key. */
  insertPending(ctx: TCtx, row: TPendingRow): Promise<{ id: string }>;
  /** One call per outside call. `stepIndex` is null for an action that is not a sequence. */
  markSent(ctx: TCtx, actionId: string, stepIndex: number | null): Promise<void>;
  /** The terminal write. */
  settle(ctx: TCtx, actionId: string, patch: TSettlePatch): Promise<void>;
}
