# PH-20 + PH-26 — what production measured, and why neither shipped as code tonight (2026-11-28)

Progress entry for `PLATFORM-HARDENING-PROGRAM-PLAN.md`. All numbers were read through `supabase db query
--linked`, read-only, on 2026-11-28 (~04:00–05:00 UTC).

## PH-20 — `scoring_attempts` holds 679 MB of disk for 20 MB of rows

| | Measured |
|---|---|
| Rows | 64,323 (oldest 2026-10-14, the 45-day retention from L3 working) |
| Live data | 20 MB (`sum(pg_column_size)`) |
| Heap / indexes | 679 MB / 400 MB, so **~97 % of the heap is empty space** |

L3's retention deletes rows, and Postgres reuses that space only for new rows of the same table. At ~1,400
rows/day the table will never fill it again, so the ~1 GB comes back only through a rewrite.
`VACUUM FULL` rewrites 20 MB, holding an exclusive lock for the seconds that takes. The table gets ~1
write a minute, and `scoringHealth()` is its only reader. `pg_repack` 1.5.2 is available, but its client needs the
`postgres` password, which is the owner's.

**Not run by Claude:** owner ruling Q-PH10 puts table rewrites in the Sunday 02:00–04:00 CT window. The
command, one statement, because VACUUM cannot run inside a transaction:

```
supabase db query --linked "vacuum (full, analyze) public.scoring_attempts"
```

Then record the before/after `pg_total_relation_size` here. The index `idx_scoring_attempts_org_started`
stays: it now has 2,620 scans, and DATA-LIFECYCLE L5 measured it 11–45× faster than the fallback.

## PH-26 — `driver_vehicle_assignments`: the slowest read is a data defect, not a missing index

| | Measured |
|---|---|
| DB time since 2026-10-05 | 14,678 s, the largest of any table (146k + 64k calls, 62–73 ms each) |
| One 1,000-row page of `readAssignmentsOverlapping` (7-day window) | 65–71 ms, a parallel **seq scan** of 3,954 buffers |
| Rows the 7-day read matches | **~68,000** (8,021 closed in the window + **59,912 with `end_at` null**) |
| Open rows not seen for > 2 days | **58,897**, almost all started before 2026-11-02; each week's last `updated_at` is ~30 days after its start, then frozen |
| Open rows started since 2026-11-02 | ~10 a week (genuinely current) |

So every idle read pages ~68 times through the whole table. And it hands the attribution ~59k assignments
that look open forever. `readDriverVehicleAssignments` (roster) ends an open row at its last sighting
(`updated_at`); `readAssignmentsOverlapping` (idle, `vehicleDutyTimelines.ts`) does not. The two readers
disagree about what an open row means.

**Why no index shipped:** an index only hides the 59k rows faster. It is the workaround CLAUDE.md
forbids, and the 2026-11-15 audit measured the obvious index as **worse** (135,593 vs 3,663 buffers).
Fixing it changes idle attribution, which feeds driver scores, so it needs its own measured PR:

- **Q-PH12 (new).** (a) The idle reader ends an open row at `updated_at`, as the roster reader does, and a
  set-based UPDATE closes the 58,897 frozen rows at their `updated_at`. Same meaning, one rule, and a
  ~68 → ~9 page read. (b) Find first why rows written before ~2026-11-02 were never closed (Samsara's
  answer, or our writer), then do (a). **Recommend (b) → (a)**: replay one week of idle rollups before and
  after on a production snapshot (the 2026-10-06 recipe in `sync-hos-freezes-the-api-every-6h`) and
  publish the per-driver difference before merging.

## Other measurements taken the same night (for the next items)

- `pg_stat_statements` reset 2026-10-05; `track = top`; `work_mem` 5 MB; `random_page_cost` 1.1.
- Chatty writes: `efs_cards` 4.30M one-row UPDATEs (PH-25), `samsara_feed_cursors` 910k, `drivers` 894k;
  `weather_cache` 3.31M point reads; `integration_credentials` 1.01M reads.
- `anon` holds 1,504 table grants and can EXECUTE 39 definer functions, but reads 0 rows of 13 sensitive
  tables (`set local role anon` in a read-only transaction). PH-40 is about removing the grants, not a leak.
- App image (ECR scan of the newest tag): 4 critical + 88 high. **ffmpeg is 3 of the 4 critical and 72 of the
  88 high** (tiff is the 4th critical). PH-13 (ffmpeg into its own `media` image) is the largest single cut.

## 2026-11-29 — PH-20 done

The owner ran `vacuum (full, analyze) public.scoring_attempts` through `supabase db query --linked`.

| | Before (2026-11-28) | After |
|---|---|---|
| Heap | 679 MB | **21 MB** |
| Indexes | 400 MB | **7 MB** |
| Table total | 1,079 MB | **28 MB** |
| Rows | 64,323 | 64,019 (a day of retention in between) |
| **Whole database** | **4,784 MB** | **3,735 MB (−1,049 MB, −22 %)** |

It needs no repeat: at ~1,400 rows a day under the 45-day rule the table holds steady near this size.
