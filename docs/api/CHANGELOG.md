# Silvicom 360 API — `/v1` changelog

Every change a partner can notice in the stable tier, newest first. The reference is
`docs/api/openapi.v1.json`, generated from the contracts in `packages/shared/src/publicApi/`.

**The promise (INTEGRATION-API-PLAN D-API14).** Within `v1`, changes are additive: new resources, new
fields, new optional parameters. Something that has to go is first marked `deprecated` with an
`x-sunset` date at least six months ahead and listed here, and it is removed only after that date.
A change that cannot keep this promise becomes `/v2`, served beside `/v1`. `pnpm lint:api-compat`
enforces all of it on every pull request.

## 2026-12-02 — loads, load stops and fuel fills

- `GET /v1/loads` and `GET /v1/load-stops`: every load and every stop, all statuses, joined by
  `load_id`. Stops are their own list because a stop changing does not change its load's `updated_at`;
  sync both. Needs Dispatch switched on for the carrier and a token with Dispatch at Read. No rates.
- `GET /v1/fuel-transactions`: every fuel fill, duplicates included with `is_canonical: false` (leave
  them out of totals). Read `fueled_at_precision` before trusting `fueled_at`'s time of day. Needs Fuel
  at Read. Cost and price per gallon are not published yet: they arrive with their currency.

## 2026-12-02 — trucks and trailers

- `GET /v1/trucks` and `GET /v1/trailers`: the carrier's equipment, every status (retired and sold units
  included, so a sync sees them leave), paged and synced like `/v1/drivers`. Needs a token whose scopes
  include Equipment at Read. A trailer's `updated_at` moves on every edit from this date; earlier edits
  were never recorded, so start from one full read.

## 2026-12-02 — v1 opens

- `GET /v1/drivers`: the carrier's drivers, oldest change first, with cursor paging (`limit`,
  `cursor`, `next_cursor`) and `updated_since` for incremental sync. Needs a token whose scopes
  include Drivers (roster) at Read.
- Errors use one body, `{ "error": { "code", "message", "request_id" } }`; the same id is in the
  `X-Request-Id` header.
