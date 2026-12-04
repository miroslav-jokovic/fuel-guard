# 2026-12-04 — S8h, DF-19 Refer a driver

- **Built:** More › Work › "Refer a driver" opens a form (name, phone, optional note) behind the driving lock. The
  form queues an outbox record (`driver_referral`), and `POST /api/me/referrals` hands it to recruiting's one lead
  door (`acceptDriverReferral` → `acceptLeadProjection`): channel `referral`, source `driver_app`, the outbox id as
  `external_ref`, so a replay is the same lead. Who referred is kept in `raw.referred_by_driver_id`.
- **Rings like any new lead**, by the sink's own rules: somebody who already drives here rings nobody.
- **No bonus text** (X9, D-DA9).
- **Audit** `recruitment.lead_referred` names the lead only, never the referred person's name or number.
- **S8g not built:** recorded as Q-DA4 (PR #2990). A driver's document photo has no place to wait for Safety's check.
- **Not done:** the office lead drawer does not yet say which driver referred. The fact is stored in `raw`, and showing
  it is a recruiting-side follow-up.
