# Small screens: record cards, dashboard cards, Operations

**Status:** owner approved the direction 2026-11-14 ("I like your solutions… do it properly, without
any assumptions, update the proper components"). Build in progress — see §8.
**Pictures:** `prototypes/small-screens-2026-11-14/` (`mockups.html`, and `A-record-card.png`,
`B-charts.png`, `C-operations.png`). They are the approved DIRECTION; where a measured fact below
disagrees with a picture, the fact wins and §3 says so.

## 1. The ask

The owner, 2026-11-14: on phone and mid widths, from the moment tables become cards —

1. cards have no visible, precise form;
2. they look messy and unorganised;
3. some elements leave the screen;
4. some texts and titles are squeezed onto many rows;
5. some buttons are deformed the same way;
6. the graphs on the fuel dashboard tab are squeezed;
7. the Operations tab is badly laid out, on big screens too.

## 2. Measured, 2026-11-14

A read-only pass on staging (`staging-api.360.silvicominc.com`, the staging admin test member):
the three Dashboard tabs at 390 / 768 / 1024 / 1440 px, and 34 list pages at 390 / 700 / 1024 px,
full-page screenshots plus two measurements per page (the document's `scrollWidth`, and every
element whose box leaves the viewport outside a scroller).

| # | Finding | Measurement | Cause, at the call site |
|---|---|---|---|
| M1 | Cards have no edges | Every list is one white slab with hairlines between rows | `DataTableCards.vue` draws `<ul class="divide-y">` inside the workspace's single `AppCard` |
| M2 | The unmarked card carries every column | Drivers: 12 stacked fields, ~385 px a row, under 2 rows a screen. Fuel log: 6 figures in a wrapping row, the sixth alone on a second line; 4 rows a screen | The "full card" branch: numerics in `flex flex-wrap`, text columns in a `grid-cols-[auto_1fr]` whose label column is as wide as the longest label ON THAT CARD, so values start at a different x on every list |
| M3 | Only 25 of 125 table files mark their card facts | `grep 'card: "'` — the shop's files (contract §9 rule 3). The other 100 fall to M2 | §9 holds for phone-first sections only; the office lists were never marked |
| M4 | One page scrolls sideways | Fleet overview at 390 px: document is 541 px wide. None of the 34 list pages does, at any of the three widths | A chart's `table.sr-only` (the accessible data table) is not clipped by its card |
| M5 | Dashboard cards are squeezed at laptop width | 1024 px with the sidebar open leaves ~690 px of content; `fleet.efficiency` (span 4) is ~210 px wide: its subtitle breaks one word a line and its header link prints over its title. `fleet.attention` (span 3) is ~150 px | `TabWidgets.vue` `SPAN_CLASS` collapses spans on VIEWPORT breakpoints (`md:` / `lg:`); the sidebar's 270 px are not in the arithmetic |
| M6 | Chart axes collide | Fleet MPG at 1024: "10/15 10/19 10/26 11/02 11/09" run together; an empty series still draws 240 px of blank grid | Tick count is not bounded by the plot's width; no empty state in the two trend widgets |
| M7 | Card titles wrap beside their own controls | "Where open cases concentrate" takes 3 lines beside its Vehicles/Drivers switch at 390, 768 and 1024 | `ChartCard`'s header is one `flex justify-between` row at every width |
| M8 | Toolbars wrap | Drivers at 390: four filter triggers, two clear buttons, Views and Columns on three lines, then a full-width SORT bar | `FilterBar` stacks its groups below `lg` but each group still wraps; the card view's sort control is a bar of its own |
| M9 | The Ask AI launcher covers content | Over a card title on Operations (768, 1440), over the Fuel-spend split bar (390), over "204 trucks" on Idling (1024) | To verify against `bottomChrome.ts` before touching — it already lifts above bottom bars |
| M10 | Tab strips are cut | Idling at 390: "Truck capability" is clipped with no hint that the strip scrolls | To verify in `AppTabs.vue` |
| M11 | Operations is 37 equal rows | Nine `span: 4` cards, 37 `CountList` rows, 28 of them `0` on staging; cards in a grid row stretch to the tallest (Seats ends 250 px above its own bottom edge); 4,454 px at 390 | Every row is label + caption + figure + door at one weight; the grid row sets the height |
| M12 | KPI tiles break mid-figure at laptop width | Idling at 1024: "49,947.5 engine-" / "on h"; four tiles in a row of ~165 px each, stretched to the tallest's 360 px | Tile grids use viewport breakpoints, the same arithmetic as M5 |

**Not found, and so not planned:** a list page that scrolls sideways; a button whose LABEL wraps
(the automatic count was wrong — it read a 44 px button as two lines of text; the screenshots show
none). What the owner saw as deformed buttons is M8: rows of controls wrapping.

## 3. What already exists, and what that changes

Read before the build, and each one changed the design:

- **Contract §9 "Phone and tablet" (Maintenance M4, 2026-10-28)** already sets the small-screen
  rules: a 48 px touch floor provided once by the shell (`provideTouchTargets`) and read by every
  primitive, a bottom verb bar, one way back, and **rule 3 — the three-fact card**:
  `DataTableColumn.card: "title" | "sentence" | "meta" | "none"`. So the record card is an EXTENSION
  of that marker and that file, not a second card.
- **`DataTableCards.vue` has two branches** — the three-fact card (marked tables) and the full card
  (unmarked). They are two templates of one idea and already drifted once (the full card swallowed
  `row-click` until 2026-11-02). One anatomy with two ways of deriving it replaces both.
- **jsdom has no `matchMedia`**, so every page test in the repo renders the CARD view. A card that
  removes text from the DOM changes what those tests see; the details below stay in the DOM.
- **Tables do not get crushed at laptop width** — they scroll sideways inside their own box, by
  design (`ColumnWidth` rounds up). The picture's caption "the table/card switch follows the list's
  width" is therefore WITHDRAWN: the switch stays where it is (below `md`, or under the touch floor).
  Only the two-up card grid follows the list's own width.
- **The dashboard is a catalogue** (`DASHBOARD_WIDGETS`, per-widget gate, per-user arrangement,
  D-DT5 "a narrower screen collapses SPANS, never restyles a widget", D-FM4/D-FM8/D-FM9). Direction
  C must be expressed as catalogue entries and spans, not as a hand-laid page.
- **FLEET-MANAGER-HOME-PLAN §4 card 2:** "a row whose answer is zero still renders — seeing that
  nothing is late is the point of looking." The Operations picture folds zero rows into "✓ 4 clear".
  That is a recorded ruling against an approved picture: Q-SM1.

## 4. Decisions

- **D-SM1: one card anatomy, drawn by `DataTableCards.vue`.** Top line: identifier, then the row's
  one date or amount (`meta`), its status, its controls, its menu. Under it: the sentence(s). Under
  that: up to three FIGURES in a fixed three-column grid, label over value. Last: a "More details"
  disclosure holding the rest as label/value pairs with a FIXED label column. The three-fact card is
  this anatomy with no figures and no details, so the shop's 25 files render as they do today.
- **D-SM2: the marker grows by three words** — `card: "title" | "sentence" | "meta" | "status" |
  "figure" | "detail" | "none"`. A marked table is drawn from its marks (an unmarked column of a
  marked table stays `none`, as §9 has it). At most three `figure` columns are drawn as figures; a
  fourth is drawn as a detail (pinned by "reads a page's own marks instead of its column order, and
  holds a fourth figure back"), so a page that marks too many loses nothing and breaks nothing.
- **D-SM3: an unmarked table is DERIVED, not left behind.** Title = the first labelled column;
  status = the `STATUS_KEYS` column; label-less columns are controls (F25); figures = the first three
  remaining columns in the page's own order; everything after is a detail. Column order is the only
  statement of importance a page has made, so it is the one read. This lifts all 100 unmarked files
  at once; the busiest are then marked by hand (phase A3), because "first three" is Odometer, Miles
  and Gallons on the Fuel log where the reader wants Amount, Gallons and MPG.
- **D-SM4: details are collapsed and stay in the DOM** (`hidden`, with `aria-expanded` on the
  button). Collapsed because twelve fields a row is M2. In the DOM because find-in-page, the page
  tests and a screen reader's virtual cursor all read it there, and the row count on a phone page is
  20. The disclosure stops its own click, as the menu and the checkbox do, so it never opens the row.
- **D-SM5: a card has an edge when nothing else is drawing one.** Inside a `DataWorkspace`, or as a
  table with its own card, the narrow view drops the outer surface and each row is an `AppCard` on
  the canvas, 8 px apart; everything else the page put in the workspace — the toolbar, a note, a stat
  strip, the bulk bar — is handed a surface by ONE rule (`.workspace-cards`, tokens' `epilogue.css`). A table that is
  `embedded` in somebody else's card (40 files: a drawer, a detail page's section, a widget) keeps
  flat divided rows — a card inside a card is the defect §5.2 already names. The workspace tells the
  toolbar through the record they already share (`workspaceTable.ts`).
- **D-SM6: cards go two-up when the LIST is at least 40rem wide** — a container query on the list,
  so it is true at 700 px of phone-landscape and on the bay tablet (touch floor, any width), and
  false in a 390 px phone or a narrow drawer.
- **D-SM7: the card view's sort control is one compact control on the toolbar's line of the list,
  not a bar.** Same options, same emit; 48 px under the touch floor.
- **D-SM8: below `md` the toolbar is the search and ONE "Filters" button.** The button opens a sheet
  holding the page's `#filters` and `#more` slots stacked full-width, with "Clear filters" and the
  count on its closing button. The button carries the active count. Above `md` nothing changes.
  (Phase A2; the sheet reuses `SlideOver`'s scrim, focus trap and Escape — to verify it can dock to
  the bottom before building, else Q-SM2.)
- **D-SM9: the dashboard grid collapses spans on its OWN width** — `TabWidgets`' grid becomes a
  container and `SPAN_CLASS` reads container breakpoints. D-DT5 stands as written (spans collapse,
  widgets are not restyled); only the ruler changes, from the window to the room the grid has.
  The same holds for KPI tile grids (M12).
- **D-SM10: a card header stacks before it squeezes.** `ChartCard` (and `CountList`'s host cards)
  put the header's control under the title when the card is under 22rem; a title never shares a line
  it does not fit on.
- **D-SM11: a chart has a floor and an honest empty state.** A plot is never under 18rem wide (the
  span collapses first, D-SM9); x ticks are capped by the plot's width; a series with no points
  draws one sentence in the plot's place, not axes. The accessible data table is clipped (M4).
- **D-SM12: Operations keeps every figure and every door (D-FM9) and gains an order.** A full-width
  strip of the board's four figures first; then a "Needs action" card listing the non-zero ALARM
  rows of every card the reader may see, largest first; then the area cards, packed by their own
  height instead of stretched. How zero rows are drawn waits on Q-SM1.
- **D-SM13 (2026-11-16, owner: "proceed as recommended"): Fleet MPG is one bar per week, and a week
  says how long it is.** Bars from zero with the figure written on each; last period's FULL weeks as
  a grey band behind them; a part-week (clamped by the picked dates or by the roll-up's reach) drawn
  pale, named under the plot with its days, and kept out of the band. Every fleet MPG on a card
  prints ONE decimal (`formatFleetMpg`). Weeks stay calendar weeks, Monday first — `periodBounds`
  says why, and Ask AI reads the same series. Fuel spend keeps its daily bars (DR3).
- **D-SM14 (2026-11-16): a card's door goes to its footer when the card is narrow.** `ChartCard`'s
  `#door` slot sits beside the title from 24rem of card, and in a footer below that; the composition
  legend (`ShareBar`) is one column per part, so no share wraps alone onto a second line.
- **D-SM15 (2026-11-16): Fuel spend draws weeks when a day would get under 25 px of the card.**
  Then one bar per calendar week, Monday first (`periodBounds`), its dollars on it, short weeks pale and
  named, last period's full weeks as a grey band — the Fleet MPG card's grammar (D-SM13). Measured on
  the card's own width, so phones, tablets (768–1180) and the two-column desktop draw weeks and a
  single-column desktop keeps its days with last period's bars behind. `spendWeeks.ts`.

- **D-SM16 (2026-11-28, owner: "maybe better solution is to have dropdown selection for this
  options"): a drawer records a decision with ONE form, not a row of buttons.** `AppDecisionForm`
  (`@silvicom/ui`): a select of what the person did, a second select for the outcome only when that
  choice closes the record, a note, one Save. The follow-up drawer had six buttons, the fuel alert
  drawer a hand-coloured quick action, four outcome pills and three buttons, the card incident drawer
  four pills and three buttons; at 390 px each wrapped into a ragged block. A button that picks AND
  saves also refused a choice made before its note; the form says what is missing beside the field.
- **D-SM17 (2026-11-28): a card's identifier wraps; a figure's cell wraps.** The title kept
  `truncate` beside its date and status, so a follow-up read "Harsh brak". It now wraps, and the
  date/status group keeps at least 9rem of the line for it, dropping under it right-aligned when both
  do not fit. A figure is a third of a phone (~105 px), so table markup inside it — an inline-flex
  badge and date, a `whitespace-nowrap` badge — wraps there: Vehicles' "Overdue by 40 days" ran over
  the next figure and printed its date one digit per line.
- **D-SM18 (2026-11-28, owner: "search is not standardized and not smart enough"): one search rule.**
  `matchesRecordSearch` (`@silvicom/shared`) is D-HT22's driver rule for every record: names as
  substrings, units and ids as whole tokens or their start, phones by digits, accents ignored, and
  several words each matching some field ("mike 1201"). Gate: `lint:ui-adoption` refuses a hand-written
  `toLowerCase().includes(` in web pages, features and components unless marked
  `ui-adoption: not-a-record-search — <why>`. On a phone the search field's placeholder is
  "Search <the count's noun>" — the page's long sentence was cut mid-word on every list — and the
  sentence stays the field's accessible name.
- **D-SM19 (2026-12-06, owner: "make sure it is really intelligent search"): the rule, measured on
  the fleet, and a list-level search.** Every truck, trailer, VIN and plate in production was typed
  through `matchesRecordSearch`. Whole numbers, VINs and plates were exact (223 trucks, 244 trailers),
  but: a VIN pasted with spaces found none of 223; no reefer was found without McLeod's "R" (0 of
  46); a truck's number found the trailer it hauls for none of 219, and "806" listed nine trailers
  whose plates start 806; typing truck "6" listed 192 of 223 trucks through "LT625" and "2027"; and
  "frieghtliner", "internatonal", "intl" found nothing. So, in the shared rule: separators in an id
  never matter; a digits-only term reads a unit without its letter prefix; an id's START needs four
  characters (a whole short id still matches); a number is never read from inside a word; a make's
  office shorthand reads as the make. And `searchRecords` — the list-level search — lifts the row the
  term names exactly to the top, and only when nothing matched as typed falls back to close matches
  (one slip from five letters, two from nine, in `names` ONLY — never a unit, id or phone: one wrong
  digit is another truck, D-HT22), which the page says in an `AppCallout`. A search that finds rows
  only outside the other filters says how many and offers them (`SearchMissEmpty`). On Vehicles,
  Trailers and Reefer coverage; the other lists keep `matchesRecordSearch` row by row and get every
  rule but the close matches and the exact-first order until each is moved (Q-SM7).

## 5. Open questions

- **Q-SM1 — zero rows on Operations.** FLEET-MANAGER-HOME-PLAN §4 rules that a zero row renders.
  (a) Keep every zero row, drawn quiet: one line, no caption, figure in the tertiary ink.
  (b) Fold a card's zero rows into one line that still names them ("✓ 4 clear: late risk, HOS low,
  no next load, uncovered"), one tap to expand — the picture. **Recommendation: (a)** until the
  owner rules otherwise in words; it is the written ruling, it is one line a row instead of three,
  and it loses nothing. Blocks phase C only.
- **Q-SM2 — the Filters sheet's host.** If `SlideOver` cannot dock to the bottom without a variant,
  either (a) add a `side="bottom"` variant to it, or (b) open it as the existing right-hand drawer,
  which on a phone is already full-width. **Recommendation: (b)** if (a) costs a second focus-trap
  path; decide on reading `SlideOver.vue` at A2.
- **Q-SM3 — "Needs action" across features.** D-FM8 keeps each Operations card in the feature that
  owns its data, and `lint:boundaries` refuses a dashboard file importing them. The aggregate card
  needs each card's rows, so each feature exports its rows as a composable and the registry in
  `lib/` (which may import features) composes them. To verify against `check-feature-boundaries`
  at C1; if `lib/` may not, this is a blocker to bring back, not to route around.

  **Answered 2026-11-15 (C2): `lib/` may, and does.** Each card's rows are a composable beside the
  card; `lib/opsRowSources.ts` names all ten and `lib/NeedsActionWidget.vue` reads them.
- **Q-SM4 — four verbs in a page header on a phone.** Drivers carries Audit binders, Reconcile with
  Samsara, Upload scanned files and New driver; at 390 px they take two lines. (a) Leave them: two
  lines of whole, unwrapped buttons is legible. (b) Keep the primary verb and fold the rest into one
  "More" menu below `md`, drawn by `PageHeader` for every page. **Recommendation: (b)**, as its own
  small PR after B — it touches every page's header and deserves its own browser pass.

  **Answered 2026-11-15: (b), built, with two measured corrections.** Only 19 page headers carry
  actions at all and three carry three or more (Drivers 4, Equipment up to 4, Driver detail 3), so
  the page MARKS its secondary verbs (`#more`) rather than the header guessing them from every page.
  And the fold follows the header's own width (under 56rem), not `md`: see the log.
- **Q-SM1 and Q-SM5 ruled, owner 2026-11-15 ("proceed as recommended and proposed"):** zero rows
  stay as quiet one-line rows (Q-SM1 (a)); "Needs action" lists the alarm rows only (Q-SM5 (a)).
  Both are what is built; nothing to change.
- **Q-SM5 — which rows "need action" (raised by C2's browser pass, 2026-11-15).** D-SM12 says the
  ALARM rows, and C2 builds exactly that: a row its own card already draws in the danger ink (late
  risk, HOS low, trucks without a driver, expired driver files, overdue truck papers, open defects,
  hazmat to review, roadside hazmat out-of-service and needs-action). The approved picture lists
  more: No GPS, driver files not started, drivers without a truck, and truck papers with no paper and
  no date. On staging that is the difference between one row (85 trucks without a driver) and six.
  (a) Keep the alarm rows — the card stays short and means "wrong". (b) Mark those four rows as
  alarms on their own cards, which lists them here and also turns their figures red there — one word
  per row, no change to this card. **Recommendation: (a) until the owner says which of the four he
  acts on**; the picture's 259 / 259 / 192 on staging are a test fleet with no papers filed, and on
  the real fleet "no paper, no date" was 51 trucks that nobody can clear in a day.

- **Q-SM6 — card marks for the 97 unmarked tables (2026-11-28).** A derived card leads with the first
  column; where that is a badge or a checkbox-like value the card has no name. Candidates: (a) mark
  every table page by page with real rows, ~97 small edits; (b) a gate that refuses an unmarked
  `DataTable` on a page, ratcheted from today's count; (c) both. Recommendation: (c) — the ratchet
  stops new ones, the marking follows the most-used pages first.
  **Ruled 2026-11-28 (owner: "proceed with recommended solutions and as proposed"): (c).** See the
  log entry of that date.

- **Q-SM7 (2026-12-06): move the other lists onto `searchRecords`?** About forty lists filter row by
  row with `matchesRecordSearch`; they have D-SM19's matching but not its close matches, its
  exact-first order or the "outside these filters" offer. Candidates: (a) move each list when it is
  next touched; (b) one sweep PR per area; (c) move it into `FilterBar`/`DataTable` so a list cannot
  opt out. Recommendation: (b), because (c) needs every list's filters as data the table can read,
  which they are not today.

## 6. Phases

Each phase is one PR to `main`, lands on staging on merge, and ends with a browser pass at 390,
700/768, 1024 and 1440 on the three fixtures (failed, empty, real staging data).

| Phase | What | Files |
|---|---|---|
| **A1** | The record card: D-SM1…D-SM7. Contract §5.2 + §9 rule 3 rewritten to the one anatomy; `check-phone-rules` and `ui-system-inventory` learn the three new marks and the three-figure limit | `packages/ui`: `DataTableCards.vue`, `DataTable.vue`, `DataWorkspace.vue`, `FilterBar.vue`, `lists/workspaceTable.ts`, their tests; `scripts/check-phone-rules.mjs`; the contract |
| **A2** | The phone toolbar: D-SM8, and M10's tab strip | `FilterBar.vue`, `AppTabs.vue`, `PageHeader` actions if M8 shows there |
| **A3** | Marks by hand on the busiest office lists: Drivers, Vehicles, Trailers, Fuel log (fills, declines), Transactions, Fuel cards, Loads, Idling, Recruitment — each chosen with the page's own columns open, three figures a reader compares | the pages' column arrays only |
| **B** | Dashboard cards and charts: D-SM9…D-SM11, M9 | `TabWidgets.vue`, `ChartCard.vue`, `BaseChart.vue` + the chart option builder, `EfficiencyWidget`, `FuelWidget`, `ConcentrationWidget`, `StatCard` grids named in M12 |
| **C** | Operations: D-SM12 after Q-SM1 and Q-SM3 | `packages/shared` catalogue, `lib/dashboardWidgets.ts`, `CountList.vue`, the ten `ops.*` widgets |

## 7. Not in scope

The driver app (React Native). The applicant's page (`/apply`, its own layout and its own bar).
Table layout at desk widths. New data on any card.

## 8. Progress log

- **2026-11-14** — audit, pictures, owner's go. Plan written from the components as they are on
  `main` at `0461c1f`; three captions of the pictures corrected in §3. A1 started on
  `claude/record-card-small-screens`.
- **2026-11-14, A1 built** (branch `claude/record-card-small-screens`) with the first four lists of
  A3 in it — Drivers, Vehicles, Trailers, Fuel log — because the derived card alone opened Vehicles
  on "File / Notes / Vehicle". Remaining A3 lists: Transactions, Fuel cards, Loads, Recruitment.
  Idling's three tables are left derived on purpose: their columns are already in the order a reader
  compares them.
  - Seen in a browser, not only tested: the working tree built with staging's two public build
    variables and served to Chromium over staging's own API (the staging admin test member), at
    390 / 700 / 1024. Three things only the browser showed, all fixed here:
    1. the Fuel log's stat strip sits in the workspace and lost its surface with it — hence ONE
       rule for everything in a workspace (`.workspace-cards`) instead of teaching each component;
    2. beside a checkbox and a row menu the figure grid lost a quarter of the card and clipped a
       "Not recorded" badge — figures and details now run the card's full width;
    3. "Medical expires" does not fit a third of 390 px — labels fill one grid row and values the
       next, so a two-line label cannot push its value below its neighbours'.
  - Withdrawn from D-SM2: the gate refusing a fourth figure. The component draws it as a detail
    and a test pins that, so nothing is lost by marking too many.
  - Mutants, each caught by the new tests: four figures instead of three; boxing a table embedded
    in another card; details never hidden.
  - Not changed, measured: the table at 1024 px (Vehicles) renders as before.
  - Left as it reads, noted: a context line whose parts are blank prints "— · —" (a parked driver
    with no truck and no position). The dashes are the page's own cells; whether a blank part
    should drop out is a wording decision for A3's remaining lists, not a layout one.
- **2026-11-14, A2 built** (branch `claude/phone-filter-sheet`, stacked on A1).
  - **Q-SM2 answered, by the import direction:** neither candidate. `SlideOver` lives in `apps/web`
    and `FilterBar` in `@silvicom/ui`, which cannot import an app. The sheet is the bar's own filter
    group, docked to the bottom by `max-md:` classes.
  - **Decided in CSS, not in script, and that is load-bearing.** jsdom has no `matchMedia`, so a
    script branch would have handed every page test the phone toolbar — its filters inside a closed
    sheet. The filters stay in ONE place in the document at every width; closed, the bar's DOM is
    the desk's plus one button. `#more` joins the sheet only while it is open, because the desk
    popover is that slot's other home.
  - `provideFilterStack` / `useFilterStack` (`lists/filterStack.ts`): the bar says "stacked" once and
    `FilterSelect` and `DateRangeFilter` fill the line — 140 controls in 54 pages' slots, none of
    which had to change.
  - M10: a tab strip fades the edge it continues past (`AppTabs`), and only that edge.
  - Seen in a browser at 390 px on Drivers, Fuel log, Fuel costs and Idling (closed and open). The
    Ask AI launcher sits under the sheet's scrim while it is open.
  - Not done here: `PageHeader`'s action buttons still wrap to two lines on Drivers at 390 px (four
    buttons). That is a page with four header verbs, which contract §9 rule 2 answers for the shop
    with a bottom bar; whether the office pages take the same rule is a product question — Q-SM4.
- **2026-11-14, B built** (branch `claude/dashboard-cards-own-width`, stacked on A2).
  - D-SM9: `TabWidgets`' grid is a container; spans collapse at 42rem and 64rem of GRID. Measured
    after, on staging's data: at a 1024 px window (690 px of grid) Fuel spend is the full row and
    Fleet MPG and Needs attention are two halves of 328 px — they were 210 and 150; at 1440 the
    catalogue's 5 / 4 / 3 is back. No test pinned the old `md:` / `lg:` strings.
  - D-SM10: `ChartCard`'s header stacks its control under the title below 24rem of card (the plan
    said 22; 24 is Tailwind's `@sm`, and no card sits between the two).
  - D-SM11: Fleet MPG says "No week in these dates has enough measured distance for an MPG." in the
    plot's place, only once the read has answered (mutant caught: dropping that condition); x ticks
    keep 16 px between them. The chart's floor is met by D-SM9 rather than by a minimum of its own:
    the narrowest a chart card now gets is 308 px.
  - M4: the two charts' accessible tables are clipped by an `sr-only` WRAPPER — a table ignores the
    class's 1 px box. Fleet overview at 390 px: document 390 px wide, was 541.
  - M12: Idling's four tiles pair up until their row has 72rem. The contract's tile grid
    (`sm:grid-cols-2 xl:grid-cols-4`) has the same window-not-room arithmetic; Idling was the one
    page measured breaking a figure, so it is the one changed, and the contract's line stays until
    a second page shows the fault.
  - M9, not changed, on purpose: the Ask AI launcher floats, and `--assistant-clearance` already
    keeps it off a page's LAST control. Over the middle of a page it will always be over something;
    moving it is the assistant's own plan, not this one.
  - Checked and not a fault: the Fuel-spend plot's canvas is exactly its parent's width at 390, 1024
    and 1440 (318 / 648 / 406 px), 20 px inside the card.
- **2026-11-14, C1 built** (branch `claude/operations-quiet-rows`, stacked on B) — the three parts of
  D-SM12 that need nothing from another feature.
  - **Q-SM1 built as (a)**, the written ruling: a zero row still renders, on one line, figure in the
    tertiary ink, its door kept as the arrow (`CountList`). The folded "✓ 4 clear" of the picture is
    NOT built. A rate of nothing (value 0, printed "—") is an unknown and keeps its sentence.
  - **Packing** (`features/dashboard/packing.ts`): a tab whose cards all take one span flows down
    columns, each card as tall as its content. Decided from the spans, so Fleet overview is untouched.
  - **Truck paperwork** is one 4 × 2 grid, its row names derived from `VEHICLE_CHECK_LABELS`
    (`truckPapersGrid.ts`); each of the eight figures is still its own door.
  - Measured on staging's data: Operations is 1,399 px tall at 1440 (was 2,219) and 3,619 at
    390 (was 4,454). The paperwork grid is the shared `DataTable`, embedded — `lint:ui-adoption`
    refuses a hand-written table — so on a phone it is four flat card rows. The picture's "about 1,150 px on a phone" assumed folded zeros.
  - **C2, not built: the fleet strip and the "Needs action" card.** Q-SM3 is half answered —
    `lib/dashboardWidgets.ts` already imports every feature's widget, so `lib/` may compose them —
    but each of the ten cards computes its rows inside its own `.vue`. C2 first moves each card's
    rows into a composable beside it (ten small moves, no behaviour change), then adds one catalogue
    entry that reads them. Its own PR, with its own gate (`ops.needs-action` must respect each
    source card's section gate, D-FM4).
- **2026-11-15 — B and C1 merged.** B is PR #2382 (`50e9704`), C1 is PR #2383 (`b15a032`); with A1
  (#2376) and A2 (#2377) all four phases are on main and on staging, none in production. The four
  worktrees are removed.
- **2026-11-15, C2 built** (branch `claude/operations-needs-action`) — the rest of D-SM12.
  - **Rows out of the cards.** Each of the ten Operations cards computed its rows inside its own
    `.vue`; each now reads them from a composable beside it (`use…Rows.ts`), no figure changed.
    Seats' roster line keeps its gate inside the composable, so every reader of the rows gets it.
  - **The fleet strip.** `ops.fleet-now` is `span: 12` and draws four shared `StatCard` tiles, two-up
    under 48rem of strip. The total opens the board and Empty opens its queue; a tile is a link only
    where the page opens for the reader.
  - **"Needs action"** is a new catalogue card, `ops.needs-action`, in `lib/` (Q-SM3). It lists each
    alarm row above zero, largest first, under the name of its card, with that card's own door. Each
    source is mounted only if its own card's gate admits the reader (D-FM4), so a refused section is
    never asked. A rate (the two out-of-service percentages) stays on its card: the list is ordered
    by counts. A check that has not answered is counted apart and never called clear.
  - **Layout.** Packing is decided per RUN, cut at full-width cards (`layoutSegments`), so the strip
    sits on the grid and the ten cards under it still pack. A run packs only once it wraps; Fleet
    overview is still one grid.
  - **"Needs a hand now" is now "On the road"** (key unchanged), as in the picture: two cards named
    for needing somebody could not be told apart. FLEET-MANAGER-HOME-PLAN §4 card 2 is that card.
  - Seen in a browser on staging's data, fleet manager and admin, 390 / 768 / 1024 / 1440: no page
    scrolls sideways. Operations is 1,465 px tall at 1440 (1,399 before this card was added) and
    3,720 at 390 (3,619). On staging "Needs action" holds one row — 85 trucks without a driver — and
    eight clear checks; the picture's six rows include four that are not alarms: Q-SM5.
  - Not built: the picture's header sentence above the strip ("6 things need a person, 28 checks are
    clear") — the same sentence is the card's own readout. The phone picture's folded area list
    waits on Q-SM1.
- **2026-11-15 — C2 merged** as PR #2405 (`bddeb40`), on staging.
- **2026-11-15, Q-SM4 built** (branch `claude/page-header-more-menu`).
  - `PageHeader` has a `#more` slot beside `#actions`. In a header at least 56rem wide its buttons
    sit in the row as before (`display: contents`); in a narrower one they are behind one "More"
    button and open in a panel under the row. One DOM at every width, a disclosure rather than an
    ARIA menu; it closes on Escape (focus back on the button), on a press outside, and once a verb
    in it is used.
  - Drivers moves Audit binders, Reconcile with Samsara and Upload scanned files into `#more`; New
    driver stays on the line.
  - **The browser pass moved the breakpoint.** Built first at `md`, as the question was written.
    At 768 px, and at 1024 with the sidebar open, the four buttons then fitted one line by crushing
    the description into a column four words wide: header 145 px tall. Switched on the header's own
    width, Drivers' header is 85 px at 768, 1024 and 1440, and 157 at 390 with the buttons on one
    line (was two lines of buttons).
  - Measured and left alone: Equipment shows one header button on staging at 390, and Driver detail's
    three (Notes, Home time, Export this file) share one line at 390. Neither wraps, so neither is
    marked; a page that grows a fourth verb marks it then.
- **2026-11-15 — Q-SM4 merged** as PR #2410 (`1757b7e`), on staging. Q-SM1 and Q-SM5 ruled (§5).
- **2026-11-15, A3 finished** (branch `claude/record-card-marks-a3`) — the last four lists, the
  blank context parts, and one toolbar.
  - **There is no Transactions page**: `/transactions` redirects to the Fuel log's Source records
    tab. The fourth list of the phase is the Fuel log's **Declines** tab, the one unmarked table on
    that page.
  - **Staging holds no row on any of the four**, so they were viewed with fixture rows (shapes from
    each page's own tests) laid over the staging build — the owner's choice, 2026-11-15. The marks:
    - Fuel cards: card, status, driver as the context; Unit, Policy, Override as figures (the
      page's own comment: an active override is what a reviewer most wants to spot); Driver ID
      behind the disclosure. Derived, Override was hidden.
    - Loads: load number, status, driver and truck as the context; Pickup, Delivery, then Delivered
      on the tabs that hold delivered loads and Type on the others; Dispatch behind the disclosure.
    - Applicants: name, stage, the next action as the context; Waiting on and Days waiting.
    - Declines: unit, risk, the time on the top line; driver and the decline's reason as the
      context; Card, State, Code; invoice, location, city, policy behind the disclosure.
  - **Blank context parts drop out** (the open item from A1). A part that prints only a dash is
    hidden with its dot; judged from what the cell PRINTED, because Loads prints "No driver" for a
    null value and that is a fact worth its place. The parts stay in the document. The dot is now a
    CSS rule beside `.workspace-cards`, drawn only between two parts that are both there.
  - **`FilterBar`'s count-and-actions row wraps.** On Declines at 390 px it ran past its card and
    cut "Export CSV".
- **2026-11-15 — A3 merged** as PR #2420 (`e465671`), on staging. Phases A, B and C are complete.
- **2026-11-15, sweep of the pages not yet looked at.** Every parameterless route (103) at 390 px on
  staging, the staging admin, measuring the document's width and every box that leaves the window.
  - One fault: Drivers with a filter applied was 456 px wide — "Clear filters", the count, a saved
    view's name and Columns on one line. Measured on the build before A3; on A3's build (the
    count-and-actions row wraps) the same address is 390 px. No other page scrolls sideways.
  - Looked at, not only measured, at 390 and 768: a driver's page, a truck's page, the dispatch
    board, Permissions, Settings, the Shop home, Notes. No layout fault.
  - Seen and left: the Ask AI launcher sits over "Set ownership" on a truck's page at 390 (M9, the
    assistant's own plan); `/chat` for an org without the module is a white page, not the canvas.
  - Still not looked at: drawers and forms while open, the shop on a real tablet, the admin
    console, the failed and empty fixtures, dark mode.
- **2026-11-15, the remaining audits** (owner: "proceed with the remaining audits"; branch
  `claude/small-screens-audit-fixes`). All on staging as the staging admin unless said.
  - **Every read failing**, 103 routes at 390 px (data reads answered 500, the session and the
    shell's reads left alone, 7 s settle): no page scrolls sideways. Not a layout finding, noted for
    whoever owns it: Fuel alerts was still on its loading skeleton after 9 s.
  - **Dark mode**, 103 routes at 390 px: no page scrolls sideways; the record cards, the strip and
    the Needs action card read correctly on the eight pages looked at.
  - **The shop under the touch floor** (a coarse pointer at 1024 and 820 px), 13 routes: nothing
    leaves the screen. Staging holds no shop rows, so this is layout, not data; a real tablet in
    the bay is still the owner's to hold.
  - **Empty state:** staging itself is the empty fixture for Fuel cards, Loads, Applicants,
    Declines, Defects and Work orders; each draws its sentence inside its card. A stubbed
    every-read-empty pass was not built: a blank answer has a different shape per endpoint.
  - **Drawers, forms and menus open at 390 px**, 16 of them (New driver, New vehicle, Reconcile,
    Audit binders, Home time, Notes on a driver and a truck, Invite an applicant, the board's truck
    drawer, Correct mileage, Customize, the sidebar, the bell, Ask AI, the filter sheet, a row
    menu): none overflows. Two faults, fixed here:
    1. Reconcile with Samsara — the driver's name on each "link by hand" row truncated to nothing
       beside its picker, six pickers with nobody named. The row wraps and the name has a floor.
    2. Correct mileage — its two footer buttons sat bare at the left edge, touching. It now draws
       the footer the other drawers draw. (41 drawers write that same wrapper by hand; a footer
       layout owned by `SlideOver` would be the one definition. Not done here.)
  - **The live map** at 390 px: draws, its fleet chip and controls inside the screen.
  - **The platform console** — viewed for the first time: built locally and opened with a made-up
    local session over a stubbed API (it needs a platform login with a second factor), at 390 and
    768 px. Overview, Customers, a customer and Settings take the card kit and nothing overflows.
    One fault, fixed here: the alert-recipients card was titled "Email" and broke the address
    mid-word in a third of the card; the address is now the title.
  - Seen and left, as before: the Ask AI launcher over a control mid-page (M9).
- **2026-11-15, the audits' leftovers.** Three merged, all on staging, none in production.
  - **Fuel alerts when its reads fail** (PR #2434). Cause: the list waits for the organization's
    detection start date (`useDetectionEpoch`), and a FAILED read of that date opened the wait — so
    the list's three retries ran after the date's three, 14 s of skeleton against every other page's
    7 s (measured with the app's retry rule under fake timers). It did reach its error; nine seconds
    was too early to see it. Behind it was a worse case: with only the date's read failing, the list
    answered without the date and showed the alerts the reset had closed. A failed date read is now
    the list's failure (`epochGated`), Retry asks for whichever read failed, and the driver and truck
    pages' Anomalies panels follow the same rule.
  - **`/chat` without the chat module** (PR #2437). The notice was a content-wide card on the chat's
    white stage. It is now on the page's background, in the page gutter and as wide as it, as Driver
    messages draws the same sentence; the page stays white while the plan is being asked.
  - **Drawer and dialog footers** (PR #2442). `SlideOver` and `BaseModal` lay out their own footer
    (`DIALOG_FOOTER_CLASS`: right-aligned, 12 px apart, wrapping). 61 hand-written wrappers removed
    across 66 files; eight footers with their own layout take `w-full`. `BaseModal` had the fault
    Correct mileage had — the chat dialogs pass two buttons bare. Contract §6.1–§6.3 updated. Ten
    drawers measured at 390 and 1280 px. NOT seen in a browser: drawers that open from a row or need
    data staging lacks (app login, EFS import, lead, PSP order) and every chat dialog (staging has no
    chat module).
  - Stale `.impeccable/config.json` ignores for the deleted mockups file removed (local file).
  - **Still open, the owner's:** what they saw of Operations and Drivers on a phone on staging; the
    Ask AI launcher over mid-page controls (M9); the shop on a real tablet in the bay; the four A3
    lists with real rows, after the release. **Not built:** the stubbed every-read-empty pass.
- **2026-11-16, the owner's two rulings, and the release.** The redesign is in production except the
  drawer and dialog footers (#2442), which ride the next release.
  - **M9, ruled:** the Ask AI launcher is drawn on the main pages only — Operations, Fleet overview
    and the live map (the dashboard route). Built in the assistant's plan, where the detail is:
    `product-readiness/F21-ask-ai/PLAN.md`, log entry of this date.
  - **Q-SM5, confirmed (a) again** ("as recommended"): "Needs action" stays the alarm rows; No GPS,
    files not started, drivers without a truck and papers with no date are not added.
  - **Checked, not a gap:** the phase table's "Transactions" has no page (the A3 entry above); the
    Declines tab took its place.
  - **Still open:** the shop on a real tablet; the four A3 lists with real rows on production; the
    chat dialogs and the row-opened drawers after #2442 releases. **Not built:** the header sentence
    above the Operations strip, the contract's general tile-grid rule, a stubbed every-read-empty pass.
- **2026-11-16, Fleet overview charts, D-SM13 and D-SM14** (branch `claude/fleet-mpg-weekly-bars`).
  The owner: the Fleet overview's graphs were unchanged after phase B, weekly MPG "has some issues
  with numbers", and the charts are a desktop design squeezed onto phones and mid widths. Phase B had
  fixed their SIZE (D-SM9…D-SM11); the shapes in `B-charts.png` were never built, and the plan never
  said so.
  - **Measured, production's rollup (read-only, `fuel_spend_days`, 2026-09-12 → 11-15):** every
    Sunday read 5.8–7.0 MPG and every Monday 7.3–9.6 (weekend fills stock the week). The default
    range on 11-16 opened on a Saturday, so its first calendar bucket was Sat–Sun and read 6.30
    between full weeks of 6.96–7.17; the previous range's band took in two five-day stubs. The line
    drew both as full weeks. The card also printed "6.62 MPG … vs 6.95" beside a "↓ 0.3" pill.
  - **Built:** `mpgWeeks.ts` (day count, full vs part, band of full weeks only, the note under the
    plot); `EfficiencyWidget` as bars from zero with the figure on each (`lib/chartMarks.ts`), the
    band behind them, part-weeks pale; `formatFleetMpg` in shared, also used by the Operations fuel
    card. The empty card says its sentence once (the readout row's dash is gone). `ChartCard#door`
    and the `ShareBar` columns (D-SM14) on Fuel spend, Fleet MPG and Biggest savings.
  - **Found in the browser pass, fixed:** the band drew nowhere at first — Chart.js keeps the plugin
    list a chart was built with, and the band was closed over while the previous period's read had
    not answered. It now rides in the chart's options (`valueBand`).
  - **Not changed, on purpose:** calendar weeks, Monday first (`periodBounds`; Ask AI reads the same
    series) — the fix is to say a week is short, not to cut weeks differently. Fuel spend stays daily
    bars (DR3). The server is untouched.
  - **Also fixed on the card:** `fleetMpgWindowNote` and the window's refusal printed ISO days
    ("Measured to 2026-11-15, not 2026-11-16") — now MM/DD/YYYY; the caption no longer repeats
    "measured to 11/15" when that sentence is on the card. Measured at 390 / 1024 / 1440 px on
    staging's own answers replayed into the build (MPG weeks patched to production's shape): no
    sideways scroll, each door shown once, the band behind the bars.
  - **Seen, not changed — staging data:** staging's Fuel spend reads "Idle 56,669 dollars · 100%"
    against 1,929 dollars of spend (five fills, a year of idle hours). Not checked on production yet.
- **2026-11-16, the Fuel card's cost split is withheld when it cannot be true** (branch
  `claude/fuel-split-guard`). Staging's Fuel spend read "Idle 56,669 dollars · 100%, Moving 0" over
  1,929 dollars of spend: staging has the real Samsara idle feed and five sandbox fills, and
  `summariseDashboard` floors Moving at zero, so the bar handed every dollar to idling. Production for
  the same 31 days, read-only: 63.8 M idle seconds (≈17,700 h, ≈80,000 dollars at the basis) against
  1.41 M dollars bought — about 6%, so production is right today. It would read the same false 100% the
  day the fuel import stops while the idle feed carries on (the 2026-09-13 shape). `fuelCostSplit` in
  shared withholds the split when the idle estimate exceeds all tractor fuel bought — the impossible
  case, no invented threshold — and the card says why in its place, dollars only for a reader with
  money.
- **2026-11-16, the owner's answers to the leftovers.**
  - **M9, confirmed again ("as recommended"):** the Ask AI launcher stays on the dashboard route only.
    On a phone, every other page reaches the assistant through the sidebar's Ask AI entry; on a
    desktop, ⌘J opens it anywhere. Nothing to build.
  - **Checked locally, chat module switched on by fixture, nothing sent to a server:** after #2442,
    New team, New channel and Add people put Cancel and the action side by side on the right at 390
    and 1280 px, no sideways scroll; New conversation seen at 1280 only. Row-opened drawers (lead,
    PSP import) read in code: both pass two bare buttons to the shared footer.
  - **Release:** #2470 (MPG bars) and #2472 (the withheld cost split) go out with the next train, on
    the owner's go of this date.
  - **Still open, the owner's eyes only:** the shop on a real tablet; the four A3 lists and the
    row-opened drawers with production's rows.
- **2026-11-16, Fuel spend on phones and tablets, D-SM15** (branch `claude/fuel-spend-small-screens`).
  The owner, after the MPG bars: Fuel spend needs a better form on small screens, everything else
  looks decent.
  - **Measured** on staging's answers replayed into the build, spend patched to production's shape
    (about 1.28 M dollars over 31 days): a phone gave each day 8 px and its bar 5 px, 62 bars in all;
    tablets 20–24 px a day; the two-column desktop at 1440, 11 px. The grey "same day" bar behind each
    day was a different weekday, since 31 days back never lands on the same one.
  - **Built:** `spendWeeks.ts` (Monday-first weeks summed from the server's day totals, full when all
    seven days have a figure, the band of last period's full weeks, `drawsWeeks`, short dollars);
    `FuelWidget` measures its plot and draws weeks or days, keyed so the two are separate charts, and
    nothing until measured; the subtitle says Weekly or Daily; the tooltip and readout name the week.
    `mpgWeeks.ts` shares its week helpers and names a one-day week "11/16", not "11/16 – 11/16".
  - **Seen:** 390, 768, 1180, 1280, 1440 px, no sideways scroll; a tapped week reads "$297,181 · week
    of 10/19" in the header. Ten planted faults, all caught.
  - **Found on the way, not ours:** a build served over plain http (not https, not localhost) no
    longer signs in — the device history reader (#2473) calls `crypto.randomUUID`, which browsers
    only give a secure page. Production and staging are https; local passes now use localhost.
  - **Released the same day:** #2470 (MPG bars) and #2472 (the withheld cost split) shipped in the
    18:06Z release; this one rides the next.
- **2026-11-28, small-screen page audit, D-SM16–D-SM18** (branch `claude/small-screen-page-audit`).
  The owner, after checking most pages: dates beside the cards on Vehicles, cut-off words and bad
  buttons on Follow-ups (and Fuel alerts), search not standardized.
  - **Measured** on a dev-bypass build with fixture rows at 390, 768 and 1024 px, then a sweep of all
    111 signed-in routes at 390: no page scrolls sideways. Found: Vehicles' paper figures squeezed to one
    digit per line and their badges overlapping (D-SM17); Follow-ups' titles truncated beside the
    status (D-SM17); three drawers' button rows (D-SM16); Fuel alerts' cards titled by the severity
    badge with the date hidden, because its columns were unmarked (marked now); Vehicles' status chip
    cut at "In service (active + in the s" (now "In service"); every list's search placeholder cut on a
    phone (D-SM18); 47 hand-written searches (D-SM18).
  - **Seen, not fixed here:** 97 `DataTable`s still carry no `card:` marks and draw a card derived from
    column order (D-SM3) — Fuel alerts shows what that costs when the first column is a badge. Marking
    them is a page-by-page job, owed with real rows on each (Q-SM6). The Ask AI orb sits over the
    Driver files card's "Drivers" link on the phone dashboard.
- **2026-11-28, Q-SM6 ruled (c) and built** (branch `claude/card-marks-ratchet`).
  - **Marked:** 47 files' tables — every page-level list, the dispatch board, and the three PARTLY
    marked tables that hid columns on a phone (Broker mail settings dropped its row button; Broker
    mail's week report seven columns; Fuel log's card list one). 99 files owed marks in the morning, 52
    now.
  - **Gate:** `check-phone-rules.mjs` holds rule 3 on every web table, not only the shop's, against
    `CARDLESS_GRANDFATHERED` — a new unmarked file fails, a listed file that is now fully marked fails
    until it leaves the list.
  - **Found on the way:** a card title holding a link AND a button (IFTA's chevron beside the truck)
    stretched both, so the chevron was covered; the link alone stretches now and the button sits above
    it. A driver's Recent fills printed the truck's row id (a UUID) at every width; it prints the unit.
  - **Ask AI orb:** on a phone it steps aside while the page scrolls down and comes back on the way up
    or at the top (it sat over the Driver files card's link on Operations). Desk unchanged.
  - **Seen** at 390 px with fixture rows: the dispatch board, Users. Not seen with real rows — the
    owner's phone on staging is the check.

- **2026-11-29, the last 52 marked** (owner: "proceed with next steps as proposed"; branch
  `claude/card-marks-rest`). Every file on `CARDLESS_GRANDFATHERED` now marks every column, so the
  list is empty and `check-phone-rules.mjs` holds rule 3 on every web table with no exceptions.
  - **Marked:** the drawers, report sub-tables and settings panels — Fleet report and income
    statement tables, reconcile tabs (buy discipline, buying habits, discount capture, exceptions,
    weekly bill), the EFS and toll-tag import drawers, card overrides and operations, chat
    compliance tabs, recruiting's invite, inquiry and PSP sections, vehicle setup import, alert
    routes, devices, data sync, ads, training videos, paper intake, and Vehicle detail's fills.
  - **Choices worth a look on a phone:** a row with no name but its date takes the date as its
    title (Vehicle detail's fills, the weekly bill's days, PSP records); an unlabelled control holds
    the status place where it is the row's only way in (Chat compliance's Open, Paper intake's
    "Check and file"); Alert routes' three switches are its figures.
  - **Seen:** gates and the tests beside each file. Not seen with real rows.
- **2026-12-06 — D-SM19, Vehicles/Trailers search audit (`claude/vin-and-smart-search`).** The rule
  widened in `driverSearch.ts`, `searchRecords` + close matches in `recordSearch.ts`, both pinned by
  the fleet-shaped cases in `recordSearch.test.ts`. Vehicles and Trailers draw the VIN as the second
  line of the year/make/model cell (Trailers' own VIN column folded in), search through
  `searchRecords`, and offer matches the filters hide; Trailers' search reads both truck columns and
  the load. Reefer coverage leaves its hand-written substring search — which `lint:ui-adoption` never
  saw, because the lower-casing and the `includes` sat on two lines. Re-measured on the production
  fleet: every miss above is now found, and "6" lists 62 trucks instead of 192.
