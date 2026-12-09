# Breakdowns and repair search — build plan (2026-11-30)

Owner, 2026-11-30: "plan and audit a complete plan for this new feature … gaps, blockers and assumptions free,
with solutions for each part, so when we finish it is enterprise grade and production ready."

This plan builds on `REPAIR-SEARCH-RESEARCH-2026-11-30.md` (the provider and licence research, §3 there). Where the
two disagree, **this plan wins**: the research was written before the audit in §2 below, and four of its
proposals did not survive it (§2.2).

Tags used throughout:

| Tag | Meaning |
|---|---|
| **[M]** | Measured on 2026-11-30, production read-only, or FleetPal's / Samsara's live API read-only |
| **[V]** | Read on a provider's official page (links in the research §3) |
| **[C]** | Read in the code on `origin/main` (`path:line`) |
| **[O]** | Owner ruling needed (§11). Every one has a recommendation and says what ships without it |
| **[S]** | Settled by a named spike (§10) before the step that depends on it |

**There are no untagged facts and no [A]ssumptions in the build path.** Every unknown is either an [O] or an [S],
and §12 lists each one with the step that closes it.

---

## 0. What we are building, in one paragraph

A **breakdown** is a case: a truck or trailer that cannot finish its trip without a repair. It is opened from:

- a follow-up line (red STOP lamp, amber lamp, open DVIR, trailer tire lamp);
- the truck or trailer page;
- (later) the driver app.

The case shows where the unit is and what is wrong. It then offers:

1. **shops we have used before** near that spot, for that kind of repair, with what they did for us;
2. **truck-care chains** close by;
3. **other truck shops, mobile mechanics and tows** from open map data.

The dispatcher calls, records the answer in four taps, and sends the shop to the driver through the Samsara app
the driver already uses. The case closes when the FleetPal work order for that repair closes. That close feeds
the next search: every repair makes the next search better.

**No AI in the critical path, no paid data in the ranking, no third-party content stored against its licence.**

---

## 1. Measured facts this plan stands on [M]

### 1.1 Volume and who does the work

- **Outside repairs.** About **147 a month**: 1,029 work orders from March to September 2026, across 323 units.
- **Chains do half of it.** Love's 279, TA Petro 169, Pilot 51 and Boss Shop 33, which is 52 %.
- **Repair purchase orders since March.**
  - 1,234 work-order POs, all of whose units are matched to our trucks and trailers; 514 of them are trailers.
  - When the PO was entered (office time, not breakdown time): 1,017 on weekday office hours, 105 on weekends,
    130 at night.
  - Real breakdown times come from the cases themselves, once §8 runs in shadow.

### 1.2 FleetPal knows the exact shop

FleetPal's `/v1/vendor-locations` holds every store [M]. Our collector does not ingest it.

| | All locations | Used on a PO since March |
|---|---:|---:|
| Locations | 2,795 | 797 (all 797 resolve) |
| Repair services | 2,740 | 748 |
| Phone | 2,664 | 729 |
| City and state | 2,740 | 777 |
| Street and ZIP | 2,156 | 529 |

- Love's has 230 used locations, TA Petro 117 and Pilot 43.
- The code comment saying FleetPal has no vendor-location endpoint (`apps/api/src/modules/fleetpal/ingest/shelf.ts:44-45`)
  is out of date [C].

**⚠ Since late October, service history no longer names the vendor** [M]. Jobs with a vendor in service history,
per week: 33 in September, 17 by mid-October, 0 in November. The vendor now lives only on the purchase order.
So **"used before" must be built from PO → vendor location → work order → jobs**, never from
`fleetpal_service_history.vendor_fleetpal_id` alone.

### 1.3 Where each used shop can be placed on a map

The 748 used repair locations, by the first method that places them [M]:

