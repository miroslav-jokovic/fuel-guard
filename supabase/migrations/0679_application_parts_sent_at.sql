-- 0679 — when an applicant's link was first SENT (ADD-AND-SEND-PLAN.md AS-6, Q-AS2 (a), owner 2026-12-01).
--
-- SCHEMA AND BACKFILL ONLY. Nothing writes or reads the column in the release that applies it — the writer
-- (the invitation send and the parts send) and the readers (the checklist's "Invitation sent", the activity
-- timeline) are the next merge (`lint:migration-ordering`, MIGRATION-DISCIPLINE.md).
--
-- ── WHY A COLUMN ──────────────────────────────────────────────────────────────────────────────
-- Since AS-1 (0671) an invitation can be created with nothing sent (`requested_parts = '{}'`, D-AS1's
-- "Add") and sent days later. The checklist's "Invitation sent" was dated by `created_at`, which for that
-- applicant is the day they were ADDED, and the timeline said "Added to the applicant board" with no line
-- for the send at all. The send's real time is in `audit_logs` (`compliance.application_parts_sent`,
-- `meta.firstSend = true`), but the audit log is evidence, not a read model: a checklist reading it would be
-- one more reader of an append-only log whose shape is free to change with its writer.
--
-- First send only. Every later send replaces the link (`resendOnInvitation`) and is already in the audit
-- log with its parts; "when was the applicant first asked" is the one question a reader keeps asking.
--
-- ── THE BACKFILL ──────────────────────────────────────────────────────────────────────────────
--   · Added, nothing sent (`'{}'`)                      → stays NULL.
--   · First sent by the parts send after an "Add"       → that audit row's time (`meta.firstSend = true`).
--   · Everything else (the full link, or "Add and send  → `created_at`: the link was minted and sent in
--     now" with parts, and every link before 0671)        the same request.
-- Idempotent (`where parts_sent_at is null`); the matrix re-applies this file to prove it.
--
-- The CHECK says only what is always true: nothing sent has no send time. The converse is NOT checked — the
-- parts are written before the link is rotated (applicationPartsSend.ts), so a rotation that fails leaves
-- parts requested and no send, and that row must stay writable.

alter table public.application_invitations
  add column if not exists parts_sent_at timestamptz;

alter table public.application_invitations drop constraint if exists application_invitations_parts_sent_at_check;
alter table public.application_invitations add constraint application_invitations_parts_sent_at_check
  check (parts_sent_at is null or requested_parts is null or cardinality(requested_parts) > 0);

comment on column public.application_invitations.parts_sent_at is
  'AS-6 (0679, Q-AS2): when this link was FIRST sent to the applicant. NULL = added, nothing sent yet. Later sends are in audit_logs (compliance.application_parts_sent / application_link_resent).';

update public.application_invitations i
   set parts_sent_at = coalesce(
         (select min(a.created_at)
            from public.audit_logs a
           where a.org_id = i.org_id
             and a.entity = 'application_invitations'
             and a.entity_id = i.id
             and a.action = 'compliance.application_parts_sent'
             and a.meta ->> 'firstSend' = 'true'),
         i.created_at)
 where i.parts_sent_at is null
   and (i.requested_parts is null or cardinality(i.requested_parts) > 0);
