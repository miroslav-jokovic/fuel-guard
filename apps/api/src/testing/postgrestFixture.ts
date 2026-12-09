import type { RecordedQuery } from "./supabaseRecorder.js";

/**
 * A `supabaseRecorder` fixture that behaves like PostgREST instead of like an array.
 *
 * ── WHY THIS EXISTS, AND IT IS A MEASURED FAILURE RATHER THAN A TIDY-UP ───────────────────────
 * ⚠ **`createSupabaseRecorder`'s flat-array fixture applies no filters, no order, no limit and no
 * column projection** — it hands every row to every query. That is fine for asserting what a
 * service ASKED for, which is what the recorder is for, and it is silently wrong for asserting what
 * a service GOT. Both halves have cost this repo a green test that proved nothing:
 *
 *   · a flat array answered a query for April with March's rows ([[supabase-recorder-does-not-filter]]);
 *   · B3 dropped `revokes` from its authorizations select and NOTHING went red, because the fake
 *     returned whole rows — so *"honours a revoked release"* passed against a service that never
 *     read the revocation.
 *
 * So any test whose property is about NARROWING — the live invitation, marks counted against it,
 * one org's rows and not another's — needs the fake to narrow, or the property is unasserted.
 *
 * ⚠ It lives here rather than beside one test because the second copy is where the drift starts:
 * `applicantChecklist.test.ts` and `applicantBoard.test.ts` assert the same narrowing about the same
 * tables, and two hand-rolled fakes would eventually disagree about which one PostgREST is.
 *
 * ── WHAT IT DELIBERATELY DOES NOT DO ──────────────────────────────────────────────────────────
 * No joins, no `or`, no `not`. A fixture that grew into a query engine would be a second
 * database to maintain and to be wrong in its own way; when a service needs more than this, the
 * honest answer is a PGlite matrix in `supabase/tests/`, which runs the real planner.
 */

/** One fixture row. `org_id` belongs on it — the tenant filter should be real here too. */
export type FixtureRow = Record<string, unknown>;

/**
 * Build a fixture over these rows.
 *
 * Applies, in PostgREST's order: the filters the query made (`eq`, `in`, `is`), then `order`, then
 * `limit` and `range`, then the `select` list as a projection.
 */
export function postgrestFixture(rows: readonly FixtureRow[]): (q: RecordedQuery) => FixtureRow[] {
  return (q: RecordedQuery) => {
    let out = rows.filter((row) =>
      q.ops.every((op) => {
        if (op.method === "match" && op.args[0] && typeof op.args[0] === "object") {
          return Object.entries(op.args[0] as Record<string, unknown>).every(([col, want]) => matches(cellOf(row, col), want));
        }
        if (!(op.method in COMPARE) || typeof op.args[0] !== "string") return true;
        return COMPARE[op.method]!(cellOf(row, op.args[0]), op.args[1]);
      }),
    );

    // Order and limit BEFORE the projection, as PostgREST does: a query may order by a column it does not
    // select (`.select("profile_version_id").order("version")` — "the newest version's profile"). Until
    // 2026-11-03 the projection ran first, so such an order sorted on a column that was no longer there and
    // silently did nothing; ads D1c's verdict test found it by picking the OLDEST opening version.
    const order = q.ops.find((o) => o.method === "order");
    if (order) {
      const col = String(order.args[0]);
      const asc = (order.args[1] as { ascending?: boolean } | undefined)?.ascending !== false;
      // Numbers as numbers (a version 10 is after a version 2); everything else as PostgREST's ISO text sorts.
      const cmp = (x: unknown, y: unknown) =>
        typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
      out = [...out].sort((a, b) => cmp(a[col], b[col]) * (asc ? 1 : -1));
    }

    const limit = q.ops.find((o) => o.method === "limit");
    if (limit) out = out.slice(0, Number(limit.args[0]));
    // `.range(from, to)` is inclusive at both ends, applied after order like `limit` (CQ3's reader pages this way;
    // without it a fixture answered every page with every row and a paging loop never ended).
    const range = q.ops.find((o) => o.method === "range");
    if (range) out = out.slice(Number(range.args[0]), Number(range.args[1]) + 1);

    // ⚠ The projection is the half that caught B3's missing `revokes`: a service that never selects
    // a column must not be handed it, or the test cannot tell reading from not reading.
    const select = q.ops.find((o) => o.method === "select")?.args[0];
    if (typeof select === "string" && select !== "*") {
      const cols = select.split(",").map((c) => c.trim());
      out = out.map((row) =>
        Object.fromEntries(
          cols.flatMap((c) => {
            const picked = project(row, c);
            return picked ? [picked] : [];
          }),
        ),
      );
    }

    return out;
  };
}

