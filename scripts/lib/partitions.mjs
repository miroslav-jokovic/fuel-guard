/**
 * THE naming rule for partition children — one place, read by every script that lists tables
 * (Q-ORC1 amendment, 2026-12-02, `docs/plans/architecture/orchestrator-log/2026-12-02-ORC-K2.md`).
 *
 * A partitioned table `<parent>` (relkind 'p', `partition by range`) has exactly two kinds of child:
 *   - `<parent>_yYYYYmMM` — one month, created ahead of time by the migration that owns the parent
 *     (`ops_ensure_partitions()` for the `ops_*` tables, 0689+);
 *   - `<parent>_default`  — the catch-all for a row whose month was never created. It should stay
 *     empty; `partition_health()` + `scripts/platform-health.mjs` page when it is not.
 *
 * Children are folded into their parent everywhere a table is listed — the schema snapshot
 * (`gen-schema-snapshot.mjs`), the manifest/lifecycle gates (`check-table-modules.mjs`,
 * `check-table-lifecycle.mjs`), and the nightly drift check (`schema-drift.mjs`) — because a child
 * is a storage detail of its parent, not a table anybody owns. Without the fold, production gaining a
 * month that the migrations never built reads as drift, and the snapshot changes every month.
 *
 * The SQL that CREATES children builds the same names; the ops matrix asserts every child the
 * database holds matches `isPartitionChildName`, so the two sides cannot drift apart.
 *
 * Pure, dependency-free: `schema-drift.yml` and `platform-health.yml` run without `pnpm install`.
 */

/** `<parent>_y2026m12` or `<parent>_default`. Months 01–12 only. */
export const PARTITION_CHILD_RE = /^([a-z_][a-z0-9_]*?)_(y\d{4}m(?:0[1-9]|1[0-2])|default)$/;

export function isPartitionChildName(name) {
  return PARTITION_CHILD_RE.test(name);
}

/**
 * The parent a table name folds into, or null. A name is a child ONLY when its stem is a known
 * partitioned parent — `fuel_prices_default` stays a table of its own unless `fuel_prices` is
 * partitioned. Pass the parents the source you are reading knows about.
 */
export function partitionParentOf(name, parents) {
  const m = PARTITION_CHILD_RE.exec(name);
  return m && parents.has(m[1]) ? m[1] : null;
}

/** Folds a list of table names: children disappear into their parent; order and duplicates of the rest kept. */
export function foldTableNames(names, parents) {
  return names.filter((n) => partitionParentOf(n, parents) === null);
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Rewrites every child name inside a line of text to its parent — for catalog renderings where the
 * child name is embedded (`ops_playbook_runs_y2026m12_due_at_idx`, `ON public.ops_playbook_runs_default
 * USING …`, `ops_playbook_steps_y2027m01.ops_append_only …`). Only stems in `parents` are rewritten.
 */
export function foldPartitionNamesInText(text, parents) {
  if (parents.size === 0) return text;
  const stems = [...parents].sort((a, b) => b.length - a.length).map(escape).join("|");
  return text.replace(new RegExp(`\\b(${stems})_(?:y\\d{4}m(?:0[1-9]|1[0-2])|default)(?![a-z0-9])`, "g"), "$1");
}

/**
 * Folds a fingerprint (one string per catalog object) and removes the duplicates the fold creates:
 * twelve months of the same index become one line, so two databases that hold different numbers of
 * months fingerprint identically. Sorted, as the drift diff expects.
 */
export function foldFingerprint(lines, parents) {
  return [...new Set(lines.map((l) => foldPartitionNamesInText(l, parents)))].sort();
}

/** Self-test cases, run by each script's own --self-test. Returns failure messages. */
export function partitionRuleSelfTest() {
  const fails = [];
  const parents = new Set(["ops_playbook_runs", "ops_action_events"]);
  const check = (name, got, want) => {
    if (JSON.stringify(got) !== JSON.stringify(want)) fails.push(`${name}: got ${JSON.stringify(got)}`);
  };
  check("a month child folds", partitionParentOf("ops_playbook_runs_y2026m12", parents), "ops_playbook_runs");
  check("the default child folds", partitionParentOf("ops_action_events_default", parents), "ops_action_events");
  check("month 13 is not a child", partitionParentOf("ops_playbook_runs_y2026m13", parents), null);
  check("an unpartitioned stem is not a child", partitionParentOf("fuel_prices_default", parents), null);
  check("the parent itself is not a child", partitionParentOf("ops_playbook_runs", parents), null);
  check("names fold to their parents", foldTableNames(["a", "ops_playbook_runs", "ops_playbook_runs_y2027m01", "ops_playbook_runs_default"], parents), ["a", "ops_playbook_runs"]);
  check(
    "embedded names fold",
    foldPartitionNamesInText("index ops_playbook_runs_y2026m12_due_at_idx CREATE INDEX … ON public.ops_playbook_runs_y2026m12 USING btree", parents),
    "index ops_playbook_runs_due_at_idx CREATE INDEX … ON public.ops_playbook_runs USING btree",
  );
  check(
    "a longer name sharing the prefix is left alone",
    foldPartitionNamesInText("table ops_playbook_runs_y2026m12x", parents),
    "table ops_playbook_runs_y2026m12x",
  );
  check(
    "more months fold to the same fingerprint",
    foldFingerprint(["t ops_playbook_runs_default", "t ops_playbook_runs_y2026m12"], parents),
    foldFingerprint(["t ops_playbook_runs_default", "t ops_playbook_runs_y2026m12", "t ops_playbook_runs_y2027m01"], parents),
  );
  return fails;
}
