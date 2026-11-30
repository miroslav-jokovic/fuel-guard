# Intelligent Repair Search — research and architecture (2026-11-30)

> **Superseded as the build plan by `REPAIR-SEARCH-PLAN.md`** (same day, after a code audit and FleetPal
> vendor-location measurements). Keep this file for the provider, price and licence research (§3).

Owner's brief, 2026-11-30: research and propose an enterprise-grade, low-cost search that finds a verified
heavy-duty repair shop, mobile mechanic or tow for a broken-down truck or trailer, ranks it, and keeps an
internal vendor database. **Research only — nothing here is built, no code or schema changed.**

Every statement carries one tag. **[M]** measured by me on 2026-11-30 (production read-only, FleetPal staging
tables, or the Overture release). **[V]** read on the provider's own page (link in §3). **[R]** third-party
report. **[E]** estimate, with its inputs shown. **[A]** assumption. **[U]** unknown — a question, not a guess.
Decision and question IDs use the prefix **IRS** (`D-IRS*` proposed, `Q-IRS*` open, §12).

---

## 1. Executive summary

**Recommendation: approach B, "balanced" (§7).** Build the vendor memory Silvicom already owns, lay an
open-licensed shop map under it, and use the paid and proprietary sources only *live, on screen, and apart
from the ranking*. The core search costs **$0–10/month at realistic volume and ≈ $51/month at 1,000
searches with no free tier anywhere** [E] (§8).

Five findings change the brief's assumptions:

1. **Most road repairs already go to four chains, and FleetPal does not record which location.** Of 1,029
   outside-vendor work orders Mar–Sep 2026 [M], **Love's 279, TA Petro 169, Pilot 51 and Boss Shop 33 — 52 %.**
   Their FleetPal vendor rows have no city. A chain locator plus "where was it done" is worth more than a
   web-wide shop search, and it is the cheapest half of the problem.
2. **Volume is about 150 a month, not 1,000.** That is ~147 outside-vendor work orders a month (Mar–Sep,
   323 units), and ~15 of those are scheduled PMs [M]. Actionable Samsara triggers are fewer still: in the
   last 30 days, **4 red STOP lamps, 132 amber lamps, 28 open DVIRs and 396 trailer ATIS readings** [M]. The
   main entry point will be a dispatcher typing a request, not an automatic warning.
3. **No proprietary source may be stored, and most may not be fed to an AI.**
   - HERE: results may be cached 30 days at most, and its terms bar HERE content "in connection with a
     machine learning or AI system", generative AI included [V].
   - Google Places: may not be stored (only `place_id` may be), may not be shown on a non-Google map, and
     may not be used to create content or AI [V].
   - Yelp: bans putting its content into generative AI and caps storage at 24 h [V].
   - TruckDown: bars storing API content "in any manner whatsoever" and bars re-ordering its results [V].
   - **What follows:** LLM review analysis of third-party reviews is not licensable at this price. Review
     intelligence has to be first-party (§5).
4. **An open base layer exists, and I measured it.** Overture Maps places (CDLA-Permissive-2.0 /
   Apache-2.0) in an Illinois–Indiana box hold [M]:
   - 1,668 `truck_repair`, 2,164 towing, 2,681 tire and 106 roadside-assistance places;
   - 99 % with a phone number;
   - 90 flagged `permanently_closed`.

   **It is a base layer, not the answer.** It found 16 of the 31 Illinois/Indiana vendors we actually used,
   and it filed "RT 66 Truck Repair" under `automotive_repair` [M].
5. **The best "verification" for an emergency is still a phone call, and it can be recorded.** No source
   proves a shop can take a semi with a given fault today. The design makes the dispatcher's 60-second call
   a first-class evidence event, instead of pretending software can replace it.

What I challenge from earlier assumptions in the repo:

- **Q-DR34's recommendation "(d) the carrier's own repair vendors, first-party data" is right but cannot be
  read from the data today.** `fleetpal_vendors` deliberately stores no street address or phone
  (`supabase/migrations/0349_fleetpal_repair_record.sql:70-75`), and chain vendors carry no city at all.
- **D-IRS1 (proposed) reopens that rule for repair vendors only**, as business contact data collected by
  our own staff (Q-IRS3).

---

## 2. What exists today (reusable, with references on `origin/main` 3c492348e)

