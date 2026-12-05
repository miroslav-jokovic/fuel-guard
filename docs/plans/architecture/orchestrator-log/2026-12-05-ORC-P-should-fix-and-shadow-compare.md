# 2026-12-05 — lane P: the audit's should-fix list closed, and the Shadow comparison (PURPLE)

## Production after today's release (069554e, read-only, 12:22 UTC)

- `ops_playbook_settings` has **no row** for any playbook and no org cap (`*`); `ops_global_switch.disabled = false`.
  No row is `watch`, which the switch shows as **Shadow** (D-ORC50, `OPS_SWITCH_MODE.shadow = "watch"`). So idling,
  tires and trailer tires are all in Shadow; nothing to click.
- The click, should it ever be needed: Settings › Operations (`/settings/operations`) › Automations card › the row's
  switch › **Shadow** › confirm "Put … in Shadow?". Turning down asks no password; Shadow is a raise only from Off,
  and then the app asks for the password (fresh sign-in).
- Idling worker: 21 turns on 5 stops on its first evening (02:34–04:00 UTC), none since: overnight every stop held
  on `quiet_hours` or `stale_position` before the worker is woken (rails, D-ORC68). Expected.
- Tires: migrations at 0720; the collector folded 680 baselines in its first minutes; 0 truck episodes so far; the
  first two `trailer_tires` runs held `atis_short` and `driving`, as designed. Shadow days for tires count from today.

## The quality audit's P should-fix list (2026-12-04-quality-audit.md)

| Item | State |
|---|---|
| Fact times = observation time | Closed before this entry (`observedAtFor`, D-ORC112): position sample, HOS fetch, Samsara air/PTO time, the worker's own per-turn reads. |
| Read tools never throw on a closed stop | Closed before (`isOpenStop` + `closedStop` wrapper). This entry adds the replay proof: every recorded point, its stop closed, answers "stop open: false" from every worker tool (`idlingTools.replay.test.ts`). The corpus itself holds no closed point — it keeps decision points only — hence closing them in the test. |
| Replay not circular; `no_consent` exercised | Closed before: the expectation is against the replay, not the recording; `corpus.test.ts` replays an anonymised point with consent "none" to `hold:no_consent`. |
| Figures built from constants | `worker.ts`'s words were closed before; this entry removes the last restated figures: `idle_history`'s "30 days" (now `IDLE_HISTORY_DAYS`) and three comments in `OPS_HARNESS_CHECKS` (now naming `HOS_FRESH_MS`, `SEND_WINDOW`, `OPS_MESSAGE_MAX`). |
| Corpus `exported_at` churn | Closed before: `exported_at` is in `fixtures/manifest.json` only. |
| Handover re-read per send; `ownRecord` ignores real sends | **Closed here.** IDLE-TEXTS re-reads the handover immediately before a real (On) send; the idling world adds IDLE-TEXTS' real sends (`mode = 'sent'`, never its would-texts) to the worker's own record by stop and by driver (`withRealSends`). |

## The Shadow comparison (`orc:idling-shadow`, `replay/shadowCompare.ts`)

`pnpm --filter @silvicom/api orc:idling-shadow -- --org <org> [--since] [--until] [--csv <outside the repo>] [--json]`.
Read-only, org-filtered. Per Central day the stop began: stops, stops the worker was woken on and its turns, both
texted / worker only / IDLE-TEXTS only / neither / one side missing, agreement %, same first kind, median minutes
between the two first messages, and the reasons behind each disagreement. The window starts at the worker's first
recorded turn (read, not restated); only what each side decided inside the window is compared.

First run (12-05 12:21 UTC): 12-04 — 52 stops, worker woken on 5 (21 turns), both texted 5, worker only 0, IDLE-TEXTS
only 0, agreement 100 %, same first kind 4 of 5, median 0 min apart. The one different kind: the worker's own record
does not count IDLE-TEXTS' Watch would-texts (by design, `world.ts` header), so it sent `second` where IDLE-TEXTS had
reached `evening`. 12-05 (so far) — 40 stops, all quiet overnight on both sides.

GREEN takes the per-day numbers (`--json`) for the email; lane P owns the comparison.
