# RW-F · F#6 — FleetPal writes go to the spec's own paths, without a trailing slash (lane F)

**Ruling:** MAIN's audit rulings 2026-12-09, lane F item 4: "F#6 drop trailing slashes on write paths".

## Why

The spec in use (`docs/FleetPal/SOURCE.md`, refreshed 2026-11-18) lists 174 paths, none with a trailing slash. All six writes posted to a slashed path:
- `POST /v1/work-orders/`
- `POST /v1/jobs/`
- `POST /v1/purchase-order-invoices/`
- `…/{id}/attachments/`
- `…/{id}/complete/`
- `POST /v1/issues/`

A GET with a slash is measured to work in production (`ingest/purchasing.ts:45`). A POST with one has never been sent. If FleetPal answered it with a 301 redirect, `fetch` would follow it as a GET: the write would silently not happen, and the run would read it as `unconfirmed`. Dropping the slash costs less than measuring it, and it matches the document RW-F0's requests are reviewed against.

## What changes

- `steps.ts` and `issue.ts`: every POST path has no trailing slash.
- GETs and look-ups keep the slashed form the read side measured (unchanged).
- `fakeFleetpal.ts` serves each POST only at the slashless path; a slashed POST is its 404, so a regression fails the tests.

## Tests

- `actions.test.ts`: "every write goes to the spec's own path, with no trailing slash (audit F#6)" checks all six POSTs of a full bill.
- The existing recorder tests now run against the strict fake. 368 fleetpal tests pass.
