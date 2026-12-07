# Sidebar redesign

Owner's request, 2026-11-01: *"analyze our sidebar and give me a proposal how we can design this
sidebar to be more UI/UX better, more modern and easier to use"*. The proposal went back the same
day; the owner said *"proceed as suggested and recommended"*, with one change: **Recruitment stays
its own section** — *"it has one item now but I am planning to add more items there"*.

## 1. What was measured (origin/main e18a545, 2026-11-01)

- An admin with every module sees **36 links in 8 labelled sections** plus Dashboard / Ask AI /
  Chat. Every section started **open** (phase 6 made them collapsible; the default stayed open).
- Rows were 40 px plus section headers: about **2,000 px of sidebar against ~800 px of window**,
  so an admin saw less than half of it at once.
- The only way to anywhere was scrolling. DESIGN-REFRESH-2026-09 D-DR16 split the comps' ⌘K bar
  off as "a feature, not a style" and it was never built. About twenty Settings screens (EFS, Card
  control, Audit log…) were reachable only through the Settings directory.
- Placement that did not match the content: **Alerts** (`/anomalies`, "fuel-card fills that look
  wrong") and **Idling** sat under Safety; their routes live in `routes/fuel.ts`.
- Names that collide: Messages (driver inbox) beside Chat (office chat); Invoices (customer billing)
  beside Pilot invoices (fuel). Mixed capitalisation ("Fuel Log", "Truck Stops" beside "Pilot
  invoices", "Fuel problems").
- The collapse control was in the top bar, on the far side of the page from the sidebar.
- `AppShell.vue` drew the list **three times** (drawer, expanded, rail), at 494 lines.
- Settings appeared twice, 40 px apart (the Admin group and the account menu).

## 2. Decisions

**D-SB1 — "Go to a page" with ⌘K / Ctrl K, and a "Search pages" field at the top of the sidebar.**
Lists the caller's sidebar plus the Settings screens their Settings page shows
(`visibleSettingsScreens`, moved out of `SettingsPage.vue` so both read one function). No list of
its own, so it cannot offer a page the guard refuses. Page names only — records are Q-SB1.
`lib/commandPalette.ts`, `layouts/sidebar/CommandPalette.vue` (headless UI Combobox in a Dialog).

**D-SB2 — Pinned (up to 6) and Recent (last 3) at the top.** Per device in `localStorage`
(`fg.sidebar-pinned`, `fg.sidebar-recent`), stored as surface KEYS and resolved against the live
sidebar every render, so a pin can never outlive a permission. A seventh pin is refused, not
evicted; the control says so. `lib/sidebarShortcuts.ts`, `composables/useSidebarShortcuts.ts`.

**D-SB3 — Sections start closed, except the one holding the current page.** Explicit answers per
group KEY in `fg.sidebar-sections` (the phase-6 key held labels and meant the opposite, so it is no
longer read). Arriving in a section you had closed reopens it; closing the one you stand in is
allowed. `composables/useSidebarSections.ts`.

**D-SB4 — Group order and the footer.** Order is Dispatch · Fuel · Safety · Recruitment · Fleet ·
Maintenance · Finance (by daily use), then **Admin as a `footer` group**: Settings and Users are
drawn in the fixed footer above the account and never scroll away. The account menu's own Settings
link is removed (it was the second door to the same place). `SurfaceGroup.footer`.

**D-SB5 — Fuel alerts and Idling move to Fuel; twelve labels renamed.** Keys and gates unchanged:
where an item sits is navigation, where it is gated is not. A safety-only role therefore sees a
Fuel section holding just these two — the honest place, and the same trade the Odometer entry made
on 2026-10-03. Renames: Cards → Fuel cards, Alerts → Fuel alerts, Messages → Driver messages,
Invoices → Customer invoices, Odometer → Odometer mismatches (its page title), and sentence case for
Fuel log, Fuel costs, Fuel planning, Truck stops, Driver performance, Drug & alcohol, Driver
qualification. Route titles moved with them, and a new test ("every sidebar entry's route has the
entry's label as its title") keeps the two copies equal — it found three pre-existing mismatches.
**Recruitment keeps its own section** (owner, above). "Trucks & trailers" under Maintenance keeps
its name (it came from the owner's maintenance redesign).

**D-SB6 — One sidebar component, and the desk density.** `layouts/sidebar/AppSidebar.vue` renders
the drawer, the open sidebar and the rail; `SidebarNavItem.vue` is the one row. The collapse control
moved into the sidebar header (the rail's logo turns into it on hover/focus). Rows are 36 px at a
desk and 44 px on touch (`usePhoneFirst`'s `touch`, and always in the phone drawer). Section headers
wear the section's icon, the one the rail already shows. `AppShell.vue` 494 → ~360 lines.

**D-SB7 — Ask AI moves from ⌘K to ⌘J.** Ask AI took ⌘K in AUDIT W6 because "no command palette
exists for it to collide with". The browser pass found both opening at once on one keypress. ⌘K is
the go-to-page key in nearly every product people already use, so the palette keeps it, and the
assistant moved to ⌘J, a key AI assistants elsewhere commonly use. Its button label and tooltip say ⌘J.

**D-SB8 — ⌘K also finds trucks, trailers, drivers and loads (Q-SB1).** Type two characters or more
and, under the matching pages, up to five of each kind arrive: trucks by unit number, plate or VIN;
trailers by unit number or plate; drivers by name or employee id (the employed roster, as the
Drivers page lists it, so an applicant is found in Recruitment); loads by number, newest first.
Enter opens the record's own page.

- **No new permission story.** A kind is searched only when its LIST page is in the caller's palette
  (the sidebar's answer, which knows the org's modules — an org without Dispatch has no Loads and its
  API would refuse them) AND its DETAIL page opens (`useOpens`, the guard's own function). Both are
  read, neither restated. `lib/recordSearch.ts`.
- **The rows come back through the reads the list pages already make.** Trucks, trailers and drivers
  from PostgREST under RLS, the way Vehicles, Trailers and Drivers read them. Loads only ever go
  through `/api/dispatch/*` (D49), so they get `GET /api/dispatch/loads/search?q=` behind the Loads
  list's own gate, org-filtered on the server because the service role bypasses RLS
  (`dispatchLoads/search.ts`). No migration: an `ilike` over one org's few hundred units and a
  `limit 5` needs no index yet.
- **The term is cut to what records are made of** (letters, digits, space, `- . ' #`), so neither a
  LIKE wildcard nor PostgREST's `.or()` syntax can ride in on it (`recordSearchTerm`, shared).
- Pages answer at once and stay on top; records arrive ~200 ms later underneath, so the row being
  arrowed to never moves. A kind whose read fails says so by name ("Couldn't search loads just now")
  and the others still answer. The sidebar button now reads "Search".
- Each result wears its list page's icon and name ("Vehicles", "Loads") rather than a new word for a
  truck while Q-SB4 is open.

**D-SB9 — Section titles stop reading as rows; page names get easier to find (2026-11-30).** The owner:
"section titles are all caps and that is ok, they have icons and that is ok, but they are the same size
as menu items… all items look a little small and not easy to see when searching", with Finder's sidebar
as the reference. Measured on origin/main 68a5278: titles were 12 px caps in `--ink-tertiary` with a
16 px icon; page names 14 px in `--ink-secondary` with a 20 px icon — and those two inks are 51.5 % and
47.8 % lightness, which nobody can tell apart. A title also sat only 4 px below the row above it, so
nothing grouped the list. Finder separates the two by doing the opposite on every axis: titles small,
grey and iconless with air above; rows in full ink with blue icons. What shipped, keeping caps and icons:
- **Titles:** 11 px (`text-2xs`) semibold caps at 0.08em tracking, a 14 px icon that stays grey, 16 px
  above each section. Pinned, Recent and the rail flyout's heading share the one `.sidebar-caps` rule.
- **Rows:** page names in full `--ink` at 15 px — a new eighth type size, `text-nav`, for this job only
  (token source `packages/tokens/src/theme.json`, gate `check-design-tokens.mjs`, `apps/web/CLAUDE.md`).
- **Blue page icons:** `--sidebar-icon`, an azure near Finder's (#0d7dd4 light, #5cabf2 dark; 4.1:1 and
  7.2:1 non-text contrast on the sidebar). The info ramp was tried first and rendered teal (hue 208)
  beside the lavender selected row. Every page icon wears it: open sidebar, Pinned, Recent, the rail and
  its flyout. The active row's edge marker moved from brand purple to the same blue so the sidebar has
  one accent; count badges keep the brand's soft purple. Forced-colours mode hands the icons back to the
  system palette.
Row heights are unchanged (36 px desk, 48 px touch).

**D-SB10 — A found record lists every page it can be opened on, exact match first (2026-12-06).** The
owner: "it is not really precise — we have multiple pages where we have some items like truck number,
and it is showing only Vehicles page when I type 848". Measured on origin/main c75122e: a record could
go to ONE place, its detail page; about 25 screens show a unit number, and only the ones with an exact
URL filter can be opened on one truck. Two further faults made the answer imprecise: the reads ordered
unit numbers as TEXT and kept five, so "1848" listed before "848" and a sixth-place "848" was cut; and
"848 truck" was searched for literally and found nothing. What shipped:
- **Places** (`apps/web/src/lib/recordPlaces.ts`). Under the record typed exactly — or the only record
  found — the palette lists the pages it is on, each opened narrowed to that record: a truck → On the
  map, Dispatch board, Loads, Maintenance (its shop file), Fuel log, Fuel costs, Fuel problems, Fuel
  alerts, Fuel cards; a trailer → Maintenance; a driver → Loads. Every link is built by the page's own
  link contract (`fuelLogToQuery`, `loadsToQuery` …, the ones Ask AI's `open_view` uses), so the key and
  whether it holds a unit number or an id are the page's answer. The board's and the live map's `?truck=`
  had no contract and was spelled by hand in five places; `dispatchBoardLinkContract.ts` is now the one
  spelling, read by the board, the map, the Dashboard's tab catalogue and every link into them.
- **Who sees a place** is the two questions records already ask (D-SB8): its page (or a detail page's
  parent list) is in the caller's palette — the sidebar's answer, modules included — and the guard
  opens the link; a place on a page TAB also passes that tab's gate (`DASHBOARD_TABS`), so a role
  without Dispatch gets no live map. Nothing restates a permission.
- **Only pages that narrow to exactly that record.** Pages whose only door is a free-text search box —
  Follow-ups, Idling, Tolls, the inspection lists — are left out: `?search=848` there also finds 1848,
  the imprecision reported. See Q-SB5 (the follow-up desks and Idling have since gained one).
- **Ranking.** Trucks, trailers and drivers fetch 25 rows and rank them — the name exactly, then names
  starting with the term, then names whose words start with the term's words, then anything else (a
  plate, a VIN, an employee id) — and keep five per kind; kinds are then merged by rank. Loads cannot be
  fetched wide (years of them), so `searchLoads` asks for the number whole in a second read and puts it
  first. Both rules in `recordSearchContract.ts` (`recordMatchRank`, `RECORD_SEARCH_FETCH`).
- **The kind word.** "848 truck", "truck 848", "driver ana", "loads 5512": a kind noun as the first or
  last word chooses the kind and is not searched for (`splitKindWord`). "Ana Truckee" is a name.
- `fuelCostsToQuery`'s window became optional: no window opens the page's own default, on the carrier's
  clock. Ask AI still always passes one.

## 3. Open questions

- **Q-SB1 — Search records, not just pages?** Typing a unit number, a driver name or a load number
  and landing on it. Recommendation was trucks, trailers, drivers and loads first, behind the same
  palette. **Answered 2026-11-01 — owner: "proceed with what's left to build". Built as D-SB8.**
- **Q-SB2 — Should pins follow a person between devices?** Today they are per device, like the
  colour scheme. Moving them server-side needs a table, an RLS policy and a retention answer.
  Recommendation: wait until somebody asks.
  **Ruled 2026-11-01 — owner: "proceed as recommended". Pins stay per device until somebody asks.**
- **Q-SB3 — Fuel alerts and Fuel problems overlap.** Both hold card fraud since F02–F04 chunk 8c4.
  Now that they sit side by side in Fuel the overlap is visible. Recommendation: a product decision
  on whether Fuel alerts folds into Fuel problems; not a sidebar change.
  **Ruled 2026-11-01 — owner: "keep them as 2 pages as recommended".** They stay two pages side by
  side in Fuel. Folding them would decide who sees card-fraud cases — Fuel problems is gated by
  `fuel`, Fuel alerts by `safety` (key `safety.alerts`, held in per-person grants) — so any future
  merge starts as its own plan with that permission answer, not as a sidebar change.
- **Q-SB4 — "Vehicles" or "Trucks"?** Fleet reads Vehicles · Trailers · Drivers. "Trucks" is the
  office's word, but the page's own text says vehicles throughout. Left as Vehicles.
  **Ruled 2026-11-01 — owner: "proceed as recommended". Stays "Vehicles".**

- **Q-SB5 — Give the search-box-only pages an exact record filter, so they become places?** Follow-ups
  (safety and shop), Idling, Tolls, Annual and Roadside inspections, Open work orders and defects show a
  unit number but can only be opened with `?search=`, which is a contains match. Each needs a filter that
  selects one truck by id (or unit number matched whole), read through a link contract, and then one
  line in `RECORD_PLACES`. Roughly half a day per page. Recommendation: Safety follow-ups, Idling (Trucks
  tab), Open work orders and Tolls first — the pages a truck's day most often sends someone to — then the
  rest. Driver pages (Driver performance, Drug & alcohol, Training) the same way for drivers.
  **Ruled 2026-12-06 — owner: "proceed as proposed".** Built for the follow-up desks and Idling; two of
  the four were dropped on a closer look, not deferred:
  - **Follow-ups** is one page serving three desks (D-ORC41), so one Trucks filter (`?trucks=<vehicle
    ids>`, matched on `FollowUpLine.truck.id`) made three places: Route follow-ups, Follow-ups (shop) and
    Safety follow-ups, each kept or dropped by its own section. The link opens All open, not Today, so a
    line set aside still shows (`followUpsLinkContract.ts`).
  - **Idling**: a Trucks filter on the Trucks tab (`?trucks.vehicles=<ids>`, the tab's scope spelled whole
    in `IDLING_QUERY_KEYS.truckIds`); the link opens that tab on the page's default window.
  - **Open work orders — not a place.** The truck's shop file (the "Maintenance" place) already lists its
    open orders, matched to the roster row by the reconciliation (F5) where the list matches unit-number
    text; a filtered list would be the same orders a second time.
  - **Tolls — not a place.** The page holds providers' statements and the tag register, not a truck's
    tolls; the truck's own page already shows its tags. A truck's tolls have no page to open.
  **Second batch, ruled 2026-12-07 — owner: "proceed as proposed".** The rest, each looked at the same way:
  - **Roadside inspections — a place for trucks and trailers.** The list now carries each inspected unit's
    roster id, the truck or trailer 0458 tied it to (`vehicle_id`/`trailer_id`, never read until now), and
    the page gained a Units filter on those ids (`?units=`); the link opens All, the unit's whole record. A
    safety reader without the shop has no shop file, so this is their only door to a unit's inspections.
    Not for drivers: an inspection's driver carries a name and whose word it is, no driver id.
  - **Driver performance, Drug & alcohol, Training — places for drivers**, each with a Drivers (People)
    filter on driver id. Drug & alcohol opens its Results tab, a §382.401 testing record, so the place is
    offered only to the roles `canReadTestingRecords` admits — the rule the API already sends that tab by.
    Its Reason filter moved into the Filters popover so four stay inline (contract §5.5).
  - **Open defects and Annual inspections — not places**, for Open work orders' reason: the unit's shop file
    shows its open defects (Repairs) and its annual inspection (Inspections) under the same grant.
  Q-SB5 is closed: every page that shows a truck, trailer or driver is either a place or covered by one.

## 4. Progress log

- **2026-11-01** — Built D-SB1..D-SB6 on `claude/sidebar-redesign`. The 26 moved nav snapshots
  were verified by script (every snapshot parsed old/new into path → group, label): no role gained
  or lost a page in any of the 32; the only group changes are `/anomalies` and `/idling`; the only
  label changes are the twelve above.
- **2026-11-01, browser pass** (built app, dev-bypass admin, light/dark, 1440 and 390 wide, the rail
  and its flyout, the phone drawer, pin → navigate → Pinned + Recent, ⌘K "card" → Enter opened Card
  control). Found the ⌘K collision (D-SB7), fixed. The Card control page drew its error state in the
  pass because the stub answered `[]` where the page reads `data.settings`: the fixture, not this
  branch, which does not touch that page.
- **2026-11-01, D-SB8** — Built on `claude/palette-record-search` after the owner's "proceed with
  what's left to build". Q-SB2 (pins across devices) stays "wait until somebody asks"; Q-SB3 and Q-SB4
  are product decisions, not builds. Browser pass (built app, dev-bypass admin, light/dark, stubbed
  reads): "1042" listed a truck, a driver and a load under no pages; Enter opened `/drivers/d1`; with
  the load search answering 500 the other kinds still listed and the palette said "Couldn't search
  loads just now"; with no Dispatch module the placeholder dropped "load" and no load request was made.
- **2026-11-30, D-SB9** — Built on `claude/sidebar-legibility` after the owner's "proceed and make updates as
  proposed" (option (a): blue icons and a blue active marker).
- **2026-12-06, D-SB10** — Built on `claude/search-everywhere` after the owner's "lets build this
  improvements in Global search". Browser pass (built app, dev-bypass admin, every module on, stubbed
  reads returning trucks 1848, 8480 and 848 in that order; 1440 wide light and dark, 390 wide): "848"
  listed truck 848 first, then 8480, then 1848; nine places under 848 only; two ↓ and Enter opened
  `/?tab=dispatch&truck=848`; "848 truck" gave the same answer and read only the vehicles table. Found
  "On the map" with an empty right-hand column — it now names the Dashboard tab it opens on, "Dispatch",
  from the tab catalogue. No page errors. Q-SB5 (the search-box-only pages) is open.
- **2026-12-06, Q-SB5 first batch** — Built on `claude/search-places-batch1` after the owner's "proceed as
  proposed": a found truck now also lists Route follow-ups, Follow-ups, Safety follow-ups and Idling,
  each opened on that truck's id. Open work orders and Tolls were dropped (Q-SB5 says why).
- **2026-12-07, Q-SB5 second batch** — Built on `claude/search-places-batch2` after the owner's "proceed as
  proposed": Roadside inspections for trucks and trailers; Driver performance, Drug & alcohol (testing-record
  roles only) and Training for drivers. Open defects and Annual inspections dropped (Q-SB5 says why).
