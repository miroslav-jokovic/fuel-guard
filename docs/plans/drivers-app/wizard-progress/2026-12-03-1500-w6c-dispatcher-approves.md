# 2026-12-03 — W6c: the load's dispatcher approves the placards (Q-LW1 → D-LW15)

Owner ruling 2026-12-03: "the dispatcher related to the truck, the driver and the load approves; later a person we
approve in Settings."

- `loads/placardApprover.ts`: `placardApproverOf` (pure) / `placardApproverFor` — the load's McLeod dispatcher, else
  the truck's fleet dispatcher, as a login through `tms_dispatchers.user_id`. Retired, system and unlinked dispatchers
  name nobody (the reviewers then approve). Stored nowhere. New module edge `hazmat -> loads`.
- `hazmat/proposalApprover.ts`: `mayApproveHazmatRecord` + `requireHazmatApprover` replace the role-only gate on
  `POST /hazmat/loads/:id/review` and `/clear`. Reviewers: always. Dispatcher: only their load's scan-proposed record
  (`source_read_id`) or its correction (`supersedes_load_id` one step). D6 unchanged for office records.
- `GET /hazmat/loads/:id` returns `canApprove` for the caller; the web detail page shows Approve from it.
- `stopProposal.ts`: on the first run the dispatcher is pushed "Approve placards for your load" (`hazmat_review`,
  deduped per record, best-effort).
- Open: **Q-LW6** (dispatcher hazmat training, rec. (a) now (b) next); D-LW8's 10-minute escalation to the reviewers
  (needs a scheduler — next); the Settings-chosen approver (later half of the ruling).
- Tests: api `placardApprover.test.ts` (4), `proposalApprover.test.ts` (3), `stopProposal.test.ts` (+2); hazmat suite 131.
