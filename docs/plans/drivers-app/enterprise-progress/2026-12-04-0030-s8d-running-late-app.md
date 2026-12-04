# 2026-12-04 — S8d (DF-10 Running late), part 2: route, app, board

- API `POST /api/me/loads/:id/late` (driver only, audited `load.running_late`) → 0711 `driver_report_late`; DL016 →
  409 `stop_finished`, DL017 → 422 `late_refused`.
- Driver app: a "Running late" row under "At this stop" on a stop not reached yet (`canReportLate`), opening two
  ChoiceSheets — the new time (clock times from 30 min to a day ahead; the driver picks, the app computes nothing,
  D-DA10) and the reason. Queued in the outbox as `load_late`; the record id is the action id.
- Office: the dispatch summary carries `runningLate` — the newest statement a seat of THIS dispatch made since it was
  sent (`dispatchFacts.ts`), with the stop's name — and the board/load headline appends "Running late — driver's new
  time 3:40 PM at Acme DC (traffic)". The load's History names the event with its time and reason.
- Not here: McLeod call-in (S9, MK6); a notification to dispatch (the follow-ups desk decides that, ORC v2).
