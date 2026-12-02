# Silvicom 360 API — `/v1` changelog

Every change a partner can notice in the stable tier, newest first. The reference is
`docs/api/openapi.v1.json`, generated from the contracts in `packages/shared/src/publicApi/`.

**The promise (INTEGRATION-API-PLAN D-API14).** Within `v1`, changes are additive: new resources, new
fields, new optional parameters. Something that has to go is first marked `deprecated` with an
`x-sunset` date at least six months ahead and listed here, and it is removed only after that date.
A change that cannot keep this promise becomes `/v2`, served beside `/v1`. `pnpm lint:api-compat`
enforces all of it on every pull request.

## 2026-12-02 — v1 opens

- `GET /v1/drivers`: the carrier's drivers, oldest change first, with cursor paging (`limit`,
  `cursor`, `next_cursor`) and `updated_since` for incremental sync. Needs a token whose scopes
  include Drivers (roster) at Read.
- Errors use one body, `{ "error": { "code", "message", "request_id" } }`; the same id is in the
  `X-Request-Id` header.