| Method | Locations | Precision |
|---|---:|---|
| Chain store number → our `fuel_stations` coordinates (Love's 203, Pilot 40) | 243 | Exact store |
| Overture place with the same phone and ZIP | 151 | Exact point |
| Overture place with the same phone only | 37 | Exact point, but a franchise/central number is possible (47 phones hit 2+ places) |
| Street address → US Census geocoder | 188 | **Approximate.** Tested on 3 Pilots: 61 m, 189 m, **2.2 km** off |
| No street → city centre, then a staff pin | 129 | City only until pinned |

So 431 of 748 (58 %) get an exact point with no outside geocoding.

### 1.4 Open map base layer (Overture `2026-11-18.0`, US)

| Category | US places | With phone |
|---|---:|---:|
| truck_repair | 12,692 | 12,489 |
| towing_service | 26,451 | 26,198 |
| tire_dealer_and_repair | 38,893 | 38,188 |
| truck_dealer | 5,721 | 5,623 |
| roadside_assistance | 1,213 | 1,212 |
| trailer_repair | 764 | 745 |
| truck_stop | 393 | 348 |

- **Total 86,127 places, 8.2 MB as Parquet.**
- Extracting it took 16 minutes and peaked at 596 MB of memory on a laptop.
- Truck keywords in the name ("truck, diesel, trailer, fleet, semi, heavy, commercial…") appear on only 985
  tire places and 958 tow places. Most tire places are passenger-car shops; heavy-duty towing can't be told
  from the name.
- **Matching our used vendors against Overture by phone** found 134 of 338 used independents and 191 of 410 used
  chain locations. Overture's categories, for those that matched: 196 truck_repair, 47 tire, 42 towing, 39 truck_stop.

### 1.5 What breaks down — the problem list comes from our own repairs

The VMRS systems on the jobs of outside-vendor work orders since March: 1,383 job-and-WO pairs, 145 components,
every one resolved live [M].

| VMRS | WOs | VMRS | WOs |
|---|---:|---|---:|
| 017 tires | 343 | 042 engine cooling | 44 |
| 013 brakes / ABS | 132 | 034 lamps | 42 |
| 002 cab / door | 101 | 018 hubs | 40 |
| OCH oil change | 94 | TOW towing | 40 |
| 032 emergency start | 89 | 082 reefer engine | 36 |
| 051 spare tire | 80 | 045 engine | 23 |
| 014 frame | 65 | 001 air conditioning | 19 |
| 016 suspension | 60 | 077 slider, 072 rear doors | 14 each |
| MI6 6-month inspection | 49 | | |

### 1.6 What Samsara gives at the moment of a breakdown

- **Warning lamps (since 11-27):** 4 red STOP lamps and 139 amber.
  - Of the 143 lamp rows, 35 carry no fault codes.
  - Codes are grouped by ECU module: Engine #1/#2 79, aftertreatment 28, camera 21, body 10, telematics 8,
    tire pressure 8, brakes 2, pneumatic 2, transmission 1, and others.
  - Many SPNs are maker-specific, so **the module, not the SPN, is what maps reliably to a kind of repair.**
- **Positions:** stored per truck every 5 s, with time (`vehicle_positions`) [C].
- **Drivers:** 189 of 195 active drivers have a Samsara driver id [M].
- **Messaging:** dispatchers sent **≥ 472 Samsara messages to drivers in 7 days**, and drivers sent 28 back. Our
  own app's threads carried 9 messages in 30 days, and only **1 of 195 active drivers has a Silvicom app login** [M].
  **Samsara messaging is the channel drivers actually read.**
- **Samsara's send endpoint:** `POST /v1/fleet/messages`, `{driverIds, text ≤ 2,500 chars}`, needs the token scope
  "Write Messages" [V]. **Our token is read-only** (memory note `samsara-api-token-is-read-only`).

### 1.7 Platform facts

- **Database:** no PostGIS; `pg_trgm` is installed [M]. A bounding-box query on a lat/lng index plus haversine is
  enough at 90k rows.
- **FleetPal sync:** healthy, last run today, 0 errors in 37 runs over 3 days [M]. **No FleetPal webhook
  subscriptions or deliveries exist** [M], so "repair finished" comes from the sync, not a webhook.
- **The public repo** can publish Overture extracts: open data under CDLA-Permissive-2.0 [V].
- **Staging** has 0 FleetPal rows and runs no `general` scheduler lane (`infra/server/staging.env:15`) [C]. This
  feature cannot be shown on staging with real data; §9 says how it is proven instead.

---

## 2. Audit of the design against the code

### 2.1 What held

| Design point | Evidence |
|---|---|
| Truck position is stored, fresh and timestamped | `apps/api/src/modules/samsara/vehiclePositionReads.ts:56`; feed every 5 s [C] |
| Fault codes are readable live per truck | `apps/api/src/modules/samsara/warnings/faultCodes.ts:74` [C] |
| FleetPal units map to our trucks/trailers | `fleetpal_units.vehicle_id/trailer_id`; 1,234 of 1,234 repair WOs matched [M] |
| One screen in two sections has a precedent | `maintenance.follow-ups` and `dispatch.route-follow-ups`, same `FollowUpsPage.vue` (`packages/shared/src/surfaceCatalogue.ts:152,266`) [C] |
| The follow-up close codes fit a breakdown that ends a follow-up | `repaired_on_road` and `repaired_in_shop` already exist (`packages/shared/src/followUpContract.ts:64-67`) [C] |
| Picker pattern exists | `apps/web/src/components/medstop/CollectionSitePicker.vue` (distance sort, radius, detail, `tel:`) [C] |
| Bell pattern exists | `apps/api/src/orchestration/warningDeskBell.ts:37-55` (surface holders, category `follow_up_urgent`) [C] |

### 2.2 What broke, and what this plan does instead

| # | The earlier proposal | What the code says | This plan |
|---|---|---|---|
| B1 | "A breakdown is a Follow-ups line" | No path creates a line by hand (only `evaluate.ts:187-206`). The rule model is Samsara-shaped (`followUpRules.ts:26`). `subject_samsara_id` is NOT NULL. A line with no warnings auto-reads "looks fixed" in 24 h (`followUpRules.ts:371-373`). There is no per-line JSON, and ~25 enumerations would change [C] | **A breakdown is its own case** (D-IRS2). The follow-up keeps its job, and its drawer gets "Find repair", which opens or creates the case. The follow-up closes through the existing `act_on_follow_ups` with `repaired_on_road` / `repaired_in_shop`. Zero follow-up schema change |
| B2 | "Dispatchers use the Follow-ups desk" | The dispatcher has `maintenance: none` (`packages/shared/src/auth.ts:139`), and only the `route` category reaches dispatch (`apps/api/src/modules/followups/access.ts:40-41`) [C] | Two surfaces, one page, as follow-ups does: `dispatch.breakdowns` and `maintenance.breakdowns` (D-IRS6). From the follow-up drawer, only maintenance users see "Find repair"; dispatchers open cases from the truck page or the Breakdowns list |
| B3 | "Send to driver by SMS or the driver app" | The drivers SMS line has no number and no consent path (Q-TR9, `apps/api/src/lib/sms.ts:47,71-76`). Driver-app message bubbles are plain text (`apps/driver/app/messages/[id].tsx:52-58`). 1 of 195 drivers has a login [M/C] | **Samsara driver message** (D-IRS8), once the token gets "Write Messages" (Q-IRS11). Until then, a **Copy for Samsara** button plus "Mark sent", labelled interim in code (§7.6) |
| B4 | "Used before" from service history | Vendor blank since late October; PO `vendor_location` matched 0 of 4,416 *vendors* because it is a *vendor-location* id [M/C] | Ingest vendor locations; join PO → location (D-IRS3, §5.1) |
| B5 | "Store the shop phone and address from FleetPal" | `fleetpal_vendors` drops them on purpose (`ingest/reference.ts:20-23`, 0349 table comment) [C] | Needs the owner's ruling D-IRS1 (Q-IRS3). This is **the one ruling every slice waits on** |
| B6 | "Run the Overture extract in the worker" | No DuckDB or Parquet reader in any package; a monthly cadence has no precedent; worker memory is tight [C/M] | Monthly GitHub Action builds the extract and publishes it on the public repo; the worker loads the small CSV (D-IRS10) |
| B7 | "HERE discover in every search" | HERE content may not touch AI, may not be cached > 30 d [V]. Helpers have no timeout (`apps/api/src/lib/hereGeocode.ts:13-28`) [C]. Med-Stop's site details already spend the same 5,000/month discover pool [C] | HERE is an **optional later slice** (RS11), with timeouts, a usage counter and a breaker. The feature is complete without it |
| B8 | "⌘K: Find repair near 1234" | The palette has no commands with arguments (`apps/web/src/lib/commandPalette.ts:21-51`) [C] | Out of scope. Record search already lands on the truck page, which has the action |
| B9 | "Wrench icon on the live-map truck card" | The icon row renders only in compact density (`LiveMapVehicleFacts.vue:188`). The owner called an earlier truck-card addition overkill (D-LM31) [C] | Mock first, ship only on the owner's yes (Q-IRS15) |
| B10 | "Show it on staging" | 0 FleetPal rows; no `general` lane on staging [C/M] | Fixtures + PGlite + stubbed Playwright in CI, then **production shadow** behind a per-org module switch (§9) |

---

## 3. Decisions (D-IRS*)

**Ruled 2026-11-30 by the owner, "proceed as recommended":** D-IRS1–D-IRS11 are binding. Q-IRS1, 3, 10, 12
and 13 are answered as their recommendations in §11. Q-IRS11 is the owner's Samsara console step; until it is
done, the interim send in §7.6 is what ships.

- **D-IRS1 — repair shops' business contact data is ours to keep** (Q-IRS3).
  - What is kept, for vendor *locations* of type REPAIR_SERVICES only: phone, street, city, state, ZIP and website.
    Vendor-level and financial-vendor contacts stay dropped.
  - Sources: FleetPal locations, Overture, and our staff.
  - It is business contact data of shops we pay; without it there is no "call this shop".
- **D-IRS2 — a breakdown is its own case** (Q-IRS10). It amends D-DA6: the driver's future "report a problem"
  opens a breakdown, not an `inspection_repairs` row. That flow is for roadside-inspection violations, a different
  object. It is still one system: follow-ups, driver reports and the truck page all open the same case.
- **D-IRS3 — "used before" is derived, never copied.**
  - It is a reader over the FleetPal tables (PO → vendor location → WO → jobs → units), owned by the `fleetpal`
    module and exported.
  - The only new FleetPal table is the raw `fleetpal_vendor_locations`.
- **D-IRS4 — the ranking uses only data we may keep:**
  - our history;
  - FleetPal locations;
  - our `fuel_stations`;
  - Overture;
  - claims our staff recorded.

  HERE, TruckDown and Google may appear only as separate live panels and never change the order.
- **D-IRS5 — no AI in the critical path.**
  - Problems are chosen from a fixed list built from §1.5.
  - Lamp codes map by ECU module through a fixed table (§6.2).
  - AI may be added later only on first-party text, and only with a measured gain.
- **D-IRS6 — two surfaces, one page.**
  - `dispatch.breakdowns` (`/loads/breakdowns`) and `maintenance.breakdowns` (`/shop/breakdowns`).
  - Both list all of the org's breakdowns.
  - Acting needs `manage` on either section, checked by the API with `requireAnySection` (pattern at
    `apps/api/src/modules/followups/routes/index.ts:149`).
- **D-IRS7 — four facts are kept apart and each is shown with its source and age:**
  - exists;
  - can do this repair;
  - listed hours;
  - available now.

  "Available now" exists only as a staff call result, valid for 2 hours.
- **D-IRS8 — the driver hears through Samsara.** One message: shop, address, phone, a maps link, and who called.
- **D-IRS9 — every external call has a timeout, a monthly usage counter and a breaker.** This uses one small
  shared helper, also adopted by the HERE helpers when RS11 lands.
- **D-IRS10 — Overture arrives by a monthly GitHub Action:**
  - it extracts the US repair, tow and tire places plus city centres;
  - it publishes a gzip CSV as a release asset on this public repo;
  - the worker loads it into `overture_places`.

  No DuckDB in the app, no new secrets.
- **D-IRS11 — precision is labelled, never hidden.**
  - Every shop pin carries `exact`, `approximate` or `city`.
  - City-only shops sort by distance from the city centre and say so.
  - A staff pin upgrades the shop to `exact`.

---

## 4. Data model

The modules follow `docs/ARCHITECTURE.md` D-ARC1/3: each source has a collector that owns its raw table; the
feature module owns its own tables.

| Table | Module · layer | Key columns | Writers | RLS | Retention |
|---|---|---|---|---|---|
| `fleetpal_vendor_locations` | fleetpal · raw | org_id, fleetpal_id, vendor_fleetpal_id, name, types text[], phone, address, address_2, city, state, zip, country, archived_at, vendor_updated_at | `fleetpal/ingest/vendorLocations.ts` via RPC `stage_fleetpal_vendor_locations` (set-based UPDATE/INSERT, no partial upsert) | on, no client policy | Kept; archived flag only |
| `overture_places` | overture (new collector) · raw, **global** | overture_id, release, category, name, phone_digits, street, city, region, zip, lat, lng, confidence, operating_status, sources text[] | `overture/load.ts` via RPC (batches of 1,000) | on, no client policy | Replaced per release; previous release kept until the next one loads |
| `overture_localities` | overture · raw, global | overture_id, name, region, lat, lng | same | on | same |
| `repair_shops` | roadrepair · core | org_id, id, display_name, kind (`shop`/`mobile`/`tow`/`chain_store`), phone_e164, street, city, region, zip, lat, lng, **location_precision**, location_source, fleetpal_location_id, overture_id, fuel_station_id, preferred, blocked, blocked_reason, created_by | `roadrepair/shops.ts` | org-scoped read for holders of either surface | Kept |
| `repair_shop_claims` | roadrepair · core, **append-only** | org_id, shop_id, claim (`exists`,`closed`,`phone`,`hours`,`can_do:<chip>`,`mobile`,`tow_heavy`,`24h`,`hazmat_ok`,`reefer_ok`,`pays_efs_check`), value, source (`call`,`repair_history`,`overture`,`fleetpal`,`staff`), evidence, observed_at, expires_at, recorded_by | `roadrepair/claims.ts` | org-scoped | Kept (corrections are new rows; joins the evidence-table discipline) |
| `breakdowns` | roadrepair · core | org_id, id, unit_kind, vehicle_id/trailer_id, opened_from (`follow_up`,`unit_page`,`list`,`driver_app`), follow_up_id, problem_chips text[], can_move, loaded, hazmat, reefer_running, origin lat/lng + origin_source + origin_at, status, chosen_shop_id, fleetpal_work_order_id, opened_by, closed_at, close_reason, version | RPCs `open_breakdown`, `act_on_breakdown` | org-scoped | Kept (operational record) |
| `breakdown_events` | roadrepair · core, append-only | org_id, breakdown_id, kind (`opened`,`searched`,`called`,`chosen`,`sent_to_driver`,`linked_wo`,`note`,`closed`), payload jsonb ≤ 4 KB, actor, at | the same two RPCs | org-scoped | Kept |
| `external_api_usage` | platform · core | provider, month, calls, failures, last_failure_at | `lib/externalCall.ts` | service only | 24 months |

**Constraints that prevent known failures:**

- **One open breakdown per unit:** a partial unique index on (org_id, vehicle_id or trailer_id) where status is
  not closed. The same idea as `follow_ups`.
- **`repair_shops`:**
  - a partial unique index on (org_id, fleetpal_location_id);
  - a partial unique index on (org_id, overture_id);
  - phone in E.164, checked with the shared phone helper.
- **`breakdown_events.payload` ≤ 4 KB check.** Search results are stored as shop ids + rank + reasons, never as
  third-party text (the licence test, §8.6).
- **Location precision:** a CHECK on `location_precision in ('exact','approximate','city')`, and coordinates
  required unless precision is `city`.

**Status machine:**

```
open → shop_chosen → driver_sent → in_repair → closed
         ↑______________________________↓   (re-choose any time before closed)
```

- **Close reasons:** `repaired_on_road`, `repaired_in_shop`, `towed_in`, `not_needed`, `duplicate`.
- Transitions happen only through `act_on_breakdown`, with optimistic `version`. This is the same discipline as
  `act_on_follow_ups` (0665), including all-or-none error codes.

**Gates and manifests** — the same PR as each table:

- `scripts/table-modules.json` and `scripts/table-writers.json` entries;
- `check-rls.mjs` passes;
- `lint:migration-ordering`: a column and its first reader ship in separate merges; new tables are exempt;
- regenerate and commit `supabase/schema.generated.sql`;
- `RETENTION_RULES` entries for `external_api_usage` and the replaced `overture_*` releases.

---

## 5. Data pipelines

### 5.1 FleetPal vendor locations (RS1)

1. Copy the live spec to the gitignored `docs/FleetPal/Fleetpal API.json`.
   - The live URL answers without a key [M].
   - The local copy dates from 2026-08-17; the live spec has 174 paths [M].
2. Regenerate the manifest with `scripts/gen-fleetpal-manifest.mjs`.
3. Add `fleetpalVendorLocationSchema` in `packages/shared/src/fleetpal/` with the 18 live fields (§1.2 schema);
   `lint:fleetpal-contract` must pass both ways.
4. Add a `ResourceIngest` like `vendorsIngest` (`apps/api/src/modules/fleetpal/ingest/reference.ts:26-48`).
   - Register it after `vendors` in `ingest/index.ts:33`.
   - It uses `updated_after` and `fleetpal_sync_state` resource `vendor-locations`.
5. Fix the stale comment at `ingest/shelf.ts:44-45` in the same PR.
6. Exported readers:
   - `readVendorLocations(orgId, ids)`;
   - `readRepairHistoryNear(orgId, …)` (§5.4).

### 5.2 Placing shops (RS2): the location ladder

A pure function in `packages/shared/src/roadRepair/locate.ts` takes the candidate evidence and returns
`{lat, lng, precision, source}`. Rungs, first hit wins (coverage in §1.3):

1. **Chain store number → `fuel_stations`.** Only rows with `coord_source = 'exact_export'` give
   `exact`. The 58 Pilot rows from `pilot_email` are `geocoded_city`, which gives `city` [M 2026-11-30].
   - Love's and Pilot / Flying J / One9, store number parsed from the location name.
   - The state must agree, which it did 590/590 and 774/774 [M].
2. **Overture phone + ZIP** (exact).
3. **Overture phone only** (exact) — only if exactly one Overture place carries that phone; otherwise go to the
   next rung.
4. **US Census geocoder.** Spike S3 (2026-11-30, 1,541 of our repair addresses against their known exact point):
   - **exact** match → `approximate`: median 124 m off, 484 m at p90, 853 m at p95, 1 % beyond 3 km;
   - **non-exact** match → `city`: 2.3 km at p90, 5.8 km at p95;
   - 32 % unmatched or tied → next rung.
   - Free, no key, 10,000 rows per batch, results storable [V].
   - Attribution notice: "This product uses the Census Bureau Data API but is not endorsed or certified by the
     Census Bureau" [V].
   - Error profile measured by S3.
5. **Overture locality centre** (`city`).
6. **Staff pin.** In the shop drawer, a dispatcher drags the pin or pastes coordinates → `exact`, source `staff`,
   audited.

**HERE geocodes are never stored here** (Base Plan excludes permanent geocoding [V]).

Re-run cadence:

- Nightly over shops whose source row changed.
- Census batch only for shops still at rung 4 or below.
- A staff pin is never overwritten.

**TA locations** are placed by rungs 2–6. TA's site terms forbid copying its locator [V], so TA stores never come
from TA's website.

### 5.3 Overture (RS4)

**Workflow `overture-places.yml`.**

- Runs monthly on the 25th; manual dispatch is also available.
  - The two releases read were `2026-10-21.0` and `2026-11-18.0` [M].
  - The job takes the newest release present, so the exact day is not load-bearing.
- `duckdb` CLI with `httpfs`/`spatial`. It reads the newest release and filters to:
  - US;
  - categories `truck_repair, trailer_repair, towing_service, tire_dealer_and_repair, truck_dealer,
    roadside_assistance, truck_stop`;
  - US localities from the divisions theme.
- Writes `overture-us-repair-<release>.csv.gz` and the localities file.
- Publishes them as assets of release `overture-<release>`.
- Attribution in the release notes.
- It is not a gate, so `ci.yml` is unchanged. Its health is checked by RS4's freshness alarm.

**Worker job `overture_places_load`.**

- Queue kind with cap 1; registered in `KIND_CAPS`, `handlers/index.ts` and `jobKindCatalogue.ts`.
- Scheduler entry on the `general` lane, daily check: "is there a newer release asset than the loaded one?".
- Streams the gzip CSV:
  - stages 1,000-row batches into the new release;
  - flips the current release in one statement;
  - deletes the release before the previous one.

  So a failed load never leaves a half table.

**Size.** About 86k rows + ~30k localities. The 8 MB Parquet suggests well under 100 MB in Postgres, but the
real figure is measured at the first staging load (S2) and recorded in `table-modules.json` `growth`.

**Freshness alarm.** The loaded release is older than 45 days → admin alarm.
- It follows the feed-alarm pattern of `runSamsaraFeedAlarm`
  (`apps/api/src/modules/samsara/samsaraFeedAlarm.ts:49`): state row, notify once, clear on recovery [C].

### 5.4 "Used before" (RS3) — a reader, not a table

Exported from `fleetpal`, in SQL as a `security_invoker` view plus an RPC, org-scoped:

```
for each repair vendor location L with coordinates near (lat,lng) within R:
  repairs  = POs with vendor_location = L and work_order set, since 24 months
  by chip  = jobs on those WOs → VMRS component → chip (§6.1 table)
  facts    = count per chip, last date, median job total per chip,
             comeback = same unit + same VMRS system again within 30 days (any vendor)
```

It returns plain facts, used as reason chips: "Brakes ×3, last Oct 2026", "Came back once", "Median $640".

VMRS ids resolve to codes through the existing `describeComponents` (`apps/api/src/modules/fleetpal/vmrs.ts:48`),
cached in process, never stored (D-FP8).

### 5.5 Chain layer

- `fuel_stations` stays the chain store list (616 Love's, 739 Pilot/Flying J, 106 One9, 55 Road Ranger) [M].
- A chain store with a FleetPal location gets its history (§5.4).
- A chain store without one shows as "Truck care chain — call to confirm service".
- **TA:** we keep no TA rows of our own. TA stores appear only through our FleetPal TA locations (117 used, 316
  total [M]) and Overture. No scraping.

---

## 6. Search engine (RS6)

### 6.1 Problem chips: from our repairs (§1.5)

| Chip | VMRS systems | Default "kind" |
|---|---|---|
| Tire or wheel | 017, 018, 051 | shop or mobile tire |
| Brakes / air | 013, 016 (air ride) | shop or mobile |
| Won't start / battery | 032 | mobile |
| Engine / warning light | 045, 044, 042, 043 | shop |
| Lights / electrical | 034, 031–033 | shop or mobile |
| Reefer unit | 082, 001 (trailer) | reefer service |
| Doors / body / frame | 002, 071, 072, 077, 014 | shop |
| Needs a tow | TOW | tow (heavy) |
| Other (type it) | — | shop |

Notes:

- The VMRS codes behind each chip live in one shared table, `packages/shared/src/roadRepair/chips.ts`. A row is
  added only with a measurement, the same discipline as `roadsideRepairMatch.ts:20`.
- "Other" text is saved on the case and is never sent anywhere.

### 6.2 What pre-selects a chip

- **Lamp line → ECU module.**
  - Engine #1/#2, Exhaust Emission Controller, Transmission → Engine.
  - Brakes System Controller, Pneumatic → Brakes/air.
  - Tire Pressure Controller → Tire.
  - Body Controller, Door Controller → Lights/electrical.
  - **Not a road repair, so no chip is pre-selected:**
    - Forward Road Image Processor and Headway Controller (cameras / ADAS);
    - Communications Unit and Off Vehicle Gateway (telematics);
    - Instrument Cluster and Cruise Control.
  - Every module seen in production (§1.6) is in the table.
  - A module not in the table pre-selects nothing, and the gap is logged once per module.
- **DVIR defect.**
  - FleetPal defect VMRS component → its chip.
  - Samsara defect type → chip by a table built in RS6 from the defect types seen in 180 days. Its acceptance:
    every type seen is either mapped or explicitly "ask".
- **ATIS line** → Tire (trailer).
- The dispatcher can always change the chips. Pre-selection is a suggestion.

### 6.3 Two questions with constraints

- **"Can it move?"** No → only `mobile` or `tow` kinds are eligible.
- **"Loaded?"** If yes, two facts come from the load (`loads.hazmat`, `trailers.is_reefer`) [C]:
  - **hazmat** → only shops with a `hazmat_ok` claim rank; the others show as "Ask: hazmat".
  - **reefer running** → shown on the call card as a question.

Reefer unit brand is asked only when the Reefer chip is chosen (Q-IRS9: answered "ask, don't store").

### 6.4 Candidates, eligibility, order

**Origin.**

- A truck uses `readVehiclePositions`. If the reading is older than 15 min (`OFFLINE_BOUND_SECONDS` 900,
  `packages/shared/src/livemap.ts:72`), it falls back to a live `fetchVehicleCurrentGps`.
- A trailer uses its paired tractor if that is newer, else the last asset-gateway point.
- Origin and age are shown ("2 min ago") and stored on the case.
- A manual address or pin is accepted (the truck may already have been towed).

**Radius ladder.** 25 → 50 → 100 → 150 miles straight line. It stops at the first step that gives **≥ 5 eligible
candidates or ≥ 1 used-before** for the chip.

**Eligible = all of these:**

- not `blocked`;
- not closed (Overture `permanently_closed`, or a newer `closed` claim);
- the chip is supported (below);
- kind fits "can it move";
- within the radius step.

What counts as support for the chip:

- our history for that chip;
- a call claim `can_do:<chip>`;
- a chain store with truck care;
- an Overture `truck_repair` / `trailer_repair` / `truck_dealer` / `roadside_assistance` place;
- a tire place with a truck keyword (Tire chip);
- a towing place (Tow chip).

A tow place without a `tow_heavy` claim shows "Ask: heavy tow?".

**Order** is deterministic and pure (`packages/shared/src/roadRepair/rank.ts`):

1. **Used before for this chip**, by straight-line distance. A shop with a comeback for this chip drops to the
   end of the group.
2. **Truck-care chain stores**, by distance.
3. **Other truck shops / mobile / tow**, by distance. Ties go to the higher Overture confidence.
4. **"Unverified — call first"**: name keyword only, or Overture confidence < 0.5.

`preferred` lifts a shop to the top of its group. Drive time (RS11) can reorder only within a group.

**Reasons, not scores.** Each row carries 1–3 reason chips from a fixed vocabulary:

- "Fixed brakes for us ×3, last Oct";
- "Truck care chain";
- "Overture: truck repair";
- "Called 14 min ago: open, can do it";
- "Came back once";
- "Location: city only".

The internal numbers behind the order stay internal (owner direction 2026-11-30: "user friendly").

### 6.5 Dedupe

The same shop seen from two sources is one row. Two candidates are the same shop if any of these holds:

- same `repair_shops` id;
- same E.164 phone **and** within 300 m;
- same FleetPal location;
- same Overture id.

These are the deterministic keys from the research §4.1 step 5. A phone shared by more than two places (a franchise
line, 47 cases [M]) is never a merge key alone.

### 6.6 Performance budget

- The stored search is one RPC over lat/lng-indexed `repair_shops` and `overture_places`, bounding box first.
- **p95 ≤ 800 ms** at the API for the full first answer, measured in the RS6 test against a production-sized
  fixture. That fixture is 86k Overture rows + 3k shops, loaded into PGlite.
- The map is lazy-loaded on click, the `FollowUpRouteMap.vue:12-14` precedent.

---

## 7. User experience (RS7)

### 7.1 Where it starts

| Place | Control | Who sees it |
|---|---|---|
| Follow-up drawer, maintenance lines `lamp_stop`, `lamp_amber`, `dvir_open`, `atis` | **Find repair** section in `FollowUpDetailBody.vue`, under "On the call". It opens this unit's open breakdown or starts one | Holders of `maintenance.breakdowns` |
| Truck page / trailer page header | **Report breakdown** in `PageHeader` `#more` (`VehicleDetailPage.vue:193-199`, `TrailerDetailPage.vue:90-96`); **Open breakdown** when one is open | Holders of either surface |
| `/loads/breakdowns`, `/shop/breakdowns` | List + **New breakdown** (unit picker) | Their section |
| Live-map truck card | Only after the owner sees a mock (Q-IRS15) | — |

### 7.2 Breakdowns list

- `ListDetailLayout`: a two-pane desk from 840 px, a drawer below that (contract §6.2a).
  - The detail pane is held at 416–672 px.
  - The layout tells the `#list` slot its width. This follows D-WD31 as amended 2026-11-30 after the owner's
    "on larger screens tables, not cards" (`packages/ui/src/components/ListDetailLayout.vue:49-65`) [C].
- **The list is a table from 600 px of list width and cards below**, exactly as Follow-ups now does:
  - cells wrap;
  - a viewport test like `followUps.wideDesk.spec.ts`.
- The cards:
  - title: unit + problem;
  - sentence: where and status;
  - meta: opened ago, by whom.
- Filters: Open (default) / Closed / All.
- Searching by unit or driver uses `matchesRecordSearch` (D-SM18).
- Paged, with the empty, error and not-found states D-US10 requires.

### 7.3 The case view (pane or drawer, one anatomy)

```
Truck 1234 · Joliet, IL · I-80 mile 112 (Samsara, 2 min ago)        [Change location]
What's wrong   (Tire/wheel) (Brakes/air) (Won't start) (Engine/light) … (Other)
Can it move?  (Yes) (No)       Loaded: reefer running · no hazmat — from load 55821
──────────────────────────────────────────────────────────────────────────────────
Used before for brakes                                                     [Show map]
 1  KNI Truck Repair · Melrose Park · 14 mi     Brakes ×3, last Oct · Median $640
    (708) 555-0101                                              [Call] [Details]
Truck care chains
 2  Love's Truck Care #612 · Channahon · 9 mi    Truck care chain · Tires ×4 here
Other truck shops
 3  Mac Truck & Trailer Repair · 18 mi           Overture: truck repair · Location: exact
Unverified — call first (2)                                                   ▸
24/7 for this unit: Volvo Action Service 1-800-528-6586
──────────────────────────────────────────────────────────────────────────────────
Footer: [Choose shop…]  [Close breakdown…]
```

- **Map.** Numbered pins match the list numbers, plus the truck, built on `useMapLibre`.
- **Phone layout.** One column; map behind "Show map".
- **Targets.** 48 px touch targets in the shop context (contract §9 rule 1).
- **Phone numbers.** Every number is a `tel:` link and is shown formatted (`formatPhone`).
- **24/7 lines.** Matched by make, engine and reefer brand. They come from a curated catalogue with source URL +
  date per line (research §3). Only lines marked [V] there ship; [R] lines ship after one confirming call.

### 7.4 The call card (after **Call**)

`AppDecisionForm` (D-SM16): a choice, then outcome, then note, then one Save.

| Choice | Outcome options | Writes claims |
|---|---|---|
| Can do it | ETA: < 1 h / 1–2 h / 2–4 h / Today / Tomorrow | `can_do:<chip>`, `exists`, `available_now` (expires 2 h) |
| Can't do it | Closed now / Doesn't do this repair / Too busy / Not a truck shop | The matching claim (e.g. `closed`, or `can_do=false`) |
| No answer | Call back in 10 / 30 min | none (an event only) |
| Wrong number | — | `phone=invalid` |

Optional ticks: "Takes EFS check", "Heavy tow", "Hazmat OK". Each tick is a claim with the caller's name and time.

### 7.5 Choose → send → in repair → close

- **Choose shop.**
  - Records `chosen_shop_id`.
  - Posts `sent_to_shop` to the linked follow-up through `act_on_follow_ups`.
  - Offers **Send to driver**.
- **Send to driver.** One Samsara message (D-IRS8), preview shown before sending:

  > `Repair: KNI Truck Repair, 2101 W Lake St, Melrose Park IL. (708) 555-0101. Map: https://maps.google.com/?q=41.88,-87.85. Called by Ana 2:14 PM — expecting you in ~1 h.`

  - The message carries coordinates, never a Google Places id.
  - A maps link is plain navigation, not Places content.
  - Whether the Samsara driver app makes the phone and link tappable is checked by spike S1.
- **In repair.**
  - The case links to the FleetPal work order. RS10 suggests the WO opened for that unit after the breakdown
    at the chosen shop's FleetPal location, and a person confirms it.
  - Closing that WO (seen by the sync) offers **Close breakdown** with `repaired_in_shop` or `repaired_on_road`.
- **Close.**
  - Also closes the follow-up with the same code.
  - Shows the 3-question feedback: fixed right? came back? price as quoted? Each answer becomes a claim. An
    optional note stays internal.

### 7.6 The interim send (until Q-IRS11)

**Copy for Samsara** copies the exact message text, then **Mark sent** records `sent_to_driver` with
`channel: 'copied'`.

The code comment above it says:

> Workaround: our Samsara token is read-only for messages. This works around it with a manual paste. It is removed
> when the token gains "Write Messages" (Q-IRS11).

This follows CLAUDE.md "never leave a workaround unlabelled".

### 7.7 Words

- No jargon: "Used before", "Truck care chains", "Other truck shops", "Call first".
- Every claim reads with its age ("called 14 min ago").
- Listed hours read "Listed hours — call to confirm". The UI never says "Open now" from data alone.

---

## 8. Reliability, security, cost, licensing

### 8.1 Failure behaviour

| Failure | What the user sees | Why it is safe |
|---|---|---|
| Samsara position older than 15 min **and** live read fails | "Location from Samsara is 42 min old" + **Change location** | Never a silent old point |
| FleetPal sync stale (> 6 h) | "Repair history up to <time>" on the Used-before header | Existing FleetPal health; history only ages |
| Overture release missing or old | Search still answers from our shops + chains; "Open map data from <month>" | The freshness alarm pages admins at 45 days |
| Samsara send fails | The message stays in the case with **Retry** and **Copy**; nothing marked sent | Send is recorded only on a 200 |
| Optional live panel (RS11/RS12) fails | That panel alone says "unavailable"; the list is unchanged | D-IRS4: panels never feed the order |

### 8.2 External calls (D-IRS9)

`apps/api/src/lib/externalCall.ts` wraps every outbound call:

- `AbortSignal.timeout` (Census 20 s batch, Samsara send 10 s, optional panels 4 s);
- 2 retries on 429/5xx with jitter;
- a per-provider breaker that opens after 5 consecutive failures for 5 minutes;
- increments `external_api_usage`, with a soft monthly cap per provider set at 80 % of its free tier.

Above the cap, optional calls stop and say so; required calls (Samsara send) continue and alert an admin.

### 8.3 Cost per month [V prices, M volumes]

| Item | ~150 breakdowns/mo | 1,000/mo |
|---|---:|---:|
| Stored search, Overture, FleetPal, Census | $0 | $0 |
| GitHub Action (public repo, ~20 min/month; standard runners are free for public repos [V: docs.github.com, "About billing for GitHub Actions"]) | $0 | $0 |
| Samsara messages | $0 per call [S: G11] | $0 |
| Postgres size (< 100 MB, S2) | within plan | within plan |
| **Core total** | **$0** | **$0** |
| RS11 HERE ETA, top 5 (only if Q-IRS4 allows) | $0 (in 5k free) | ≤ $15 |
| RS12 Google UI Kit detail, on click | $0 (in free tier) | ≤ $15 |

The research's $50 and $150 targets hold with room to spare, because D-IRS5 removed AI and D-IRS4 made every paid
source optional.

### 8.4 Security and tenancy

- Every service-role read is org-filtered, proven by `expectOrgScoped` in its test.
- Global tables (`overture_*`) hold public data only.
- Outbound requests never carry a unit number, VIN, driver name, load or hazmat class. The exception is the
  Samsara message, which goes to our own driver in our own account.
- Census receives only shop addresses: a third party's public business data.

### 8.5 Audit

- Every case transition, call result, block or prefer, staff pin and send is a `breakdown_events` row or a
  `repair_shop_claims` row, both append-only.
- Block, prefer and staff-pin changes also call `writeAudit` (`apps/api/src/lib/audit.ts:43`).

### 8.6 Licences, enforced by a test

A unit test walks every insert payload builder in `roadrepair` and `overture` and fails if any field comes from
a HERE, Google, TruckDown or Brave response type.

The only allowed foreign ids: `overture_id` (open) and, after RS12, `google_place_id` (the one Google field that
may be kept [V]).

Attribution:

- Overture (CDLA) on the map and the shop drawer;
- the Census notice in the shop drawer when precision came from Census.

---

## 9. How it is proven

### 9.1 Code tests (CI)

- **Pure rules, in `packages/shared/src/roadRepair/*.test.ts`:** locate ladder, chips, module map, eligibility,
  order, dedupe, reasons. Fixtures come from §1 measurements. Each has a mutation check (a broken rule must fail
  a test).
- **SQL:**
  - PGlite matrices for every new table: RLS deny-all on raw tables, org scope, one-open-case index, `version`
    conflict, append-only (no UPDATE/DELETE on claims/events), payload size.
  - Each matrix prints its `RESULT` line.
- **API:** route tests with `supabaseRecorder` `expectOrgScoped`.
- **Provider failures:** each provider failing or timing out still returns the stored answer.
- **Licence:** the allow-list test (§8.6).
- **Browser:** a stubbed Playwright spec in `apps/web/e2e-apply/` (the `followUps.desk.spec.ts` pattern):
  - desk at 1,280 px, phone at 390 px;
  - open from a follow-up, choose chips, call card, choose, copy-send, close;
  - empty, error and old-location states.

### 9.2 Backtest (RS6 exit gate)

The cases: every repair PO since 2026-03-01 whose vendor location has `exact` precision, about 431 locations,
hundreds of POs.

1. Take the unit's Samsara position at the work order's start. Samsara history is read-only; the existing
   `makeSamsaraVehiclesGpsFetcher` (`apps/api/src/modules/samsara/lib/samsara.ts:153`) and the trailer fetcher
   provide it.
2. Run the search as of that date, with that PO's own history removed (leave-one-out).
3. Report:
   - **recall@5 and @10** of the used location;
   - for chains, the same chain within 5 miles;
   - median rank;
   - misses by reason (not in any layer / filtered / ranked low).
4. **The owner rules the go-live threshold after seeing the report** (Q-IRS16, proposed recall@10 ≥ 70 %).

### 9.3 Truth set (RS6 exit gate, alongside the backtest)

- 100 candidates drawn across five states, called with the script by one person over a week.
- Measures false eligibility (not a truck shop / closed / can't do the chip).
- **Target ≤ 5 % among rows shown above "Unverified"**, proposed; ruled with Q-IRS16.

### 9.4 Production shadow and pilot

- **Module switch.** A new org module key `roadrepair` in `MODULE_KEYS`
  (`packages/shared/src/entitlements.ts:13`), off by default; surfaces carry `module: "roadrepair"`, the same
  mechanism as `messages`/`training` [C].
- **Shadow, 2 weeks.**
  - The admin switches it on.
  - Surfaces `startsOnFor: []`, so only people granted the surface see it.
  - Two named dispatchers and the fleet manager use it beside their usual routine.
- **Measured from `breakdown_events`:**
  - time from open to shop chosen;
  - how often the chosen shop was in the top 5;
  - call-card use rate;
  - searches that ended with no eligible shop.
- **Go-live = the owner's yes on those numbers**, then `startsOnFor: ["admin","fleet_manager","dispatcher"]`.

### 9.5 Staging

Staging cannot show real data (B10). The staging check for each PR is the Breakdowns page loading with its empty
and error states, with the module switched on for the staging org. The CI browser tests carry the real flows.

---

## 10. Spikes — each settles one unknown before the step that needs it

| Spike | Question | How | Settles | Needed before |
|---|---|---|---|---|
| S1 | Does a Samsara message reach the driver app, and are phone and link tappable? | After Q-IRS11: one message to a test driver; photo of the phone | D-IRS8 wording, link format | RS8 |
| S2 | Real size and load time of the Overture tables in Postgres | First workflow run → staging load; `pg_total_relation_size` | `table-modules.json` growth; the 100 MB bound | RS4 merge |
| S3 ✅ 2026-11-30 | Census geocoder error profile on our addresses (exact → approximate, non-exact → city; §5.2) | Batch the street addresses of the 431 exact-placed locations; compare with their exact point | Precision label thresholds: ≤ 300 m → `approximate` shown as a pin; worse → a ring | RS2 merge |
| S4 ✅ 2026-11-30 | Vendor-location ingest volume and update rate (2,795 first walk; 34 changed in November) | Run the new ingest in the smoke script (`apps/api/src/scripts/fleetpalSmoke.ts`) read-only | Sync interval cost | RS1 merge |
| S5 | Samsara defect types for the DVIR → chip table | Read `/defects/stream` 180 days, distinct types | Chip table coverage | RS6 merge |

---

## 11. Owner rulings (Q-IRS*) — everything not decidable from data

| Q | Question | Recommendation | Blocks | Ships without it? |
|---|---|---|---|---|
| **Q-IRS1** ✅ ruled yes, D-S360-9 | Add "Breakdowns and repair search" to `docs/SILVICOM-360.md` scope (required by :138) | Yes, under Maintenance, also reachable from Dispatch | All build | No |
| **Q-IRS3 (D-IRS1)** ✅ ruled yes | Keep repair shops' business phone and address | Yes, for REPAIR_SERVICES locations only | RS1, RS2 | No |
| **Q-IRS10 (D-IRS2)** ✅ ruled yes; D-DA6 amended | A breakdown is its own case; amend D-DA6 | Yes | RS5 | No |
| **Q-IRS11** (owner's console step; the owner said proceed, 2026-11-30) | Give the Samsara token "Write Messages" (Driver Workflow), in the Samsara console | Yes; the token already reads everything else | RS8 automatic send | **Yes**: Copy for Samsara (§7.6) |
| **Q-IRS12** ✅ ruled: admin, fleet manager, dispatcher | Who may open and act on breakdowns by default | Admin, fleet manager, dispatcher; technician via the Permissions page if wanted | RS5 surfaces | No (needs a default) |
| **Q-IRS13** ✅ ruled yes | Publish the monthly Overture extract as a release asset of this public repo | Yes (open data, attribution in notes) | RS4 | No |
| **Q-IRS14** | How the breakdown links to the FleetPal work order | Suggest + confirm (read-only); creating the WO in FleetPal waits for a write-scope test | RS10 | Yes (link stays manual) |
| **Q-IRS15** | Wrench on the live-map truck card | Decide on a mock | Map entry only | Yes |
| **Q-IRS16** | Go-live thresholds | recall@10 ≥ 70 % (backtest), false eligibility ≤ 5 % (truth set) | GA | Shadow can run |
| Q-IRS4 | HERE: plan allows truck routing for our vehicles? (= Q-DR38) | Ask HERE in writing | RS11 only | Yes |
| Q-IRS5/6/7 | TruckDown terms, Love's Truck Care API, Google UI Kit | Ask; build only on written yes | RS12 only | Yes |
| Q-IRS8 | Who confirms at night | Measure in shadow (`breakdown_events` by hour), then decide on a managed provider | Nothing in build | Yes |

Q-IRS2 is **answered by measurement** (§1.2: FleetPal vendor locations). Q-IRS9 is **answered by design**
(§6.3: ask, don't store).

---

## 12. Gap and assumption register — every unknown and what closes it

| # | Unknown | Closed by | When |
|---|---|---|---|
| G1 | The owner allows contact data storage | Q-IRS3 | Before RS1 |
| G2 | Census precision on our addresses | S3 | RS2 |
| G3 | Overture table size in Postgres | S2 | RS4 |
| G4 | Samsara message rendering on phones | S1 | RS8 |
| G5 | Defect-type coverage | S5 | RS6 |
| G6 | Ranking good enough | Backtest + truth set + Q-IRS16 | RS6 exit |
| G7 | Dispatchers actually use it | Shadow metrics | Before GA |
| G8 | After-hours staffing | Shadow by hour + Q-IRS8 | After GA, no build impact |
| G9 | HERE licence | Q-IRS4 | RS11 (optional) |
| G11 | Samsara bills nothing per API message | Owner confirms on the Samsara order form with Q-IRS11 | RS8 |
| G10 | FleetPal key write scope (create WO) | A one-call write probe with an empty body (400 = scope present, 401 = not; the Samsara memory recipe) | Before any FleetPal write; not in this plan's build |

**Nothing else in §4–§9 depends on an unverified fact.** Each [C] carries its line reference; each [M] can be
re-run from the queries kept in this PR's description.

---

## 13. Build sequence

Each RS is one PR, merged green.

| Step | Contents | Depends on | Exit (must be true to merge) |
|---|---|---|---|
| **RS0** ✅ | This plan; the Silvicom 360 scope line; rulings recorded | Owner | Q-IRS1/3/10/12/13 ruled (2026-11-30) |
| **RS1** | `fleetpal_vendor_locations` (migration) + schema + manifest regen + ingest + readers; fix `shelf.ts:44` | RS0 | S4 done; contract gate both ways; matrix + `expectOrgScoped` |
| **RS2a** | `repair_shops` + `repair_shop_claims` migration (new tables, exempt from ordering) | RS0 | RLS matrix, append-only matrix |
| **RS2b** | Locate ladder (pure) + nightly builder job (fleetpal locations → shops) + Census batch. Overture rungs (2, 3, 5) join when RS4 lands; the staff pin route moves to RS5b, where the breakdown routes and their permissions are built | RS1, RS2a, S3 | Ladder tests per rung; shop count = repair locations; precision mix as in §1.3 ± sync drift |
| **RS3** | "Used before" reader (view + RPC + export) | RS1 | Tests on fixtures incl. the Oct-2026 vendor gap; comeback rule test |
| **RS4** | Overture workflow + `overture_places`/`overture_localities` + loader job + freshness alarm | Q-IRS13 | S2 measured; release flip atomic in a matrix test |
| **RS5a** | `breakdowns` + `breakdown_events` + RPCs `open_breakdown` / `act_on_breakdown` + module `roadrepair` + surfaces (module switch off) | RS0 | One-open-per-unit, version conflict, transitions matrix |
| **RS5b** | API routes (list, read, open, act) + `writeAudit` + `requireAnySection` | RS5a merged (ordering) | Route tests, `expectOrgScoped` |
| **RS6** | Search: chips, module map, DVIR map (S5), eligibility, order, dedupe, reasons, search RPC, 24/7 catalogue | RS2b, RS3, RS4, RS5b | p95 ≤ 800 ms on the production-sized fixture; **backtest + truth-set reports attached** |
| **RS7** | Web: Breakdowns page (two surfaces), case view, map, call card, choose, close, follow-up drawer section, truck/trailer header action, copy-send | RS6 | Stubbed Playwright desk + phone; `lint:ui-adoption`, phone rules, file-size limits |
| **RS8** | Samsara send (`roadrepair` → `samsara` export; `API_ALLOW` edge) + message preview + retry; removes §7.6's interim | Q-IRS11, S1 | Send test with a stubbed 200/4xx/5xx; sent only on 200 |
| **RS9a** | Notification category `breakdown_opened` (CHECK migration, 0654 pattern) | RS5a | `notificationCategoryCheck.test.ts` |
| **RS9b** | Bell to surface holders on open (warningDeskBell pattern) + route link | RS9a merged | Bell test |
| **RS10** | WO link suggestion + close on WO completion + feedback claims + follow-up close | RS5b, RS3 | Tests on fixture WOs |
| **RS11** *(optional)* | `externalCall` adopted by HERE helpers (timeouts) + HERE truck ETA top 5 + live "More nearby (HERE)" panel | Q-IRS4 | Usage counter, breaker tests |
| **RS12** *(optional)* | TruckDown / Love's / Google UI Kit panels | Q-IRS5/6/7 written yes | Licence test extended |
| **RS13** | Shadow → pilot → GA (`startsOnFor`) | RS7 + RS8 or the interim send | Q-IRS16 numbers met |

**Cross-module imports** each need an `API_ALLOW` entry in `scripts/check-feature-boundaries.mjs:84`:

- `roadrepair → samsara` (positions, faults, send);
- `roadrepair → fleetpal` (readers);
- `roadrepair → followups` (act);
- `roadrepair → roster` (current driver via `readDriverVehicleAssignments`,
  `apps/api/src/modules/roster/driverVehicleAssignmentReads.ts:65`).

A cross-module chain goes in `apps/api/src/orchestration/`, as `warningDesk.ts` does.

**Budgets.** Files ≤ 500 lines and functions ≤ 200 (`lint:filesize`, `lint:funcsize`).

**Migration numbers** are taken at build time from `origin/main`. Parallel chats race for them; see memory
`migration-number-race-with-parallel-chat`.

---

## 14. Undo

- The module switch off hides every surface. Data stays.
- RS8: stop calling the send; the copy path remains in code until removed by its own PR.
- RS4: the workflow can be disabled; the loaded release stays and ages visibly.
- New tables have no foreign keys from older tables, so removing the feature never touches existing data.

---

## 15. Progress log

Append one entry per merged step, at the end, with the PR number and date.

- **2026-11-30 — RS0.** The owner ruled every recommendation ("proceed as recommended"). D-S360-9 added to
  `docs/SILVICOM-360.md`. D-DA6 amended in `drivers-app/DRIVER-APP-ENTERPRISE-PLAN.md` (a breakdown opens a
  breakdown case). Q-IRS11 waits on the owner's Samsara console step; the interim send ships until then.

- **2026-11-30 — RS1 merged.**
  - #2803 (0672): `fleetpal_vendor_locations`, plus a staging function that keeps contact data only for repair
    stores, held by a CHECK.
  - #2804: the sweep fills it.
  - Spike S4 measured 2,795 rows on the first walk and 34 changed in November.
  - The manifest regeneration also found `Unit.tags`.
  - Main's CI went red on the merge from a flaky capture-engine timeout, so `migrate-staging` refused 0672.
    The next migration merge carries it. The test is fixed in #2808.
- **2026-11-30 — RS2a.**
  - 0673 adds `repair_shops` and `repair_shop_claims` (append-only), plus `sync_repair_shops_from_fleetpal`
    (never overwrites a staff pin) and `record_repair_shop_claims` (tenant and person from parameters).
  - The matrix caught a CHECK that passed on a null coordinate; it is fixed.
  - Spike S3 settled the Census rule, and the `pilot_email` stations are city-precision (§5.2).
- **2026-11-30 — RS2b.**
  - **Location rules.** `packages/shared/src/roadRepair/locate.ts` holds the pure ladder rules: chain store by
    number, shop kind, the address key, and placement.
  - **Readers.** `fleetpal` exports `readRepairVendorLocations` and `fuel` exports `readChainStations` (exact
    only for `exact_export` stations).
  - **Census client.** `lib/censusGeocoder.ts` batches up to 10,000 addresses with a 3-minute timeout. A failed
    call throws and is never recorded as "no match".
  - **Builder.** `roadrepair/shopBuilder.ts` places each store and writes only changed rows. It sends each
    address to the geocoder once (the 0673 `geocoded_address` memo).
  - **Cadence (changed from §5.2).** The builder runs at the end of every FleetPal sweep job, through
    `orchestration/repairShops.ts`, the same way the PM-due projection runs. That means hourly with no new
    scheduler, job kind or lane. A failure lands in the sweep's result and never costs the sweep its watermarks.
  - The Overture rungs (2, 3, 5) join with RS4.
- **2026-11-30 — RS3.**
  - **Reader.** 0674 `fleetpal_repairs_at_locations` returns a store's finished repairs since a date in one round
    trip, plus each unit's work in the next N days. A new index serves it:
    `fleetpal_purchase_orders (org_id, vendor_location_fleetpal_id)`.
  - **Summary.** The pure `summariseUsedBefore` in `shared` groups by VMRS system using the existing
    `vmrsSystem` from `roadsideRepairMatch.ts`. That keeps FleetPal's `TOW`, `OCH` and `MI6`, so there is no
    second definition.
  - **Comeback rule.** Same unit, same system, within 30 days.
  - **Export.** `fleetpal` exports `readUsedBefore`. A VMRS code outage still shows the repairs, under
    "unknown", flagged `codesUnavailable`.
  - Nothing is stored.
  - The matrix fixture first let a missing 30-day window pass, because the dedupe hid it. It now uses a
    distinct component.
- **2026-11-30 — RS5a.**
  - **Tables.** 0681 adds `breakdowns` (one open case per truck or trailer, by partial unique index) and
    `breakdown_events` (append-only, BD005, 4 KB per payload).
  - **Opening.** `open_breakdown` opens a case or lands on the unit's open one, including when two people
    press at once (`unique_violation` lands too).
  - **Acting.** `act_on_breakdown` is versioned, with SQLSTATEs BD001 to BD004.
    - Any open case can be located, described, searched, called or noted.
    - Choose is allowed until closed. Send needs a chosen shop. Linking moves the case to in_repair. Close
      needs a reason.
    - Status and the close fields move in one statement.
  - **Bug caught.** The matrix caught a second NULL trap: `null not in (...)` does not raise in an IF.
  - **Tests.** Mutation checks: version check, append-only, cross-tenant shop. The two "land on the open case"
    paths each cover the other, and removing both aborts the matrix.
  - The RLS seeder pins a list-opened truck case.
- **2026-12-04 — RS5b** (built by the driver-app lane, owner ruling Q-DA3; nothing was claiming it).
  - **Routes.** `/api/breakdowns`: `GET /` (`state` open, closed or all), `GET /:id` (with its events),
    `POST /` (open, or land on the unit's open case: 201 or 200), `POST /:id/acts` (`version`, `action`, `payload`).
    Module `roadrepair` first, so everything ships dark.
  - **Who.** Read: `view` on Dispatch or Maintenance; act: `manage` on either (D-IRS6). The routes serve both screens,
    so they are gated by section, not surface (D-SURF5). **Q-IRS12's default therefore lands on the screens:** with
    section gates alone a technician (Maintenance `manage`) can act through the API, so the pages' slice must set
    both surfaces' `startsOnFor` to admin, fleet manager and dispatcher, and decide whether the API should also ask
    `holdsSurface` for either screen. Recorded here rather than guessed, because no surface exists yet to ask.
  - **No rule of its own.** The payload is checked by `act_on_breakdown` (BD004); the API caps it at 4 KB in bytes and
    maps BD001–BD004 to 404, 409, 409, 422. An office caller cannot send `opened_from = 'driver_app'`; the driver's
    route (S8a) stamps it.
  - **Audit.** `roadrepair.breakdown_opened` (only when created) and `roadrepair.breakdown_acted`, with the act and the
    case, never the note or problem text.
  - **Tests.** `breakdowns.test.ts` (route, 10), `breakdownContract.test.ts` (2), and the matrix now holds the four
    shared lists equal to 0681's CHECKs (41/41).

- **2026-12-07 — RS4** (RW-S1a of REPAIR-WORKER-PLAN, lane S; log `docs/plans/architecture/orchestrator-log/2026-12-07-RW-S1a-overture.md`).
  - **Tables.** #3136 (0739): `overture_releases`, `overture_places`, `overture_localities`, global. A release is
    staged under its own key and flipped in only when its counts equal the extract's (OV003).
  - **Pipeline.** The monthly workflow `overture-places.yml` → release `overture-<release>` (two CSVs + manifest) →
    the `overture` module's loader (SHA-256, header, counts), on the `general` lane. Off until `OVERTURE_LOAD_HOURS`
    is set.
  - **Corrections to §5.3.** Overture's category is now `taxonomy.primary` (no `categories` column). The extract
    reproduces §1.4's 86,127 places exactly. The load is a scheduler, not a queue kind, because `jobs.org_id` is NOT
    NULL. Localities are 144,114, not ~30k.
  - **S2.** About 76 MB per release; about 150 MB with the previous release kept, above the "<100 MB" estimate. The
    keep-previous ruling is with the owner.
  - **Not built: the freshness alarm.** It is blocked on an `apps/api` reader of `platform_alert_recipients` (owned
    by `org`).

- **2026-12-08 — RS6 engine** (RW-S1b of REPAIR-WORKER-PLAN, lane S; log `docs/plans/architecture/orchestrator-log/2026-12-08-RW-S1b-shop-search.md`).
  - **Rules (pure, `shared/roadRepair`).** `chips.ts` (§6.1), `dedupe.ts` (§6.5), `rank.ts` + `rankModel.ts` (§6.3–§6.4):
    eligibility, the four groups, order, plain reasons, and each fact with its source and date (D-IRS7). Every rule has a
    test that a broken rule fails (18 mutations, all caught).
  - **Reader.** `findRepairShops` in `orchestration/repairShopSearch.ts`, the one door lane R's `repairs` worker uses
    (D-RW16). `roadrepair` reads its own shops and claims org-scoped; `overture` exports the serving release's places in a
    box; `fleetpal`'s `readUsedBefore` gives the history. There is no search RPC and no migration: two read rounds at most.
  - **p95 (§6.6).** 18 ms in the database and ranking; 123 ms at 20 ms per round trip; 789 ms at a pessimistic 150 ms.
    Production-sized synthetic data in PGlite (`apps/api/src/scripts/shopSearchBench.ts`).
  - **Not built here.** The DVIR and lamp-module chip tables (S5, §6.2) and the 24/7 catalogue (§7.3). The backtest and
    truth set (§9.2–§9.3) remain the go-live exits.

- **2026-12-09 — §6.2 chip pre-selection** (RW-S1c of REPAIR-WORKER-PLAN, lane S; log `docs/plans/architecture/orchestrator-log/2026-12-09-RW-S1c-chip-tables.md`).
  - **Rules (pure).** `shared/roadRepair/chipSignals.ts` `suggestChips`: lamp codes by J1939 module (all 20 addresses seen
    on 682 lamp rows), a Samsara DVIR defect by its type's label (all 13 types seen on 84 defects; each answer is the
    VMRS system FleetPal gave the same defect), a FleetPal defect through `chipsOfVmrsSystem`, ATIS → tire. Every answer
    is a chip, "not a road repair" or "ask". A module or label in no table is returned as a gap to log once.
  - **Reader.** `samsara`'s `readDvirDefectTypeLabels`: `/defects/stream` carries the type id only, and the ids are the
    org's own, so the label comes from the org's `/defect-types` (141 types, held six hours).
  - **Correction to §6.2.** Samsara trailer defects carry no type (0 of 46). A trailer DVIR's chip comes from FleetPal's
    component or from a person.
