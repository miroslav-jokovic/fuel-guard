# Lane S — the shop claim writer: door and route, no screen (2026-12-09)

MAIN's audit ruling Q3: what a person learns about a repair shop on a call is recorded before RW-R4 goes on (audit
finding 2: `repair_shop_claims` held 0 rows and the API had no writer, so every claim-driven ranking rule was dead).

- **The door already existed.** 0673's `record_repair_shop_claims(org, actor, rows)` (service role only; it refuses a
  shop outside the org with RS002; the CHECKs hold the rest). Audit finding 2 said "no writer anywhere". It meant no
  API caller: the database door was there, so no migration was needed for this step.
- **Shared** `roadRepair/shopClaims.ts`: `shopClaimsRequestSchema` and `shopClaimRows`.
  - `SHOP_CLAIMS` and `PERSON_CLAIM_SOURCES` are 0673's CHECKs, held equal by `supabase/tests/repair-shops.test.mjs`
    (mutation: dropping `open_24h` fails it).
  - The writer sets the expiry of `available_now`: two hours after it was observed.
  - The person and the tenant come from the session, never from the payload.
- **API** `POST /api/repair-shops/:id/claims`: `manage` on Dispatch or Maintenance (D-IRS6, the breakdown case's
  gate), behind the `roadrepair` module switch (ships dark). It audits `roadrepair.shop_claims_recorded` with the
  claims; the free-text note stays out of the audit.
- **Still missing for an Overture-only candidate:** a claim needs a `repair_shops` id, and so does
  `breakdowns.chosen_shop_id`. Adopting a place into our list is migration 0758 (reserved), the next PR.

Tests: `repairShops.test.ts` 13 (module off, sections, rows and expiry, RS002 → 404, eight refusals before the
database, future date, bad id). `shopClaims.test.ts` 5. Matrix +2.