/**
 * One select item — `col`, or PostgREST's JSON path `alias:col->key->>key` (Q-HM14 reads one key of
 * a draft that way, so the payload itself never leaves the database).
 *
 * ⚠ A path is EVALUATED against the fixture row's real jsonb rather than looked up by its alias, so a
 * fixture holds `payload: { questionnaire: { applying_as } }` exactly as the table does, and a service
 * whose path names the wrong key gets null — which is what PostgREST would hand it. `->>` returns
 * text; a missing key anywhere on the path is null, never a throw.
 */
function project(row: FixtureRow, item: string): [string, unknown] | null {
  const [alias, expr] = item.includes(":") ? item.split(":", 2) as [string, string] : [null, item];
  const parts = expr.split(/(->>|->)/);
  const col = parts[0]!;
  if (parts.length === 1) return col in row ? [alias ?? col, row[col]] : null;
  if (!(col in row)) return null;
  let value: unknown = row[col];
  let key = col;
  for (let i = 1; i < parts.length; i += 2) {
    key = parts[i + 1]!;
    value = value && typeof value === "object" ? (value as Record<string, unknown>)[key] ?? null : null;
    if (parts[i] === "->>" && value !== null) value = typeof value === "string" ? value : JSON.stringify(value);
  }
  return [alias ?? key, value];
}

/**
 * The cell a filter names — a column, or a JSON path (`.eq("detail->>source", …)`), evaluated the way
 * `project` evaluates a select item. ⚠ Read as a plain key, a path is a column no row has, so every
 * row reads null and a filter on it matches nothing — the shape of a test that passes by returning
 * nothing (A-10's road-test read, C2c).
 */
const cellOf = (row: FixtureRow, col: string): unknown =>
  col.includes("->") ? (project(row, col)?.[1] ?? null) : row[col];

/**
 * Each filter by its OPERATOR. ⚠ Until C2d every recorded filter was compared for equality, so a
 * `.lte("not_before", now)` matched no row at all — a test of the SMS drain passed by draining nothing,
 * the silent-empty shape `matches` below exists to prevent. Ranges compare as strings, which is how
 * PostgREST's ISO timestamps and dates order — except a number against a number, which compares as numbers:
 * as text `-87.9 >= -88.2` and `10 > 9` are both false, so a map box's longitude range (RW-S1b's repair search,
 * 2026-12-08) would have matched the wrong rows.
 */
const order = (c: unknown, w: unknown): number =>
  typeof c === "number" && typeof w === "number" ? c - w : String(c) < String(w) ? -1 : String(c) > String(w) ? 1 : 0;
const COMPARE: Record<string, (cell: unknown, want: unknown) => boolean> = {
  eq: (c, w) => matches(c, w),
  in: (c, w) => matches(c, w),
  is: (c, w) => matches(c, w),
  neq: (c, w) => c !== w,
  gt: (c, w) => c != null && order(c, w) > 0,
  gte: (c, w) => c != null && order(c, w) >= 0,
  lt: (c, w) => c != null && order(c, w) < 0,
  lte: (c, w) => c != null && order(c, w) <= 0,
  // ⚠ C2e: an operator missing from this table matches EVERY row, so `ilike` read as "all applicants
  // are this person". Case-insensitive, `%`/`_` as wildcards, `\` escaping either, as Postgres does.
  ilike: (c, w) => c != null && ilikeRegex(String(w)).test(String(c)),
  // Q-AD68: `like` too — the same wildcards, case-sensitive — so a `like` filter is never silently "every row".
  like: (c, w) => c != null && new RegExp(ilikeRegex(String(w)).source, "s").test(String(c)),
};

/** An `ilike` pattern as an anchored, case-insensitive regex. */
function ilikeRegex(pattern: string): RegExp {
  let out = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!;
    if (ch === "\\" && i + 1 < pattern.length) out += pattern[++i]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    else if (ch === "%") out += ".*";
    else if (ch === "_") out += ".";
    else out += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`, "is");
}

/**
 * One filter, against one cell.
 *
 * ⚠ `.in()` hands an ARRAY as its value and `.is("col", null)` hands `null`, so a bare `===` reads
 * both as "no row matches" — which is the shape of a test that passes by returning nothing. And a
 * column ABSENT from a fixture row is read as null, because that is what the database would say
 * about a nullable column nobody wrote: requiring every fixture to spell out every null would make
 * adding a column to a service a sweep through every test that ever touched its table.
 */
function matches(cell: unknown, want: unknown): boolean {
  if (Array.isArray(want)) return want.includes(cell);
  if (want === null) return cell === null || cell === undefined;
  return cell === want;
}
