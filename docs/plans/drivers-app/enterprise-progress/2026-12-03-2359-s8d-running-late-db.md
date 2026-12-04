# 2026-12-03 — S8d (DF-10 Running late), part 1: the database

- Migration **0711**: `load_events.kind` learns `running_late`; `driver_report_late(org, driver, load, stop, eta,
  reason, action_id, …)` — 0661's door (`driver_load_access`), replay (`load_action_seen`, keyed by stop), one event per
  outbox record with `{driver_id, stop_id, eta, reason}`. Refuses a finished stop (DL016), a time in the past or beyond a
  week, or a reason off the list (DL017); a late-evidence driver writes nothing. Service-role only.
- Shared `runningLate.ts`: `RUNNING_LATE_REASONS` (traffic, weather, held up at the last stop, HOS break, road closed,
  other — a breakdown is "Report a problem", DF-11), labels, `runningLateRequestSchema`; `LOAD_EVENT_KINDS` learns the kind.
- Next merge (part 2): `POST /api/me/loads/:id/late`, the app's "Running late" sheet on the next stop, and the dispatch
  board line. McLeod call-in at MK6 (S9).
- Tests: `supabase/tests/driver-running-late.test.mjs` (10), including the reason list equal to the shared one.