Tags: **[branch]** = on `claude/medstop-site-phone` only (PR #2789, not merged at the time of writing).
**[reverted]** = in git history only.

| Need | Existing piece | How it is reused |
|---|---|---|
| Truck position | `vehicle_positions` (`supabase/migrations/0341_vehicle_positions.sql:61`), written every 5 s by `apps/api/src/modules/samsara/samsaraPositionsFeed.ts:122`; read only via `apps/api/src/modules/samsara/vehiclePositionReads.ts:56` `readVehiclePositions` | Search origin, with `sampled_at` recorded as evidence |
| Position freshness | `packages/shared/src/livemap.ts:72` `OFFLINE_BOUND_SECONDS`, `:172` `deriveVehicleState` | Older than 15 min → live read |
| Live single truck | `apps/api/src/modules/samsara/lib/samsara.ts:27` `fetchVehicleCurrentGps`; pattern at `apps/api/src/modules/routing/routes/mapProxies.ts:423` | Fallback when stored position is stale |
| Trailer position | `lib/samsara.ts:147` `makeSamsaraTrailerGpsFetcher` (history only) | Last point, or the paired tractor's position (gap: no stored current trailer position) |
| Fault codes | `apps/api/src/modules/samsara/warnings/faultCodes.ts:30` `parseFaultCode`, `:74` `readTruckFaultCodes`; contract `packages/shared/src/truckFaultCodes.ts:21` | Live SPN/FMI → required repair system. Never stored (D-ORM8/9), and this keeps it so |
| Warnings to act on | `samsara_warnings` + `follow_ups` (`supabase/migrations/0653_warning_desk.sql:64,118`); rules `packages/shared/src/followUpRules.ts:76,100,104,108` (atis, dvir_open, lamp_stop, lamp_amber); desk API `apps/api/src/modules/followups/routes/index.ts`; truck codes `apps/api/src/modules/followups/truckCodes.ts:28` | "Find repair" action on a follow-up; the follow-up id becomes the search's trigger |
| DVIR defects | `apps/api/src/modules/samsara/warnings/warningRows.ts:164` `defectRow`; `fleetpal_defects` (`supabase/migrations/0350_fleetpal_defects_issues_expirations.sql:45`, VMRS component) | Defect → repair system |
| Repair history (our experience) | `fleetpal_service_history` (`0349:251`: vendor, unit, VMRS component, cost split, labor hours, dates); `fleetpal_work_orders` `0349:133`; `fleetpal_purchase_orders` (`supabase/migrations/0351_fleetpal_invoice_bridge.sql:68`, `vendor_location_fleetpal_id` :84); reads in `apps/api/src/modules/fleetpal/index.ts:75-91` | Vendor quality, cost index, comeback rate, "used before near here" |
| VMRS mapping | `packages/shared/src/roadsideRepairMatch.ts:20` `VMRS_SYSTEM_WORDS` (measured rows only); `apps/api/src/modules/fleetpal/vmrs.ts:48` `describeComponents` | Requirement categories. Extend with measured rows only, as that file already rules |
| Equipment | `vehicles` make / model / `engine_make` / `engine_model` (`supabase/migrations/0099_tractors_master.sql:51-56`); `trailers.is_reefer` (`supabase/migrations/0032_trailer_is_reefer.sql:5`), type and axles; `loads.hazmat` (`supabase/migrations/0085_driver_loads.sql`) | OEM network, reefer need, loaded-hazmat flag |
| Chain locations | `fuel_stations` [M]: 616 Love's (no phone), 486 Pilot + 253 Flying J (with phone; 95 carry a service amenity), 106 One9, 55 Road Ranger. **TA/Petro: 0 rows** | Seed of the chain layer |
| HERE search | `apps/api/src/lib/hereGeocode.ts:13` `hereGet` (retry/backoff), `:43` `hereDiscover`; [branch] `hereDiscoverPlaces` (phone + hours) | Live candidate source |
| HERE truck route | `apps/api/src/lib/here.ts:35` `fetchTruckRoute`; `packages/shared/src/smartFueling/hereRoute.ts:37` `buildTruckRouteUrl` (weight, axles, hazmat) | Drive time to the top 5 |
| Match / dedupe | [branch] `apps/api/src/modules/medstop/siteDetails.ts:44` `matchSite` (house number + ZIP + brand word), `:75` `withSiteDetails` (batches of 6, 7-day cache) | Same matching discipline for shop dedupe |
| Picker UI | `apps/web/src/components/medstop/CollectionSitePicker.vue` (+ [branch] closest-first sort, radius filter, phone / hours / detail modal) | The shop picker is the same component shape |
| Distance | `packages/shared/src/ai.ts:152` `haversineMiles` | Pre-filter before any paid routing |
| LLM | `apps/api/src/lib/anthropic.ts:160` `callForcedTool` (schema-validated); usage ledger `ai_assistant_usage` (`supabase/migrations/0584_ai_assistant_usage.sql:46`) and price card `packages/shared/src/assistantUsage.ts:39` | Classifying a free-text request; extracting capability from a shop's own website |
| Untrusted content | `apps/api/src/modules/ads/research/pageFetch.ts` ("code fetches, the model never does", SSRF checks every hop, 2 MB, 10 s); `apps/api/src/lib/ssrfGuard.ts:147`; data-not-instructions framing `apps/api/src/modules/broker-mail/brokerMailDraft.ts:128-140`; verbatim-quote check `packages/shared/src/ads/swipeFile.ts:20` | Website verification without prompt-injection exposure |
| Phone validity | `phone_lookups` (`supabase/migrations/0583_phone_lookups.sql`: line_type, carrier, valid) | Reject a dead or invalid number before display |
| Notify | `packages/shared/src/alertRouting.ts:144` `ALERT_CATALOGUE`; `apps/api/src/modules/messaging/alertRouting.ts:253` `sendAlerts`; SMS `apps/api/src/lib/sms.ts:101` | Send the chosen shop to driver or dispatcher |
| Jobs, caches, audit | `apps/api/src/worker.ts:56-126` `KIND_CAPS`; `apps/api/src/schedulers.ts:58`; `apps/api/src/lib/coalescingCache.ts:26`; `apps/api/src/lib/audit.ts:43` `writeAudit` | Monthly Overture refresh, request coalescing, audit |

**Gaps that matter.**

- There is no vendor directory with location, phone, capability, hours or verification state.
- Nothing joins `fleetpal_service_history.vendor_fleetpal_id` to a place.
- There is no breakdown entity: the driver app's DF-11 "report a problem" is planned
  (`docs/plans/drivers-app/DRIVER-APP-ENTERPRISE-PLAN.md:217`) but not built.
- There is no outbound-API usage ledger or budget, and no stored current trailer position.
- No reefer-unit make (Thermo King or Carrier) is stored.
- **No D-S360 decision exists for this feature** (`docs/SILVICOM-360.md:138` requires one before a plan
  starts; Q-IRS1).

Layering rule (`docs/ARCHITECTURE.md` D-ARC1/D-ARC3, `docs/SILVICOM-360.md` D-S360-2):

- Each external source is a **collector module** that owns its credentials, raw table and rate limit.
- The search is a feature module.
- The chain across Samsara, follow-ups, FleetPal and search lives in `apps/api/src/orchestration/`, like
  `warningDesk.ts`.

---

## 3. Provider comparison (verified 2026-11-30)

| Source | API / auth | Free tier | Paid | Store it? | AI on it? | Verdict |
|---|---|---|---|---|---|---|
| **Overture Maps places** | GeoParquet on S3, no key [V] | Free | Hosting only | **Yes**, CDLA-Permissive-2.0 / Apache-2.0 / CC0, with attribution [V] | **Yes** | **Base layer.** Monthly release `2026-11-18.0` [V]. Taxonomy has `truck_repair`, `trailer_repair`, `towing_service`, `tire_dealer_and_repair`, `truck_stop`, `roadside_assistance` [V/M]. Field `confidence` and `operating_status` [M] |
| **OpenStreetMap** | Overpass ~10k req/day [V] | Free | — | Yes, ODbL share-alike applies to a *public* derivative; keep as a separate layer [V] | Yes | Supplement only; thin for truck repair [A] |
| **HERE Geocoding & Search v7** | apiKey [V] | **Discover 5,000/month** (not 30k; geocode is 30k) [V] | $2.92/1k [V] | **No** — 30-day cache max; §3c(v) bans extracting category listings [V] | **No** — §3c(vii) bans HERE content in any ML/AI system [V] | **Live candidate source**, deterministic code only. `show=truck` amenities are BETA/restricted [V] |
| HERE Routing v8 truck | apiKey | 5,000 routes/month; matrix 2,500 [V] | $2.92/1k routes; matrix $5.83/1k, where 1×N counts N [V] | 30 days | No | ETA for the top 5. **Base Plan excludes "Asset Management", including routes for a managed vehicle** [V] — already open as Q-DR38 |
| **Google Places (New)** | key + field mask [V] | Per SKU: Pro 5k, Enterprise 1k, Enterprise + Atmosphere 1k [V] | Text Search Pro $32, Enterprise $35, Enterprise + Atmosphere $40 per 1k; Details $5–25 [V] | **No** (only `place_id`; lat/lng 30 days) [V] | **No** — no creating content or ML from it; `reviewSummary` only shown as-is with its Gemini disclosure [V] | **Display-only second opinion via the Places UI Kit**, the one Google surface allowed beside a non-Google map (Service Terms §16) [V] |
| **TruckDown** | REST, Bearer token, free account [V] | $0, rate limit not published [V/U] | Fleet/Enterprise API price not published [V] | **No**, "must not be saved or stored … in any manner"; destroy on request; keep their order; show their promotions [V] | Not stated [U] | **Live separate panel**, in TruckDown's own order. 40,000 vendors, hand-checked yearly [V]. Needs written terms (Q-IRS5) |
| **Love's Truck Care API** | OAuth2, onboarded customers only [V] | Price U | — | Terms U | U | **High value: Love's did 27 % of our outside work orders** [M]. `GET /v2/shops/nearest` with service filter, `isOpen`, plus work-order endpoints [V]. Ask our Love's rep (Q-IRS6) |
| Find Truck Service | API "Coming soon" [V] | — | — | No (no robots, no mining, no commercial use) [V] | — | Not usable |
| NTTS Breakdown | No API [U] | — | — | No (personal use only) [V] | — | Not usable |
| Trucker Path | Fleet API pushes trips; no POI read [V] | — | — | No automated extraction [V] | — | Not usable |
| truckrepairdirectory.com | Free API, 500/day [V] | $0 | — | Caching not addressed [U] | — | **Refused**: run by a dispatch company that injects its own phone line into results; counts look inflated [V/R] |
| Brave Search API | header token [V] | $5 credit ≈ 1,000 calls [V] | $5/1k [V] | Transient only [V] | Inference not barred; training barred [V] | Find a shop's *own website* when none is on file |
| Yelp Places | key [V] | 30-day trial | from $229/month [V] | 24 h max [V] | **Banned** (§9.4) [V] | Excluded |
| Mapbox Search Box | token | 25–50k/month [V] | $1–1.70/1k [V] | "Temporary use only" [V] | U | No advantage over HERE |
| Foursquare Places API / OS Places | key / open | 500 calls (page contradicts itself) / free [V] | $15–18.75/1k [V] | OS Places yes (Apache-2.0) [V] | OS yes | OS Places already flows into Overture [V] |
| Google CSE / Bing Search | — | — | — | — | — | **Closed / retired** (CSE closed to new customers, shuts 2027-01-01; Bing retired 2025-08-11) [V] |
| Truck routing alternatives | GraphHopper (truck profile paid, from €69/month) [V]; Valhalla (MIT, self-host) [V]; OpenRouteService (free 2,000/day, results CC-BY-SA) [V]; PC*MILER (from $84.99/user/month web; API by quote) [R] | | | | | Keep HERE unless Q-DR38 says the plan forbids it; then Valhalla self-hosted is the independent fallback |

**24/7 networks** — free fallback actions, matched to the unit:

- **[V] — numbers read on the official page:**
  - Volvo Action Service: 1-800-528-6586
  - Peterbilt TruckCare: 1-800-473-8372
  - Kenworth: 1-800-KW-ASSIST
  - Thermo King: 1-888-887-2202
  - TA RoadSquad: 1-800-824-7467
  - Love's roadside: 1-800-655-6837
  - Pilot / Southern Tire Mart: 833-260-7867
  - Michelin ONCall: 1-800-847-3911
- **[R] — must be called once to confirm:** Freightliner 1-800-385-4357, Detroit 800-445-1980,
  Carrier Transicold 800-448-1661, Cummins 1-800-286-6467.

**Managed breakdown services** are the maximum-reliability alternative, priced per event by quote:

- FleetNet America / Cox Fleet: 65,000+ providers, no markup on vendor charges [V].
- TA RoadSquad Connect [V].
- Goodyear FleetHQ: no dispatch fee [V].

**Official sources:**

- HERE: [pricing](https://www.here.com/get-started/pricing) ·
  [base-plan restrictions](https://www.here.com/get-started/pricing/base-plan-restrictions) ·
  [platform terms](https://legal.here.com/en-gb/terms/here-platform-terms) ·
  [place fields](https://docs.here.com/geocoding-and-search/docs/result-types-place) ·
  [truck routing](https://docs.here.com/routing/docs/routing-v8-truck-routing)
- Google: [pricing](https://developers.google.com/maps/billing-and-pricing/pricing) ·
  [data fields → SKU](https://developers.google.com/maps/documentation/places/web-service/data-fields) ·
  [service terms](https://cloud.google.com/maps-platform/terms/maps-service-terms) ·
  [platform terms](https://cloud.google.com/maps-platform/terms) ·
  [place summaries](https://developers.google.com/maps/documentation/places/web-service/place-summaries)
- Overture: [places guide](https://docs.overturemaps.org/guides/places/)
- OpenStreetMap: [ODbL collective-database guideline](https://osmfoundation.org/wiki/Licence/Community_Guidelines/Collective_Database_Guideline_Guideline) ·
  [Overpass usage](https://dev.overpass-api.de/overpass-doc/en/preface/commons.html)
- TruckDown: [developer](https://www.truckdown.com/developer) · [API terms](https://www.truckdown.com/terms/api) ·
  [site terms](https://www.truckdown.com/terms)
- Love's: [developer portal](https://developer.loves.com) · [terms](https://www.loves.com/en/terms-of-use)
- Find Truck Service: [terms](https://www.findtruckservice.com/terms-and-conditions)
- NTTS: [terms](https://www.nttsbreakdown.com/terms-of-use)
- Trucker Path: [Fleet API](https://truckerpath.com/fleet/api)
- Brave: [pricing](https://api-dashboard.search.brave.com/documentation/pricing/index.html.md) ·
  [terms](https://api-dashboard.search.brave.com/terms-of-service)
- Yelp: [API terms](https://terms.yelp.com/developers/api_terms/)
- Mapbox: [Search Box](https://docs.mapbox.com/api/search/search-box/)
- Foursquare: [pricing](https://foursquare.com/pricing/)
- Google CSE: [overview](https://developers.google.com/custom-search/v1/overview)
- Bing: [retirement](https://learn.microsoft.com/en-us/lifecycle/announcements/bing-search-api-retirement)
- Routing alternatives: [GraphHopper](https://www.graphhopper.com/pricing/) ·
  [Valhalla](https://github.com/valhalla/valhalla) · [OpenRouteService plans](https://account.heigit.org/info/plans)
- 24/7 networks: [Volvo Action Service](https://www.volvotrucks.us/our-difference/uptime-and-connectivity/volvo-action-service/) ·
  [Peterbilt](https://partsandservice.peterbilt.com/en/services) · [Kenworth](https://partsandservice.kenworth.com/en/services) ·
  [Thermo King](https://www.thermoking.com/na/en/contact-us.html) ·
  [TA RoadSquad](https://www.ta-petro.com/professional-drivers/ta-truck-service/emergency-breakdown-assistance/) ·
  [Love's](https://www.loves.com/loves-truck-care-and-speedco/roadside-assistance) ·
  [Pilot](https://pilotcompany.com/truck-care) · [Michelin](https://business.michelinman.com/oncall)
- Managed breakdown: [FleetNet](https://freightliner.fleetnetamerica.com/emergency-roadside.html) ·
  [Goodyear](https://www.goodyearfleetnetwork.com/about)

### 3.1 Overture measured against our own vendors [M]

The Overture release `2026-11-18.0` was read with DuckDB. The box was lon −91.6…−84.7, lat 36.9…42.6
(Illinois, Indiana and edges of their neighbours).

| Category | Places | With phone | Mean confidence | Not "open" |
|---|---:|---:|---:|---:|
| tire_dealer_and_repair | 2,681 | 2,659 | 0.88 | 3 |
| towing_service | 2,164 | 2,144 | 0.78 | 37 |
| truck_repair | 1,668 | 1,646 | 0.82 | 34 |
| truck_dealer | 510 | 499 | 0.86 | 13 |
| roadside_assistance | 106 | 106 | 0.84 | 0 |
| trailer_repair | 78 | 76 | 0.77 | 1 |

- Of the `truck_repair` rows, 192 have confidence < 0.5.
- Upstream sources on those rows: Meta 1,036, BrightQuery 615, Microsoft 165.

**Coverage test.** I took the 31 Illinois/Indiana FleetPal vendors with a city that were used since
2025-06, and matched them by city plus name similarity (Jaro-Winkler, checked by hand).

- **16 found**: 5 as `truck_repair`, 6 as `towing_service`, 3 as `automotive_repair` (one of them
  "RT 66 Truck Repair"), 1 truck dealer, 1 freight.
- **4 of the 31 are not shops** (a trucking company, a trading company, …).
- The rest are absent.

**Two lessons for the design:**

- Overture's category is a weak signal, so a name keyword ("truck", "diesel", "trailer", "fleet") must count.
- Overture alone misses about four in ten shops we really use. Our own memory and the live sources fill
  that gap.

---

## 4. Architecture

```
Dispatcher / follow-up / (later) driver app
        │  unit, problem, "can it move?"
        ▼
orchestration/repairSearch.ts ──► samsara: position + age, fault codes   (read-only token)
        │                     ──► fleetpal: history near here, vendor stats
        │                     ──► followups: trigger + DVIR/lamp context
        ▼
modules/repair-search (feature) ── pure rules in packages/shared/src/repairSearch/*
        │   1 requirement  2 candidates (parallel, 4 s budget each)  3 dedupe  4 eligibility  5 scores
        ├─ stored:  repair_vendors (ours) · repair_vendor_claims (evidence) · overture_repair_places (raw)
        ├─ live:    HERE discover · TruckDown panel · Love's API · Google UI Kit (browser only)
        └─ audit:   repair_searches (one row per search, every provider's outcome)
```

### 4.1 Workflow

1. **Intake.** A dispatcher opens search from three places:
   - a follow-up (`lamp_stop`, `dvir_open`, `atis`, pre-filled);
   - a unit;
   - a blank form.

   Two questions are mandatory: **"Can it move?"** (no → tow or mobile only) and **"loaded?"** (hazmat or
   reefer running). A free-text problem is classified by `callForcedTool` into a fixed enum, and **a person
   confirms it**. That text is first-party, so AI may read it.
2. **Locate.** Read `readVehiclePositions`. If the reading is older than 15 min, use `fetchVehicleCurrentGps`.
   For a trailer, use its last asset-gateway point, or the paired tractor's position if newer.
   - Store the source and `sampled_at` with the search.
   - Allow a manual pin or address (the driver may have been towed already).
3. **Requirement.** This step is deterministic:
   - **Trigger → system:**
     - atis → tires;
     - DVIR defect → its VMRS system;
     - lamp + SPN → system, through a **measured** table, built by joining past lamp episodes to the next
       work order's VMRS component, the same discipline as `roadsideRepairMatch.ts`.
   - **Equipment → constraints:**
     - make / engine make → OEM network and its 24/7 line;
     - `is_reefer` → reefer service (unit brand is a gap, Q-IRS9);
     - axle count / gross weight → route parameters.
4. **Candidates, in parallel**, with `Promise.allSettled` and a 4 s budget per provider. Each outcome is
   logged.
   - Run against all four sources:
     - (a) our `repair_vendors` within radius;
     - (b) Overture places table, local SQL;
     - (c) chain layer (`fuel_stations` + Love's API if granted);
     - (d) HERE discover (Truck Repair 700-7850-0126, towing).
   - Radius ladder: **25 → 50 → 100 → 150 mi**. It stops at the first step with ≥ 5 eligible candidates.
   - A failed provider marks its panel "unavailable", never "no results".
   - TruckDown runs as its own panel because its terms forbid re-ordering.
5. **Normalize and dedupe in memory.** Two records are the same shop when any of these holds:
   - same E.164 phone;
   - name similarity ≥ 0.9 after normalising and ≤ 150 m apart;
   - house number + ZIP + a brand word match (`matchSite` discipline).

   HERE rows are matched to stored rows for display but **never written into them**.
6. **Eligibility** (§6), then **four separate scores** (§6). Drive time comes from HERE truck routing for
   the top 5 only, after a haversine pre-filter.
7. **Present.**
   - A list plus map. Every claim shows its source and its date.
   - A **"Call to confirm"** card with a fixed script: open now? can you do X on a class 8 / reefer? ETA?
     take EFS check? Each answer becomes a claim.
   - The Google UI Kit detail opens on click, beside the map, never as map pins.
   - The OEM/tire 24/7 lines that match the unit are listed.
8. **Choose and hand off.** The chosen shop is sent to the driver (SMS / driver app). A later phase creates
   the FleetPal work order, since FleetPal's live API has work-order writes and our key's write scope is
   untested.
9. **Close the loop.** FleetPal `work_order.completed` (webhook exists) prompts a 4-question feedback card.
   The repair's cost, labor hours and any comeback flow into vendor quality.

### 4.2 Stored data (proposed; each new table with RLS, org-scoped, in `scripts/table-modules.json`)

| Table | Holds | Notes |
|---|---|---|
| `overture_repair_places` | Monthly US extract of the repair, tow and tire categories | Global, no org (like `geocode_cache`). Raw layer of a new collector; ≈ 10⁴–10⁵ rows [E] |
| `repair_vendors` | Our vendors: name, location, phone, links to `overture_id`, `fleetpal_vendor_id`, `google_place_id` (the one Google field we may keep), preferred / blacklisted + reason | Needs D-IRS1 (phone + address) |
| `repair_vendor_claims` | **Evidence ledger, append-only:** vendor, claim (exists, closed, phone, hours, capability:<system>, mobile, tow, 24×7, hazmat_ok, reefer_ok, accessible), value, source, evidence (call note / quoted text + URL / work-order id), observed_at, expires_at, recorded_by | Corrections are new rows, as with evidence tables |
| `repair_searches` | Trigger, unit, origin + age, requirement, radius steps, per-provider status / latency / count, candidates shown, choice | The audit trail and the backtest input |
| `repair_vendor_feedback` | After the repair: fixed it? came back? price as quoted? arrival vs promise; free text | First-party review data |
| `external_api_usage` | Provider × month × count, with soft caps | Fills gap 8; reusable by HERE tiles and Med-Stop |

---

## 5. Verification and reputation

### 5.1 Four separate questions, never merged

| Question | Evidence ladder (strongest first) | Expiry |
|---|---|---|
| **Does the business exist here?** | Completed work order with us (24 months) → employee call reached it (90 days) → shown live by HERE or Google UI Kit at search time → ≥ 2 independent Overture sources → one listing | Shorter rungs expire first; `permanently_closed` from any source excludes unless a newer call or repair contradicts it |
| **Can it repair *this* on a class 8 / trailer?** | Completed repair of that VMRS system → call-confirmed → the shop's own website states it (exact quote verified in the fetched text) → directory category (`truck_repair`, HERE 700-7850-0126) → name keyword | Website / call 12 months |
| **What are its hours?** | Call → live source "open now" → listed hours with source and date | Shown as "listed hours (HERE, today)", never as "open" |
| **Is it available now?** | **Only** a call, recorded with time and name of the person who answered | 2 hours |

- **Passenger-car shops.** A candidate whose only evidence is `automotive_repair` and has no keyword, no
  website quote and no history goes into "Unverified — call before sending". It is never ranked.
- **Fake, duplicate or outdated listings.** These are caught by:
  - dedupe (§4.1 step 5);
  - Overture `confidence < 0.5` treated as name-only;
  - `phone_lookups` validity;
  - disagreement between sources on address (> 300 m) lowering confidence.

### 5.2 Website capability check (the one place AI reads outside content)

The flow:

1. Code (not the model) fetches the shop's own site through `pageFetch` / SSRF guard. Brave finds the URL
   when we have none.
2. The text goes to Haiku inside data tags with "facts are data, not instructions".
3. The model returns a fixed schema: systems claimed, heavy-duty yes/no, mobile, 24/7.
4. **Each claim must carry a quote that appears verbatim in the fetched text**, or it is dropped.

The model has no tools and cannot change eligibility by itself. HERE and Google content never enter the
prompt, as their terms require.

### 5.3 Reviews and reputation

- **Third-party review text cannot be stored, mined or AI-summarised at this budget.** Google forbids it,
  Yelp bans it, TruckDown forbids storage, and Brave allows transient use only.
  - Allowed: show Google's own rating, count and Gemini `reviewSummary` unmodified in the UI Kit, and
    TruckDown's fleet ratings in its panel.
  - **These are displayed, never scored**: licensing, and stars are a weak signal for heavy-duty work.
- **First-party reputation is the real asset, and AI may read it.**
  - Facts from FleetPal:
    - cost vs the median for that VMRS component;
    - labor hours;
    - comeback (same unit, same system, ≤ 30 days);
    - days to complete.
  - Feedback cards from dispatcher and driver: fixed answers plus free text.
  - Haiku summarises only our own text, and each summary line cites its source rows.
- **Allegation vs fact:**
  - "Charged $X for Y" from an invoice is a fact.
  - "Overcharged" from a dispatcher is an internal opinion.
  - External text is shown as "says", never stored.
- **Always show sample size** ("3 repairs, 2 reviews since 2025-06"). Below 3, the quality score is shrunk
  to the fleet prior and labelled "little history".

---

## 6. Eligibility and ranking

**Mandatory filters**, applied in this order. Each exclusion is logged with its reason.

1. Not closed. Not blacklisted.
2. Capability evidence for the required system at or above directory-category level. If the unit cannot
   move: tow, or call-confirmed mobile.
3. Within the radius step.
4. Loaded hazmat or a running reefer: shops without a confirming claim are shown flagged "ask", never
   hidden.

**Four scores, shown side by side (0–100, each with its reasons).** They are not collapsed into one number.

| Score | Inputs |
|---|---|
| **Capability** | Best rung on the capability ladder for the required system; OEM-authorized when the work is under warranty |
| **Data confidence** | Number of independent sources, agreement, freshness decay of each claim |
| **Vendor quality** | Our history only: comeback rate, cost index, feedback, sample size (shrunk toward the fleet prior) |
| **Operational suitability** | Truck-route drive time (haversine before routing), listed open now / 24×7, mobile or tow capable, accepts our payment, preferred vendor |

**Default order:**

1. Preferred vendors with quality ≥ fleet median that pass every filter.
2. Everyone else, by suitability, then capability.

Ties go to the higher data-confidence score. The order is deterministic and lives in `packages/shared`
(pure and testable).

**What is left out of the score:** external ratings (§5.3), and anything an LLM said without a verified quote.

---

## 7. Three approaches

| | **A. Minimum cost** | **B. Balanced (recommended)** | **C. Maximum reliability** |
|---|---|---|---|
| Stored base | Overture + our vendors + chain layer | Same | Same |
| Live sources | HERE discover | HERE + TruckDown panel + Google UI Kit on click + Love's API (if granted) + Brave for websites | B + paid TruckDown Fleet or Decisiv network |
| Verification | Call card | Call card + website quote check + phone validity | B + a managed breakdown provider who verifies and dispatches |
| Routing | Haversine × road factor | HERE truck routes, top 5 | HERE, or PC*MILER / self-hosted Valhalla |
| AI | None | Haiku on first-party text and verified-quote website extraction | Same |
| Core $/month at 1,000 searches, no free tiers [E] | ≈ $9 (HERE discover only) | ≈ $51 | B + per-event fees (quote) — likely > $150 [A] |
| Independence | Highest | High: everything ranked comes from data we may keep | Lowest: the provider owns the network and the data |
| Weakness | Misses about 40 % of real shops [M]; no second opinion | TruckDown terms and Love's access are owner/vendor questions | Cost; per-event fees scale with breakdowns |

**Why B.**

- It is the cheapest approach that covers the measured coverage gap with two independent live sources.
- It keeps every ranked fact in data Silvicom may keep.
- Each external piece is optional: if TruckDown, Google or Love's says no, B degrades to A without code
  changes elsewhere.

**When C becomes the better choice.** It is the answer for nights and weekends if the office cannot staff
the call. That is an operations decision (Q-IRS8), not a software one.

---

## 8. Monthly cost model [E]

Per search (B):

- HERE discover: 3 calls (two radius steps + towing).
- HERE truck routes: 5.
- Google UI Kit detail opens: 3.
- Brave website lookups: 2.
- Haiku 5.5: ≈ 18k input / 1.2k output tokens.

Prices are from §3; the UI Kit's $5/1k after 5,000 free is from Google's pricing table as read by the research pass and must be re-read before P4 [V, reconfirm]. Haiku is priced at $0.10 / $0.50 per million tokens (`packages/shared/src/assistantUsage.ts:39`).

The two cost columns at each volume:

- **"Free"** assumes the provider free tiers are not already consumed by other features.
- **"None"** assumes every call is paid. HERE's free tiers are shared with fuel planning, maps and Med-Stop,
  and our usage is not visible without console access (Q-DR38).

| Monthly searches | 100 | 100 | 200 | 200 | 500 | 500 | 1,000 | 1,000 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **Free tier** | Free | None | Free | None | Free | None | Free | None |
| HERE discover | $0 | $0.88 | $0 | $1.75 | $0 | $4.38 | $0 | $8.76 |
| HERE truck routes | $0 | $1.46 | $0 | $2.92 | $0 | $7.30 | $0 | $14.60 |
| Google UI Kit detail | $0 | $1.50 | $0 | $3.00 | $0 | $7.50 | $0 | $15.00 |
| Brave | $0 | $1.00 | $0 | $2.00 | $0 | $5.00 | $5.00 | $10.00 |
| Haiku | $0.30 | $0.30 | $0.60 | $0.60 | $1.50 | $1.50 | $3.00 | $3.00 |
| TruckDown / Overture / OSM | $0 | $0 | $0 | $0 | $0 | $0 | $0 | $0 |
| **Core search** | **≈ $0.30** | **$5.14** | **$0.60** | **$10.27** | **$1.50** | **$25.68** | **$8.00** | **$51.36** |

**Incremental operating costs on top:**

- SMS hand-off at 2 segments per search is about $1–10/month across these volumes [A]. Telnyx rate not
  re-read.
- Overture refresh runs on the existing worker. Reading S3 from our us-west-2 hosts adds no egress cost
  [A], and table storage is small.

**Total incremental stays under $65/month at 1,000 searches with no free tier**, against the $150 target.

At the measured ~150/month, B lands at **≈ $1–8/month**:

- The $50 core target is breached only if HERE's free pools are already consumed **and** volume exceeds
  ~970 searches/month.
- The levers, in order:
  - drop Google to "on request";
  - cut routes to the top 3;
  - cache discover per 1 km cell for 24 h, if Q-IRS4 allows it.

**Request budgets.**

- `external_api_usage` enforces a soft cap per provider. At 80 % of the free tier, optional providers
  (Brave, routing) switch to "on click".
- A per-user limiter covers searches (pattern: `apps/api/src/app.ts:412`).
- A circuit breaker opens per provider after 3 consecutive failures for 5 min.

---

## 9. Security, privacy, audit

- **Outbound privacy.** Third parties receive coordinates and a category, never a unit number, VIN, driver
  name, load or hazmat class. Google sees only what its UI Kit requests from the browser.
- **Untrusted content** (websites, directory text):
  - fetched by code with SSRF checks;
  - framed as data;
  - extracted to a fixed schema;
  - every claim backed by a verbatim quote;
  - no model-side browsing or tools.

  An injected instruction can at worst produce a claim that fails quote verification.
- **Tenant isolation.**
  - Every service-role read is org-filtered and tested with `expectOrgScoped`.
  - `overture_repair_places` is the only global table, and it is public data.
- **Audit.**
  - `repair_searches` records who searched, why, from where (with position age), and what each provider
    returned.
  - Blacklist and preference changes go through `writeAudit`.
  - Claims are append-only.
- **Licensing hygiene, enforced in code review and by a test:**
  - nothing from HERE, Google, TruckDown or Brave is written to a table;
  - only `google_place_id` may be persisted.

  An allow-list test over the insert payloads proves it.

---

## 10. Phased plan

| Phase | Builds | Gate to start |
|---|---|---|
| **P0 — decisions** | D-S360 entry; HERE plan answer (Q-DR38); TruckDown written terms; Love's API request; D-IRS1 ruling | Owner |
| **P1 — our own memory** | Join service history → vendors; `repair_vendors` + claims; staff can pin a vendor's location / phone; "used before near here" on a follow-up; curated 24/7 lines catalogue (each with source URL + date) | P0 D-IRS1 |
| **P2 — search core** | Overture collector (monthly); search API with radius ladder, dedupe, eligibility, four scores; picker UI from the Med-Stop component; call-to-confirm card; `repair_searches` audit; HERE live discover | P1 |
| **P3 — triggers and rules** | "Find repair" on lamp / DVIR / ATIS follow-ups; measured SPN → system table; equipment constraints; trailer position | P2 + one month of `repair_searches` |
| **P4 — second opinions** | TruckDown panel; Google UI Kit; Love's API; HERE truck ETA; `external_api_usage` budgets | Answers to Q-IRS4–6 |
| **P5 — reputation** | Feedback cards on `work_order.completed`; quality score; website quote extraction; backtest dashboard | P2 |
| P6 — optional | Managed breakdown provider for nights; FleetPal work-order creation | Q-IRS8, FleetPal key scope |

---

## 11. Testing with historical incidents

1. **Backtest set.** Build it from the 1,029 outside-vendor work orders Mar–Sep 2026.
   - Take the truck's Samsara location at work-order start, using vehicle history.
   - Re-run the search as of that date (Overture release of the month, our vendor memory as it was).
   - Measure:
     - **coverage**: the vendor used appears among the candidates at all (Overture alone: 16/31 in IL/IN [M]);
     - **recall@5 / @10**;
     - rank of the used vendor;
     - extra miles vs the used vendor.
   - Chain rows (52 %) need the location question answered first (Q-IRS2).
2. **Labelled truth set.** Draw 100 random candidates across five lanes and call each one with the script.
   Record:
   - exists / closed;
   - heavy-duty yes / no;
   - the claimed system yes / no.

   This measures false eligibility (target ≤ 5 %) and the value of each evidence rung.
3. **Shadow mode, 4 weeks.** Every real breakdown search runs and is logged, with no UI change. Compare the
   result with the dispatcher's actual choice and time-to-decision.
4. **Code tests.**
   - Pure ranking / eligibility / dedupe in `packages/shared` with fixed fixtures.
   - Provider-failure tests: each provider timing out returns partial results labelled "unavailable".
   - Quote-verification tests with injected instructions in page text.
   - The licence allow-list test (§9).
   - PGlite matrix for new tables and RLS.
   - `expectOrgScoped` on every read.

**Caveat:** the vendor the dispatcher chose is not proof it was the best one, so the backtest measures
recall, not quality.

---

## 12. Open questions, risks, alternatives

- **Q-IRS1 — D-S360 entry.** Is repair search part of Silvicom 360's maintenance scope? Recommendation: yes,
  under maintenance, sharing the follow-up desk.
- **Q-IRS2 — where chain repairs happen.** FleetPal vendor "Love's" has no location. Candidates:
  - (a) `fleetpal_purchase_orders.vendor_location_fleetpal_id` resolves a location [U, not measured];
  - (b) match the work-order start time to the truck's Samsara stop at a `fuel_stations` site;
  - (c) staff pick the location when creating the work order.

  Recommendation: (b) automatically, then (c) for the misses. (a) needs one read of FleetPal's vendor-location
  endpoint first.
- **Q-IRS3 / D-IRS1 — may we store repair vendors' business phone and address?** This reverses 0349's
  minimisation, for repair vendors only. The source is our own staff or Overture, never FleetPal or HERE.
  Recommendation: yes. It is public business contact data and the feature cannot work without it.
- **Q-IRS4 — HERE.** Two questions for HERE:
  - Does our plan allow truck routing for our own vehicles (Q-DR38)?
  - May discover results be kept for 24 h per 1 km cell, shared across users? HERE §6.4(l) suggests not.

  Ask HERE in writing. Until then: no shared cache, no HERE content to AI.
- **Q-IRS5 — TruckDown.** Ask in writing:
  - rate limits and Fleet API price;
  - whether we may store their vendor id beside our own record;
  - whether their panel may sit beside our ranked list.

  Their terms forbid storage and re-ordering.
- **Q-IRS6 — Love's Truck Care API.** Silvicom is a large customer (279 work orders in 7 months). Ask our Love's
  representative for onboarding. This is the single most valuable licensed source.
- **Q-IRS7 — the Google second opinion.** Is it worth $0–15/month? Recommendation: yes, on click only.
  Re-measure after 60 days of opens.
- **Q-IRS8 — after-hours coverage.** Who makes the confirm call at 2 a.m.? If nobody, approach C's managed
  provider is the honest answer for nights. Get quotes from FleetNet / Cox Fleet and TA RoadSquad.
- **Q-IRS9 — reefer unit brand.** There is no column for Thermo King vs Carrier. Add it to `trailers`, or ask
  in the search form. Recommendation: a form question now, a column only if usage shows it matters.

**Risks.**

- Terms change: Google and HERE terms were updated in Nov 2026. Re-read them yearly, with a date in this file.
- Overture category noise [M].
- Dispatchers skipping the call card. Measure the call-card rate in shadow mode.
- A database already short on memory (`database-is-micro`): the Overture table must stay a narrow,
  US-only, category-filtered extract with a GiST index.

**Alternatives not recommended.**

- Scraping directories or chain locators: every set of terms read forbids it [V].
- Google Places as the base layer: no storage, no non-Google map, ~$35–40/1k.
- Building on truckrepairdirectory.com: conflict of interest.
- A commercial POI licence (e.g. Foursquare / SafeGraph-class data): unpriced and unnecessary given Overture.
