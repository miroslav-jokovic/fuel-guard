/**
 * The shape of one retention rule (`RETENTION_RULES`, dataRetentionPolicy.ts). Its own file since 2026-12-04 (ORC-V1),
 * when the call transcripts' rule put the policy one line over the 500-line budget: the policy file keeps the WINDOWS
 * and the gate's parse target (`scripts/check-table-lifecycle.mjs` reads RETENTION_RULES there), the type lives here.
 */
export interface RetentionRule {
  table: string;
  /** Column the cutoff compares against (rows strictly older are pruned). */
  timeColumn: string;
  keepDays: number;
  /** "id": select ids past cutoff → delete by id (needs an `id` column). "timeSlice": delete oldest-first
   *  30-day slices (for composite-PK tables). */
  strategy: "id" | "timeSlice";
  /** False for global caches without an org_id column. */
  orgScoped: boolean;
  /** Extra filter, e.g. jobs: only finished runs. Column → value-list (IN). */
  onlyWhenIn?: { column: string; values: string[] };
  /**
   * A row past `keepDays` breaks a promise — a source's terms, an owner's ruling — and does not only take space
   * (DISPATCH-WORKERS-PLAN D-DSW75: "a purge that falls behind is a breach of the source's terms, not only
   * bloat"). Such a table is not held to the per-run cap that lets every other backlog converge over days: the
   * run drains it until nothing is past the cutoff or its time budget ends (dataRetention.ts), and its oldest row
   * is published on `/api/version` and paged on when older than the window allows (retentionHealth.ts).
   */
  mustKeepUp?: true;
  /** Why this retention is safe — the policy rationale, kept next to the number. */
  why: string;
}
