# RW-S1a — Overture open map layer (REPAIR-SEARCH-PLAN RS4) · 2026-12-07 · Lane S (Chat 6)

Step RW-S1a of REPAIR-WORKER-PLAN (= REPAIR-SEARCH-PLAN RS4, §5.3, D-IRS10, Q-IRS13). Two PRs:

- **#3136, migration 0739** (merged by MAIN): `overture_releases`, `overture_places`, `overture_localities` and four
  service-role load functions.
- **This PR:** the monthly workflow, the extract SQL, and the `overture` collector module with its loader and scheduler.

Everything ships off: `OVERTURE_LOAD_HOURS` defaults to 0.

## 1. What was built

| Piece | Where | What it does |
|---|---|---|
| Workflow | `.github/workflows/overture-places.yml` | Monthly on the 25th (and by dispatch). Picks the newest release from Overture's public S3 listing and skips it if already published. Runs `scripts/overture/extract.sql` with a pinned, checksum-verified DuckDB CLI 2.0.1. Refuses an extract under half the measured size. Writes a manifest (rows + SHA-256 per file) and publishes the release `overture-<release>` with `--latest=false`. On a PR touching the extract it runs in full and publishes nothing |
| Extract | `scripts/overture/extract.sql` | US places whose `taxonomy.primary` is one of the seven categories, plus US `locality` divisions (label points) |
| Loader | `apps/api/src/modules/overture/load.ts` | Finds the newest published release and compares it with the serving one. Downloads it and checks each file's SHA-256 against the manifest, then checks the CSV header. Streams 1,000-row batches into the staging functions, then calls `overture_finish_release` (count check + flip) |
| Discovery | `apps/api/src/modules/overture/releases.ts` | `git/matching-refs/tags/overture-` then `releases/tags/<tag>`. See §2 for why it does not use the release list |
| CSV | `apps/api/src/modules/overture/csv.ts` | A streaming RFC 4180 reader. Names carry commas, quotes and line breaks, and the API had no CSV parser |
| Scheduler | `apps/api/src/modules/overture/scheduler.ts`, `schedulers.ts` (lane `general`) | Every `OVERTURE_LOAD_HOURS` (0 = off; 24 intended), with an in-flight guard |

## 2. Facts verified, and their sources

| Fact | Source |
|---|---|
| Overture releases present: `2026-10-21.0`, `2026-11-18.0` | S3 listing `overturemaps-us-west-2 ?prefix=release/`, 2026-12-07 |
| **The category lives in `taxonomy.primary`; there is no `categories` column** in 2026-11-18.0. `basic_category` is a coarser parent (`automotive_service`…) | `describe` of `theme=places/type=place`, 2026-12-07 |
| Primary-category counts in the research's IL/IN box equal the research's (truck_repair 1,668 …) | DuckDB over the box, 2026-12-07 |
| 490 more places in that box carry a repair category only as an **alternate**; they are left out so the counts stay §1.4's | same |
| The full US extract of 2026-11-18.0 = **86,127 places**, exactly §1.4's total, and 144,114 localities. 2026-10-21.0 = 85,347 and 143,340. About 13 minutes each | `scripts/overture/extract.sql` run locally (DuckDB 2.0.1) |
| **2026-10-21.0 had 15 places whose region is a full name** ("Pennsylvania", "Ok"). The extract keeps a 2-letter state or null, never a guess | same |
| Phones: 2026-11-18.0 is E.164 (84,686 eleven-digit numbers starting 1); **2026-10-21.0 had 10,803 ten-digit numbers**. Digits are stored as served; matching normalises in one place (RS2/RS6) | same |
| Place sources and licences: Overture/meta/BrightQuery/Microsoft/… CDLA-Permissive-2.0, **Foursquare Apache-2.0, AllThePlaces CC0-1.0**. The release notes attribute all three | `sources[].license` in the box |
| US localities: `divisions/type=division`, subtype `locality`, 144,114, geometry `POINT` | DuckDB, 2026-12-07 |
| `jobs.org_id` is NOT NULL, so a global load cannot be a queue job | `supabase/schema.generated.sql`, table `jobs` |
| The release train reads only `v*` tags (`release.yml:238`, `lib/releaseVersion.ts`); `driver-store.yml` triggers on `driver-v*` only. An `overture-*` tag touches neither | the files |
| The repo has 114 releases, newest-first, dominated by `v*`, so a monthly release leaves page 1 within weeks. `matching-refs/tags/overture-` answers `[]` (200) with none | GitHub API, 2026-12-07 |
| DuckDB 2.0.1's Linux CLI asset is `duckdb-cli-linux-amd64.tar.gz` (the 1.x `duckdb_cli-linux-amd64.zip` name answers 404), sha256 `b676268b…5eca` | GitHub release API digest + local `shasum` |

## 3. Spike S2 — size and load time

The real 2026-11-18.0 extract, loaded through 0739's functions in PGlite:

| | Rows | Total size |
|---|---:|---:|
| `overture_places` | 86,127 | 37.8 MB |
| `overture_localities` | 144,114 | 34.4 MB |
| One release | | **≈ 76 MB** |

- With §5.3's kept previous release that is **≈ 150 MB steady and ≈ 225 MB during a load**, above §5.3's "well under
  100 MB" estimate. Raised to MAIN with a recommendation: keep only the current release, since the previous one is
  re-loadable from its public asset. 0739 ships the plan as written until ruled.
- Load time: 13.5 s through the functions (S2 script); **5.7 s through this PR's real loader code** (manifest,
  SHA-256, CSV, mapping) over the real files. A second run answered `up_to_date`.
- A 25-mile bounding box around Joliet, IL returns 1,246 places in 6 ms.

## 4. Corrections to §5.3

- **A scheduler, not a queue job.** A job row needs an org (above), and Overture's data belongs to none. The global
  `posted-prices` refresh is the precedent followed: a lane scheduler with an in-flight guard, kept to one process
  by the lane lease.
- **The freshness alarm is not built — BLOCKED.** §5.3 asks for "release older than 45 days → admin alarm" in the
  `runSamsaraFeedAlarm` pattern. That pattern mails one carrier's `notification_emails`, and a global feed has no
  carrier. The platform list is `platform_alert_recipients` (0427), owned by `org`, and today only `admin-api` and
  `scripts/release-notify.mjs` read it; `apps/api` has no exported reader. Building one is an `org` module change
  outside lane S. `BLOCKED-ON: an exported org reader of platform_alert_recipients (email) for apps/api — MAIN`.
  Until then a failed or stale load shows only in the worker's CloudWatch log lines (`[overture] load FAILED …`),
  and the search will state the data's month (§8.1).

## 5. Blockers

- `BLOCKED-ON: platform alarm reader for the freshness alarm — MAIN` (§4).
- `RULING: keep the previous release (≈150 MB) or only the current one (≈76 MB) — owner via MAIN` (§3).
- The first real publish needs a `workflow_dispatch` after this merges. Then `OVERTURE_LOAD_HOURS=24` is set on the
  staging worker to load it there and re-measure S2 on real Postgres.
