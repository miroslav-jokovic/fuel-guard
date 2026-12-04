# Audit B1 — the switch `off · shadow · on` replaces `/promote` (2026-12-04, lane RED / K)

Step: quality audit 2026-12-04 **B1** (blocker before `on`, Mon 12-14), D-ORC50. 0714 had already dropped the ladder
in SQL (`ops_save_settings` no longer refuses lists or attestation); the route and the page still enforced it.

## What changed

- **API** (`modules/ops/routes.ts`): `PUT /playbooks/:key/settings` is the switch. Lowering asks nothing (kill
  switch). A raise — or `pilotAll` on — asks for a fresh sign-in (`step_up_required` otherwise) and is audited
  `ops.mode.raise`; 0714 writes the `ops_promotions` row, carrying `{playbookVersion, driverFacing, ceiling}`
  derived from the declaration. A raise to `confirm` is refused 400: it is a risk class now, not a position.
  `POST /playbooks/:key/promote` is deleted, and with it the `promote_instead` refusal, the view's `evidence` and
  `promotion`, and `readPromotionEvidence` (the view no longer calls `ops_promotion_evidence`). The view gains
  `switch: {position, raiseNeedsFreshSignIn}`.
- **Shared** (`ops/modes.ts`, `ops/settingsContract.ts`): `OPS_PROMOTION_RULES`, the evidence schema, refusals,
  `promotionVerdict`, `wilsonLowerBound`, the attestation and promote schemas are deleted. Added
  `OPS_SWITCH_POSITIONS`, `OPS_SWITCH_MODE` (`shadow` = `watch`, `on` = `act`), `switchPosition`, `isModeRaise`.
- **Web**: `OpsPromotionCard.vue` deleted; `OpsModeCard.vue` is the three-position switch (confirm + the app's
  password prompt on a raise). Mode words: `watch` reads **Shadow**, `act` reads **On** everywhere they show.
- Route index: 346 → 345 role-gated routes.

## Left in place, on purpose (named, not routed around)

- **`ops_promotion_evidence` (0703) and the `confirm` mode** stay in SQL: dropping a function or a CHECK value is a
  later migration once nothing reads them (D-ORC63). Nothing in the API calls `ops_promotion_evidence` now; the
  matrices `ops-engine-reviews` / `ops-engine-review-sample` still test it.
- **`evidenceCarriesFrom` / `evidenceVersions`** on the playbook declaration (lane P's field) now have no reader in
  the API. Removing them touches every declaration — a lane P follow-up, not done here.
- The review ledger (`/reviews`, D-ORC31) is kept: it feeds the harm breaker and the Shadow report, not a ladder.

## Proof

`routes.test.ts` (24): a never-saved playbook reads Shadow and computes no evidence; a v1 `confirm` row has no
position; turning on without the step-up proof is refused before anything is written; Shadow → On with it is one
save to `act`, no evidence/lists/attestation, audited `ops.mode.raise`; Off → On has no rungs; `confirm` is refused;
the database's refusal is an answer; `/promote` is 404; lowering asks nothing. Shared `modes.test.ts` (switch);
web `OperationsSettingsPage.test.ts` (switch, password prompt, no ladder); `e2e-apply/operations.settings.spec.ts`.
