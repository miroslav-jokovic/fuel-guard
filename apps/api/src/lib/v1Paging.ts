import { isRecordId, type V1ChangeColumn, type V1ListQuery } from "@silvicom/shared";

/**
 * Cursor paging for `/v1` lists (INTEGRATION-API-PLAN D-API13; the rule is in
 * `packages/shared/src/publicApi/envelope.ts`): oldest change first, `(updated_at, id)` as the order
 * and as the cursor.
 *
 * Here and not in `@silvicom/shared` because it is server-only: the cursor is base64url (Node's
 * `Buffer`, which the driver app's React Native build of shared does not have), and it writes a
 * PostgREST filter.
 */

export interface V1Cursor {
  updatedAt: string;
  id: string;
}

/**
 * `YYYY-MM-DDTHH:MM:SS[.ffffff](Z|±HH:MM)`, as PostgREST writes a `timestamptz`. Strict because the
 * value goes into an `or()` filter string: only a time and an id can ever reach it.
 */
const PG_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;

/** Opaque to a partner on purpose: the shape may change, the promise is only "send it back". */
export function encodeV1Cursor(c: V1Cursor): string {
  return Buffer.from(JSON.stringify({ u: c.updatedAt, i: c.id }), "utf8").toString("base64url");
}

/** Null for anything that is not a cursor this API wrote. */
export function decodeV1Cursor(raw: string): V1Cursor | null {
  try {
    const v = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as { u?: unknown; i?: unknown };
    if (typeof v.u !== "string" || !PG_INSTANT.test(v.u) || !isRecordId(v.i)) return null;
    return { updatedAt: v.u, id: v.i as string };
  } catch {
    return null;
  }
}

/**
 * The slice of a PostgREST query this helper drives. The caller builds the query (its table, its
 * columns, its org filter, its own row rules) and hands it here; paging never sees the table, so it
 * cannot widen what the caller chose to read.
 */
export interface ChangeOrderedQuery extends PromiseLike<{ data: unknown; error: { message: string } | null }> {
  gte(column: string, value: string): ChangeOrderedQuery;
  or(filters: string): ChangeOrderedQuery;
  order(column: string, options: { ascending: boolean }): ChangeOrderedQuery;
  limit(count: number): ChangeOrderedQuery;
}

export type V1Page<T> = { ok: true; data: T[]; next_cursor: string | null } | { ok: false; code: "invalid_cursor" | "db_error"; message: string };

/**
 * One page. Reads `limit + 1` rows so "is there another page" needs no second count query; the extra
 * row is dropped and the last KEPT row becomes the cursor.
 *
 * `column` is the resource's change time (`V1_RESOURCES[].changedAt`): `updated_at` for every table
 * that is edited, `sent_at` for an append-only one (`load_dispatches`, API-5w), whose rows have no
 * `updated_at` because the time they were written IS their only change. One rule either way — same
 * order, same inclusive `updated_since`, same cursor — so a partner's sync loop does not care which.
 */
export async function pageByChange<T extends { id: string }>(
  query: ChangeOrderedQuery,
  page: V1ListQuery,
  column: V1ChangeColumn = "updated_at",
): Promise<V1Page<T>> {
  let q = query;
  if (page.updated_since) q = q.gte(column, page.updated_since);
  if (page.cursor !== undefined) {
    const c = decodeV1Cursor(page.cursor);
    if (!c) return { ok: false, code: "invalid_cursor", message: "cursor is not one this API returned" };
    // Values are quoted: an instant holds `:` and `.`, which PostgREST's or() grammar reserves.
    q = q.or(`${column}.gt."${c.updatedAt}",and(${column}.eq."${c.updatedAt}",id.gt.${c.id})`);
  }
  const { data, error } = await q.order(column, { ascending: true }).order("id", { ascending: true }).limit(page.limit + 1);
  if (error) return { ok: false, code: "db_error", message: error.message };
  const rows = (data ?? []) as (T & Record<V1ChangeColumn, string>)[];
  const more = rows.length > page.limit;
  const kept = more ? rows.slice(0, page.limit) : rows;
  const last = kept.at(-1);
  return { ok: true, data: kept, next_cursor: more && last ? encodeV1Cursor({ updatedAt: last[column], id: last.id }) : null };
}

/** The slice of a PostgREST query `getOneById` drives: the caller's query, narrowed to one id. */
export interface OneRowQuery {
  eq(column: string, value: string): { maybeSingle(): PromiseLike<{ data: unknown; error: { message: string } | null }> };
}

export type V1One<T> = { ok: true; row: T | null } | { ok: false; code: "db_error"; message: string };

/**
 * `GET /v1/<resource>/{id}`: one row through the SAME query the list pages (its org filter and its row
 * rules), so a row the list would not show is not found by id either. The caller has already refused a
 * malformed id (`routes/v1.ts`), before any client was made.
 */
export async function getOneById<T>(query: OneRowQuery, id: string): Promise<V1One<T>> {
  const { data, error } = await query.eq("id", id).maybeSingle();
  if (error) return { ok: false, code: "db_error", message: error.message };
  return { ok: true, row: (data ?? null) as T | null };
}
