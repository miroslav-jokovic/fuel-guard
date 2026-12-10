# DSW-S2a, part 2 — Samsara's two cycle fields, the columns (O12, first merge)

Dispatch workers, Build 1, 2026-12-10. Migration **0761**. Plan: `../DISPATCH-WORKERS-PLAN.md` §9 DSW-S2a
("Samsara's two cycle fields asked of the collector (O12)"), §3.3 O12, E48, RES-3.

- **What:** `driver_hos_clocks` gains `cycle_tomorrow_ms` (Samsara's `cycleTomorrowDurationMs`) and
  `cycle_started_at` (`cycleStartedAtTime`). Both are nullable with no default. The samsara module owns the table,
  so the columns are made there (O12).
- **Why two merges:** a column and its first writer ship separately (`lint:migration-ordering`). Today's collector
  upserts its full row without them, so they stay null until the next merge teaches `parseHosClockReadings` and
  `syncHosClocks` to carry them.
- **Order:** this merges after 0760 (PR 3264).
- **Checked:** `lint:migrations`, `lint:migration-ordering`, `lint:table-lifecycle`, `lint:table-modules`, and the
  regenerated snapshot.
