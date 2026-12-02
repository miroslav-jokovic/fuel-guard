import { z } from "zod";
import { apiErrorSchema } from "../apiContract.js";

/**
 * The rules every `/v1` resource shares (INTEGRATION-API-PLAN D-API13, API-4a).
 *
 * ── WHY ONE FILE OF RULES ────────────────────────────────────────────────────────────────────────
 * `/v1` is what an outside company builds on, and it cannot read our code. Every list pages the same
 * way, every error has the same shape, and every time is spelled the same way, or each resource
 * becomes a small API of its own that a partner has to learn again. Each resource therefore states
 * only its row; the list query, the list envelope and the error body come from here.
 *
 * ── PAGING: A CURSOR OVER (updated_at, id), OLDEST CHANGE FIRST ──────────────────────────────────
 * A partner mostly wants "what changed since I last asked". Ordering by the change time, with the id
 * as the tie-break, gives that from one walk: keep the newest `updated_at` seen, send it back as
 * `updated_since` next time. The cursor carries the last row's exact `(updated_at, id)` as Postgres
 * wrote it (microseconds included), so a page boundary inside a burst of rows changed in the same
 * millisecond neither skips nor repeats one. `updated_since` is inclusive (`>=`): a row at the
 * boundary may arrive twice across two syncs, never zero times, and every row carries its `id` to
 * dedupe on.
 *
 * Deleted rows do not appear: `/v1` lists what exists. The resources in API-4 are archived or given a
 * status rather than deleted (drivers carry `archived_at`), and that change bumps `updated_at`.
 */

/** Largest and default page (D-API13). */
export const V1_MAX_LIMIT = 500;
export const V1_DEFAULT_LIMIT = 100;

/** An instant as the API writes it: ISO-8601 with an offset (Postgres returns `+00:00`). */
export const v1InstantSchema = z.string().meta({ format: "date-time", description: "An instant, ISO-8601 in UTC." });

/**
 * A calendar day (the "day ≠ instant" rule): `YYYY-MM-DD`, no time and no zone. It is the day as the
 * carrier's office records it, in the carrier's time zone, never an instant converted.
 */
export const v1DaySchema = z.string().meta({ format: "date", description: "A calendar day, YYYY-MM-DD, in the carrier's time zone." });

/**
 * `?limit=&cursor=&updated_since=` on every list. `updated_since` must name its zone (an offset or
 * `Z`): a bare local time would be read in whichever zone the server sits in, which is no answer.
 */
export const v1ListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(V1_MAX_LIMIT).default(V1_DEFAULT_LIMIT).meta({
    description: `Rows per page, 1–${V1_MAX_LIMIT}.`,
  }),
  cursor: z.string().min(1).max(512).optional().meta({
    description: "The `next_cursor` of the previous page. Omit for the first page.",
  }),
  updated_since: z.iso.datetime({ offset: true }).optional().meta({
    description: "Only rows changed at or after this instant (inclusive). ISO-8601 with `Z` or an offset.",
  }),
});
export type V1ListQuery = z.infer<typeof v1ListQuerySchema>;

/** A page of rows, oldest change first. `next_cursor` is null on the last page. */
export function v1ListResponseSchema<T extends z.ZodType>(item: T) {
  return z.object({
    data: z.array(item),
    next_cursor: z.string().nullable().meta({ description: "Pass as `cursor` for the next page; null when this is the last." }),
  });
}

/**
 * The error body: the product's `apiErrorSchema`, with the request's id added inside `error`, so a
 * partner reporting a failure can quote the one value that finds it in our logs (the same id is in
 * the `X-Request-Id` header). Extended, never retyped: a code the web understands means the same here.
 */
export const v1ErrorSchema = z.object({
  error: apiErrorSchema.shape.error.extend({
    request_id: z.string().meta({ description: "Quote this when you contact Silvicom about a failed call." }),
  }),
});
export type V1Error = z.infer<typeof v1ErrorSchema>;
