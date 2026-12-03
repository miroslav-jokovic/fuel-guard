# 2026-12-03 — Q-LW6 (b): a dispatcher approves placards only with current hazmat training on file

- 0710 (#2967): `certifications.subject_type` takes `user` (hazmat_training only); one current row per training TYPE
  (`coalesce(qualifier, training_type, '')`) — fixes filing one type replacing another (prod held no training rows).
- shared `hazmatTrainingGaps` + `hazmatTrainingGoodThrough`: the §172.704(c)(2) three-year rule, extracted from the
  driver qualification gate so drivers and office staff are judged by one rule. `OFFICE_TRAINING_ITEMS` reads the
  driver catalogue's training items. `fileSectionFor('user')` = hazmat.
- api `hazmat/officeTraining.ts` `officeTrainingGaps`; `proposalApprover.ts` `hazmatApprovalDecision` → the load's
  dispatcher is refused (`training_required`, naming the types) without current training. Reviewers unchanged.
  Certification create refuses a `user` subject who is not a member of the carrier.
- web: Settings › Carrier records › "Hazmat training — office staff" card (safety section: admin, fleet manager, safety manager; never a dispatcher) → per-person drawer (per type: current until / expired / not on file → File/Renew via
  the shared RequirementDrawer, no scan field). The hazmat record tells an untrained dispatcher why there is no Approve.
- Tests: shared gate (+3), api officeTraining (2), proposalApprover (+2), fileAccess (+1), web MemberTrainingDrawer (2).
