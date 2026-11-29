-- Silvicom 360 — 0668 the nightly database backup's read-only login (PLATFORM-HARDENING-PROGRAM-PLAN PH-02, D-PH3)
--
-- Supabase's daily backups live inside Supabase. If the project, the account or the region is lost,
-- they go with it — one copy of the data is no copy (D-PH3). PH-02 adds the second copy: every night
-- the production server runs `pg_dump` (infra/server/db-backup.sh) and streams the archive into the
-- owner's own S3 bucket in another region, write-once (Object Lock). This migration is the only thing
-- that dump may use to read: a role that can read every row and can write nothing.
--
-- ── WHY THESE THREE PROPERTIES ───────────────────────────────────────────────────────────────────
--  · `pg_read_all_data` — SELECT on every table in every schema, including the ones created by later
--    migrations, with no per-table grant to forget. `postgres` holds it WITH ADMIN OPTION on Supabase
--    (pg_auth_members, measured 2026-11-28), so this migration can grant it.
--  · `bypassrls` — pg_dump runs with row_security off and REFUSES a table whose policies would hide
--    rows, rather than dump it partly. Every table here has RLS (check-rls.mjs), so without this the
--    dump fails on the first one. A read-only role that bypasses RLS reads what the service role
--    reads; the difference is that it cannot change any of it.
--  · `default_transaction_read_only` — a second wall: even a future grant by mistake cannot make a
--    backup session write. pg_dump only reads, so it never notices.
--
-- ── WHY NOLOGIN, AND WHERE THE PASSWORD LIVES ────────────────────────────────────────────────────
-- No password in any migration (the 0643 mail_gateway precedent): `infra/server/db-backup-login.sh
-- <env> login` — OWNER-RUN, it writes Parameter Store — turns login on with a generated password
-- sent as a SCRAM verifier, and stores the password only in `/silvicom/<env>/dbbackup/PGPASSWORD`.
-- Guarded because the matrices build a fresh cluster every run and a role is cluster-wide.
--
-- ── WHY OLD CODE MEETS THIS SAFELY ───────────────────────────────────────────────────────────────
-- A new role and nothing else: no table, no function, no policy changes. Nothing reads it until the
-- host timer runs with the owner's login in place.
--
-- Rollback: `drop role db_backup;` — nothing depends on it.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'db_backup') then
    create role db_backup nologin bypassrls;
  end if;
end $$;

grant pg_read_all_data to db_backup;

-- One dump at a time, plus one for a person running the restore drill's row-count check.
alter role db_backup connection limit 2;
alter role db_backup set default_transaction_read_only = on;

comment on role db_backup is
  'Nightly pg_dump to the owner''s S3 (PLATFORM-HARDENING-PROGRAM-PLAN PH-02). Read-only, RLS-bypassing, '
  'NOLOGIN until infra/server/db-backup-login.sh gives it a password kept only in Parameter Store.';
