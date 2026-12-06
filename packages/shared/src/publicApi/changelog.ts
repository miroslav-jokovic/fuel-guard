/**
 * The `/v1` changelog (INTEGRATION-API-PLAN D-API14, D-API15) — the ONE copy.
 *
 * Two readers: the developer portal (`/developers`) renders it, and `pnpm gen:api-openapi` writes it to
 * `docs/api/CHANGELOG.md`, which `lint:api-compat` both checks for staleness and searches for the name
 * of anything newly deprecated. Before API-5 the Markdown file was hand-written; a portal copy beside it
 * would have been a second changelog that drifts from the first the day one of them is edited.
 *
 * Newest first. Text is Markdown-lite: `code` spans only, which both readers render.
 */
export interface V1ChangelogEntry {
  /** `YYYY-MM-DD`, the day it reached main (production follows with the next release). */
  date: string;
  title: string;
  items: readonly string[];
}

export const V1_CHANGELOG: readonly V1ChangelogEntry[] = [
  {
    date: "2026-12-06",
    title: "fuel fills carry their money, with its currency",
    items: [
      "`/v1/fuel-transactions` adds `total_cost` and `price_per_gal` as decimal strings (`\"540.10\"`, never a float) and `currency` (ISO 4217, from the fuel card's own record of the purchase). Money is published only beside its currency: a fill whose currency is not known has all three null.",
      "Fills written before this date did not change their `updated_at` when they gained a currency, so a sync by `updated_since` will not bring them back. Read the list once from the start to pick up their money.",
    ],
  },
  {
    date: "2026-12-06",
    title: "the dispatch history",
    items: [
      "`GET /v1/load-dispatches` and `GET /v1/load-dispatches/{id}`: every time a load was sent to a driver, from the dispatch board or from `POST /v1/loads/{id}/dispatch`, as the same record that write answers with. Includes sends that did not reach the driver (`outcome` `not_sent` or `failed`, with `outcome_reason`). Needs Dispatch switched on for the carrier and a token with Dispatch at Read.",
      "A dispatch is written once and never edited, so this list is ordered by `sent_at` instead of `updated_at`: keep the newest `sent_at` you have seen and send it as `updated_since`. Paging and cursors work as on every other list.",
    ],
  },
  {
    date: "2026-12-04",
    title: "one row by id, and the first write: send a load to a driver",
    items: [
      "`GET /v1/<resource>/{id}` for every list: drivers, trucks, trailers, loads, load stops and fuel transactions. The same row the list returns, under the same scope; 404 for an id this carrier does not have or the list would not show.",
      "`POST /v1/loads/{id}/dispatch` with `{ \"driver_id\" }`: what Send does on the dispatch board. Answers 201 with the recorded dispatch (`channel`, `outcome`, `outcome_reason`, `body`). Needs Dispatch switched on for the carrier and a token with Dispatch at Write.",
      "Every write needs an `Idempotency-Key` header: send the same key and body again within 24 hours and you get the first answer back (`Idempotent-Replayed: true`) instead of a second dispatch. A key reused for a different request is refused with 422; a retry while the first is still running gets 409 with `Retry-After`.",
    ],
  },
  {
    date: "2026-12-02",
    title: "loads, load stops and fuel fills",
    items: [
      "`GET /v1/loads` and `GET /v1/load-stops`: every load and every stop, all statuses, joined by `load_id`. Stops are their own list because a stop changing does not change its load's `updated_at`; sync both. Needs Dispatch switched on for the carrier and a token with Dispatch at Read. No rates.",
      "`GET /v1/fuel-transactions`: every fuel fill, duplicates included with `is_canonical: false` (leave them out of totals). Read `fueled_at_precision` before trusting `fueled_at`'s time of day. Needs Fuel at Read. Cost and price per gallon are not published yet: they arrive with their currency.",
    ],
  },
  {
    date: "2026-12-02",
    title: "trucks and trailers",
    items: [
      "`GET /v1/trucks` and `GET /v1/trailers`: the carrier's equipment, every status (retired and sold units included, so a sync sees them leave), paged and synced like `/v1/drivers`. Needs a token whose scopes include Equipment at Read. A trailer's `updated_at` moves on every edit from this date; earlier edits were never recorded, so start from one full read.",
    ],
  },
  {
    date: "2026-12-02",
    title: "v1 opens",
    items: [
      "`GET /v1/drivers`: the carrier's drivers, oldest change first, with cursor paging (`limit`, `cursor`, `next_cursor`) and `updated_since` for incremental sync. Needs a token whose scopes include Drivers (roster) at Read.",
      'Errors use one body, `{ "error": { "code", "message", "request_id" } }`; the same id is in the `X-Request-Id` header.',
    ],
  },
];

/** Wrap one item at ~104 columns with a two-space hanging indent, as the hand-written file was. */
function wrap(text: string): string {
  const words = text.split(" ");
  const lines: string[] = [];
  let line = "-";
  for (const w of words) {
    if (line.length + 1 + w.length > 104 && line.trim() !== "-") {
      lines.push(line);
      line = " ";
    }
    line += ` ${w}`;
  }
  lines.push(line);
  return lines.join("\n");
}

/** `docs/api/CHANGELOG.md`, generated. */
export function renderV1ChangelogMarkdown(): string {
  const head = [
    "# Silvicom 360 API — `/v1` changelog",
    "",
    "<!-- Generated by `pnpm gen:api-openapi` from packages/shared/src/publicApi/changelog.ts. Edit that file, not this one. -->",
    "",
    "Every change a partner can notice in the stable tier, newest first. The reference is",
    "`docs/api/openapi.v1.json`, generated from the contracts in `packages/shared/src/publicApi/`, and the",
    "developer portal at `/developers` renders both.",
    "",
    "**The promise (INTEGRATION-API-PLAN D-API14).** Within `v1`, changes are additive: new resources, new",
    "fields, new optional parameters. Something that has to go is first marked `deprecated` with an",
    "`x-sunset` date at least six months ahead and listed here, and it is removed only after that date.",
    "A change that cannot keep this promise becomes `/v2`, served beside `/v1`. `pnpm lint:api-compat`",
    "enforces all of it on every pull request.",
  ];
  const body = V1_CHANGELOG.flatMap((e) => ["", `## ${e.date} — ${e.title}`, "", ...e.items.map(wrap)]);
  return `${[...head, ...body].join("\n")}\n`;
}
