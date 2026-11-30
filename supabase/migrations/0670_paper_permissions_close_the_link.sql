-- 0670 — links whose every permission the office filed on paper get their permissions stamp
-- (ADD-AND-SEND-PLAN.md AS-0, 2026-11-30).
--
-- `releases_completed_at` was set only by `record_driver_release` (0376), the applicant's e-sign RPC, so
-- a link whose six permissions were ALL recorded on paper by the office kept it null forever: the nudge
-- sweep read the link as stopped in Part 1 and rotated its token, and the checklist could not tell
-- "complete on paper" from "not started". From this release the office's paper path stamps it itself
-- (`closeReleasesIfAllOnFile`, apps/api/src/modules/recruiting/paperAuthorization.ts); this statement
-- repairs the links that already fell into the hole.
--
-- ⚠ The six purposes are `APPLICATION_RELEASE_ORDER` (packages/shared/src/applicationIntake.ts) as of
-- this migration — restated ONCE, for a one-time repair of rows written before today. Nothing reads this
-- list again; the live rule is the TypeScript one.
--
-- The stamp is the moment the last permission landed (`max(created_at)`), not the migration's time, so
-- the record says when the link was really complete. Only live links: a revoked invitation is history.
-- Data only; no schema change, so no reader ordering applies.

update public.application_invitations i
   set releases_completed_at = s.completed_at
  from (
    select a.invitation_id, max(a.created_at) as completed_at
      from public.driver_authorizations a
     where a.invitation_id is not null
       and a.revokes is null
       and a.purpose in ('fcra_disclosure', 'psp', 'mvr', 'previous_employer', 'drug_alcohol', 'clearinghouse')
     group by a.invitation_id
    having count(distinct a.purpose) = 6
  ) s
 where i.id = s.invitation_id
   and i.releases_completed_at is null
   and i.revoked_at is null;
