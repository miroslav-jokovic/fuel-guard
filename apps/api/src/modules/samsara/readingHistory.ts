/**
 * One Samsara reading's history for a set of assets (`/readings/history`), in windows short enough to answer:
 * a 30-day window over the fleet answered 504 for ATIS (D-WD5), and the 2026-12-06 tire study read 30 days of every
 * tire in 10-day windows without one. `entityIds` narrows the read to the assets asked for (measured 2026-12-06:
 * one truck's six hours came back alone), so a replay export of twenty trucks is a few requests per reading, not the
 * fleet's. Paced on the `backfill` lane: an export must never take the live tiers' share.
 */
import type { Env } from "../../env.js";
import { samsaraFetch } from "./lib/samsaraHttp.js";

export const READING_HISTORY_WINDOW_MS = 10 * 86_400_000;
/** Assets a request names; the ids ride in the query string. */
export const READING_HISTORY_IDS_PER_REQUEST = 50;
const MAX_PAGES = 2000;

export interface ReadingHistoryRow {
  entityId: string;
  at: number;
  value: unknown;
}

export async function fetchReadingHistory(
  env: Env,
  token: string,
  readingId: string,
  entityIds: readonly string[],
  fromMs: number,
  toMs: number,
  opts: { fetchImpl?: typeof fetch } = {},
): Promise<ReadingHistoryRow[]> {
  const out: ReadingHistoryRow[] = [];
  for (let i = 0; i < entityIds.length; i += READING_HISTORY_IDS_PER_REQUEST) {
    const ids = entityIds.slice(i, i + READING_HISTORY_IDS_PER_REQUEST).join(",");
    for (let start = fromMs; start < toMs; start += READING_HISTORY_WINDOW_MS) {
      let after: string | undefined;
      for (let page = 0; ; page++) {
        if (page >= MAX_PAGES) throw new Error(`Samsara /readings/history ${readingId}: more than ${MAX_PAGES} pages — refusing a partial read`);
        const url = new URL("/readings/history", env.SAMSARA_API_URL);
        url.searchParams.set("readingId", readingId);
        url.searchParams.set("entityType", "asset");
        url.searchParams.set("entityIds", ids);
        url.searchParams.set("startTime", new Date(start).toISOString());
        url.searchParams.set("endTime", new Date(Math.min(start + READING_HISTORY_WINDOW_MS, toMs)).toISOString());
        if (after) url.searchParams.set("after", after);
        const res = await samsaraFetch(env, token, url, { priority: "backfill", fetchImpl: opts.fetchImpl });
        if (!res.ok) throw new Error(`Samsara /readings/history ${readingId} answered ${res.status}`);
        const json = (await res.json()) as { data?: Array<{ entityId?: unknown; happenedAtTime?: unknown; value?: unknown }>; pagination?: { endCursor?: string; hasNextPage?: boolean } };
        for (const r of json.data ?? []) {
          if (typeof r.entityId !== "string" || typeof r.happenedAtTime !== "string") continue;
          const at = Date.parse(r.happenedAtTime);
          if (Number.isFinite(at)) out.push({ entityId: r.entityId, at, value: r.value });
        }
        if (!json.pagination?.hasNextPage || !json.pagination.endCursor) break;
        after = json.pagination.endCursor;
      }
    }
  }
  return out;
}
