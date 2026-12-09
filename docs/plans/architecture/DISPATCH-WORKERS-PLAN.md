# Dispatch workers — the orchestrator finds the load, plans the truck and keys the order · 2026-12-08

**Status:** PLAN, written 2026-12-08 on `origin/main` `af56bab2c`. Nothing below is built. It is planned for the
operations orchestrator's harness (`OPERATIONS-ORCHESTRATOR-PLAN.md` v2), after idling, tires and the repair
workers (`REPAIR-WORKER-PLAN.md`). The harness, the off/Shadow/on switch, turns, wakes, the outbox and approvals
are that plan's and are not restated here. Writing to McLeod extends `docs/plans/mcleod/MCLEOD-API-KIT-PLAN-V2.md`.
Load sources start from `docs/plans/dispatch-loads/LOAD-SOURCES-RESEARCH-2026-12-01.md` (added to main by this PR;
it was written on 2026-12-01 and never merged).

**Owner direction, 2026-12-08 (spelling normalised, words unchanged):**
- *"Search and propose best possible loads for truck that is available in area."*
- *"This has to be precise, reliable and 100% safe, that means we will need workers that will check each proposal
  before displayed. This process needs to be fast and reliable."*
- *"In future we will maybe add dispatcher worker that will be able to do this calls by itself, but not now."*
- *"We will apply for DAT API and also for other services API keys, also we are waiting for our McLeod API Kit
  and that should be part of this research."*
- *"We have to plan this with 0 assumptions."*
- *"Goal is in couple weeks to create workers and orchestrator that be able to search loads, plan trucks and
  drivers, create loads in McLeod, and shorten and simplify work for Dispatchers completely so they can track and
  trace and deal with drivers, and only call to book loads."*

**Owner ruling, 2026-12-08.** Asked: *"Do you confirm, in your own words, that 360 should now create and assign
loads in McLeod, with the dispatcher approving each one?"* Answered: *"Yes, confirmed."* That is the text §3
applies. It is the owner's confirmation of a sentence put to them, not a sentence they wrote; §3 says where that
difference matters.

**The zero-assumption rule of this file.** Every statement is one of three kinds and says which:
**measured** (a number read from production or from code on a named day, with its method and its caveat),
**ruled** (a decision with its ID and date), or **unknown** (listed in §7 with who answers it and what it blocks).
A step that depends on an unknown fact is gated on that fact in §9; it is never built on the expected answer.

IDs in this file: **D-DSW\*** (decisions), **Q-DSW\*** (open questions), **DSW-\*** (steps), **M\*** (measurements),
**U\*** (facts we do not have). Progress goes in `orchestrator-log/`, one file per entry, named
`<date>-DSW-<step>-<what>.md`. It never goes in this file's body.

---

## 0. What we build, in one paragraph

Three workers on the orchestrator's harness, and one checker that stands in front of all three.

**`load_booking`** takes over the keying. Today a dispatcher books a load by phone, the broker e-mails a rate
confirmation, and the dispatcher types the order into McLeod and assigns the truck, driver and trailer. The
worker reads the rate confirmation, drafts the order and the assignment, and shows the draft to the dispatcher.
On the dispatcher's approval, 360 creates the order in McLeod and assigns it, through McLeod's own API.

**`load_search`** finds loads for a truck that is coming free and has nothing booked next. It searches the load
sources we hold a licence to search, drops every load the truck, the driver or the hours cannot legally and
physically take, ranks the rest, and shows the top few on that truck's row of the Dispatch board with the reason
and the broker's phone number. The dispatcher calls.

**`truck_planning`** decides which truck and driver should take which load: it proposes the assignment on each
drafted order, and it re-plans when a truck runs late, a driver is due home or a unit comes due for the shop.

The dispatcher keeps three jobs: calling to book, tracking and tracing, and dealing with drivers. Nothing in this
plan calls a broker, books a load, negotiates a rate or sends anything to a broker. AI reads and judges. Code
filters, computes, deduplicates and writes. No new pages.

---

## 1. Measured facts this plan stands on

Production was read read-only, org `86d6…769b`, on 2026-12-08, through `supabase db query --linked`. "Mirror
time" means `loads.created_at`, the moment 360's McLeod mirror first saw the load; the connector reads McLeod's
open board every 60 seconds (`tools/mcleod-agent/schedule.mjs:19`). McLeod's own entry time (`orders.ordered_date`)
was **not** read: the McLeod SQL server could not be reached from the office Mac that day (U11).

### 1.1 Volume and waiting

- **M1 — volume.** 1,727 loaded loads closed in the last 30 days, on 192 trucks, for 239 customers.
- **M2 — new loads per day.** 64–140 new loaded loads on a working weekday (29 on the Friday after
  Thanksgiving), **1–13 on a Saturday or Sunday** (2026-11-09 … 2026-12-07, excluding 2026-11-23, when a history
  backfill inserted 1,604 rows in one hour). Load entry is a weekday, office-hours act: of the 30-day rows, all
  but 7 were first seen between 07:00 and 17:59 CT.
- **M3 — the wait between loads.** Over 1,390 truck turns (a truck's delivery departure to its next load's
  first pickup arrival): median **7.5 h**, 75th percentile 26.0 h, 90th 74.3 h; 383 turns (28%) over 24 h and 145
  (10%) over 72 h. The empty leg between the two, in a straight line: median 69 mi, mean **113 mi**, 90th
  percentile 257 mi; 327 turns (24%) over 150 mi. *Caveats:* the long waits include home time and 34-hour resets,
  so not all of it is recoverable; 30% of McLeod's `actual_arrival_at` values equal the appointment exactly
  (`DISPATCH-BOARD-PLAN.md:651-660`); straight-line miles understate road miles.

### 1.2 When 360 learns that a truck is booked

- **M4 — half the loads reach McLeod at or after their pickup time.** Of 1,693 loaded loads first seen in the 30
  days (backfill day excluded), **831 (49%)** were first seen at or after their first pickup's appointment start.
  The lead from first-seen to the pickup appointment: 25th percentile −4.5 h, median **+0.2 h**, 75th +19.9 h.
- **M5 — the next load is rarely known before the truck delivers.** Over 1,177 turns with both loads in the
  window, the next load was already in McLeod when the truck delivered in **403 (34%)**; in 229 it appeared within
  4 h after delivery, and in 303 more than 24 h after. Median: 3.1 h after delivery.
- *What M4 and M5 mean, and their caveat.* A booked load lives in the dispatcher's head and mailbox until it is
  keyed, and for half the loads that is at pickup time. A search worker that reads McLeod to learn "this truck
  has nothing next" would be wrong for most trucks. *Caveat:* both are mirror times (U11); an order keyed early
  but visible to the mirror late would shift them. §9 gates nothing on M4/M5 beyond the order of work.

### 1.3 Where our loads come from

- **M6 — sources.** Of the 1,727 loads, the largest single source is C.H. Robinson (about one load in six), the
  only broker with a free public carrier API (research doc §1). Arrive is about one in ten and Echo one in twenty;
  neither has a public carrier API. One direct shipper is about one load in seven. The other ~230 customers are
  each under 7%.

### 1.4 People

- **M7 — dispatchers.** 20 McLeod dispatcher codes appear on the loads first seen in the 30 days. That is the
  load's dispatcher, which is not proof of who keyed the order (U19). 9 of 18 active McLeod dispatchers are linked
  to a 360 login, and 4 of those 9 signed in within 14 days (`orchestrator-log/2026-12-05-ORC-C6.md:55-57`,
  2026-12-05).
- **M8 — drivers.** 1 of 195 active drivers has a driver-app login; `load_dispatches` has 0 rows ever
  (`docs/plans/mcleod/HANDOFF-2026-11-27-V2-CHAT3.md:78-81`, 2026-11-27). This plan does not depend on the driver
  app, and does not change that.

---

## 2. What already exists, and what does not

Read from code and plans on `origin/main`, 2026-12-08.

### 2.1 Built, and this plan stands on it

- **The engine.** `apps/api/src/modules/ops/runner.ts` (`runOne`, `actOne`), the registry
  `apps/api/src/orchestration/opsRegistry.ts`, modes and the pilot list (`packages/shared/src/ops/modes.ts`),
  the fixed check order (`modules/ops/turn/harness.ts` `checkAction`), the code fallback when the model is down
  (`turn/runTurn.ts` `fallback`), replay recording and scoring (`orchestration/playbooks/idling/replay/**`), a
  $25 per org per day model budget (`packages/shared/src/ops/worker.ts` `OPS_AI_DAILY_BUDGET_MICRO_USD`), and the
  approval kind `record_approval` (D-RW41, `orchestrator-log/2026-12-08-ORC-K7-record-approval.md`). No worker is
  switched `on` in production yet; idling is in Shadow.
- **Where and when a truck comes free.** `readBoardRows` (`apps/api/src/modules/livemap/dispatchBoard.ts:187`):
  `available` (place and time), `milesLeft`, the current and next McLeod load, flags and warnings.
- **Hours.** `driver_hos_clocks`, polled every 5 minutes (`modules/samsara/hosClocksFeed.ts`); the board treats a
  clock older than 15 minutes as missing.
- **Position.** `vehicle_positions`, from the Samsara feed.
- **Home time.** `driver_time_off` and `readLiveHomeTimes` (HT1–HT7, merged 2026-11-13); a driver's home city,
  state and postal code on 185 of 186 active drivers, without coordinates.
- **Unit and driver constraints.** FleetPal PM schedules and open work orders (`readUnitMaintenance`), annual
  inspections, CDL and medical-card expiry (`getComplianceOverview`), endorsements and TWIC in `certifications`.
- **Document reading.** Five profiles, three independent checks on a read (`arithmeticWitness`, `rowWitness`,
  `textLayerWitness`), and a 0735-style migration per new profile
  (`packages/shared/src/documentReadingContract.ts:231-287`).
- **The mail gateway and the mailbox list with purposes** (`apps/mail-gateway`, migration 0738): built; on
  2026-12-07 it had never run in production (`REPAIR-WORKER-PLAN.md:546-549`).
- **The McLeod mirror.** Orders, movements and stops, read every 60 seconds; customer code and name, stop
  location codes, appointments, charges.

### 2.2 Does not exist

- **Any load-source code or credential.** No adapter, no table, no setting.
- **Any reader of a rate confirmation.** The page classifier files one under "other"
  (`document-reading/model/classifyPage.ts:41`).
- **Any way to create a load in 360.** The create, edit and approve routes and the form were removed under
  D-LMR1 (`LOADS-MIRROR-PLAN.md:630-640`); there is no `loads.create` permission.
- **Any McLeod write.** No `mcleod_write_*` table, no write operation, no `/ws` write client. Of the API Kit
  plan's rows, the N rows N-1, N-2, N-6 – N-9, N-17 and N-19 are merged; T-1 – T-12, D-1 – D-13 and CU-1 are not.
- **A customers or brokers table.** 360 holds a customer's code and name from the load, nothing else; no MC
  number, no credit or hold flag. Our SQL login's grant on McLeod's `customer` is five columns
  (`tools/mcleod-agent/review/SILVICOM-GRANTS.sql:79-83`).
- **A per-truck cost per mile.** By design (D-FLEET1); the fleet figure exists (`getFleetReport`).

### 2.3 Exists, and is wrong enough to mislead a worker

Each of these is an input to a proposal. Each is fixed before the worker that reads it leaves Shadow (§9).

- **The free time.** The board's ETA is straight-line distance × 1.2 at 50 mph plus a 10-hour reset, and the
  reset is added even to a driver who is already resting: 90th-percentile error 689 minutes within 4 hours of
  arrival (`DISPATCH-BOARD-PLAN.md:595-649`, measured 2026-11-24/25). The fix is described there and is not on main.
- **Team trucks.** The board reads one driver's clock; `combineTeamLegalDriveMs` exists
  (`packages/shared/src/smartFueling/hos.ts:23`) and the board does not use it.
- **Trailer type.** Only McLeod's `R` maps to `reefer`; `V`, on 184 trailers, is left unmapped on purpose
  (`MCLEOD-FIELD-GAP-PLAN.md:294-306`).
- **Rate history.** `load_charges` covers loads open since 2026-11-20 (198 rows when measured); the history
  backfill has not run (`LOAD-RATES-PLAN.md:396-403`). There is no lane-rate benchmark of our own until it does.
- **Hazmat, tanker, TWIC.** `loads.hazmat` is `Y` on 1 of 134,996 McLeod orders
  (`mcleod/tmsLoadIngest.ts:225-228`). **M9 — no endorsement is on file for any driver** (production,
  2026-12-08): `certifications` holds 249 medical-card and 247 CDL rows for drivers, none of kind `endorsement`
  or `twic`, no qualifier on any CDL row, and `drivers` has no endorsement column (only `cdl_class` and
  `cdl_restrictions`). 360 cannot say today which driver may haul hazmat or enter a port (D-DSW14).
- **The trailer on a truck.** McLeod's planned trailer is the truth; the GPS pairing agreed with it on 12 of 114
  trucks (`TRAILER-LINK-PLAN.md`).

---

## 3. Rulings this plan changes

The owner's 2026-12-08 ruling reverses the following. As in `docs/plans/mcleod/v2/RE-RULINGS.md`, nothing here
is applied by the PR that adds this file: each replacement is **appended** to its document, dated, by the first
PR that builds a write the old ruling forbids (DSW-B6).

| # | Document | Says today | Replacement (appended, dated) |
|---|---|---|---|
| X-1 | `MCLEOD-API-KIT-PLAN-V2.md:37` D-MK4; `v2/RE-RULINGS.md:81` R-3 | "Loads are still created and edited in McLeod"; "creation, edit and assignment stay McLeod's" | "2026-12-08 — re-ruled (D-DSW3): 360 creates an order in McLeod and assigns its truck, driver and trailer, through McLeod's API, only after the dispatcher approves that order in 360. Editing an existing order stays in McLeod." |
| X-2 | `LOADS-MIRROR-PLAN.md:18` D-LMR1 | "McLeod is the only author of a load" | "Kept for the `loads` table: a `loads` row still has one writer, the mirror. Since D-DSW4, 360 asks McLeod to create the order; the load reaches `loads` through the mirror like any other." |
| X-3 | `v2/RE-RULINGS.md:101-103` R-18, R-19, R-20 | "No assignment, dispatch or status writes to McLeod" | "Assignment of a 360-created order is written under D-DSW3. No other assignment, dispatch or status write." |
| X-4 | `v2/ALEX-MESSAGE-DRAFT.md` item 1 and item 4 (`:65`); `v2/MCLEOD-MESSAGE-DRAFT.md` items 5 and 6 (`:41`) | the integration user "denies … order entry"; the write list has no order or assignment operation | Both drafts are **not sent** (headed "DRAFT — not sent", no later record). DSW-0a rewrites them before they go: order creation and assignment join the write list, and "order entry" leaves the deny list. |
| X-5 | `AI-NATIVE-PLATFORM-PLAN.md:235-236` | dispatch planning "L1"; load sourcing "L0 … no data"; McLeod accepts no writes from 360 | pointer to this plan |
| X-6 | `MCLEOD-API-KIT-PLAN.md:114-119` (Q-MK1, recommended (a)); `v2/T2-transport.md:17` (D-MKT1/D-MKT2) | the office machine pulls queued writes and calls `/ws` on the office network | **Not edited yet.** D-DSW15 states the owner's 2026-12-09 direction for this plan's two operations; whether the API Kit's own writes follow is Q-DSW10, and neither document changes before U24 is answered. |

**On the owner's-words rule.** `RE-RULINGS.md:8-10` says a ruling that is the owner's own quoted sentence needs
the owner's own new sentence, and that "go ahead" is not enough. It applies that label to one row (R-9, hiring).
D-LMR1 rests on an owner quote (`LOADS-MIRROR-PLAN.md:14-16`) and is not labelled. This file records exactly
what was asked and answered on 2026-12-08 and treats it as the ruling. If Alex Lockwood's written OK (U7) asks
for the owner's own sentence, that is Q-DSW1.

**Rulings this plan keeps and must not be read as changing:**
- **D-MK5, no money writes** — vouchers, tolls, deductions, settlements, billing. An order's agreed rate is a
  field of the order; whether 360 may send it is Q-DSW3.
- **D-LMR5** — a load reaches a driver only when the office presses Dispatch → Send. Unchanged (Q-DSW8).
- **D-BMR4, D-BMR7, D-BMR11** — a dispatcher's mailbox: no attachments, no stored body, the broker's text never
  reaches the model. Unchanged; §5.1 routes around none of them (Q-DSW2).
- **D-MK2's "never SQL"** and every lock of D-MK6 – D-MK14, D-MK34 – D-MK37.
- **D-ORC57** — no new pages.

---

## 4. Decisions

- **D-DSW1. Three workers on the existing harness; the engine does not change.** `load_booking`, `load_search`,
  `truck_planning`. Each is the four parts of D-ORC60: a detector, a card and prompt, tools, replay fixtures. An
  engine gap found on the way is an engine step in the orchestrator plan, not done inline.
- **D-DSW2. The booking is captured first.** `load_booking` is built before `load_search` leaves Shadow, because
  M4 and M5 say McLeod does not know a truck is booked until late, and a proposal for a booked truck is the
  failure a dispatcher forgives least. A drafted order counts as "this truck has a next load" for the other two
  workers from the moment it is drafted, before McLeod has it.
- **D-DSW3. The dispatcher approves every order 360 writes to McLeod** (owner, 2026-12-08). The approval kind is
  `record_approval` (D-RW41): the approval is a fact on the draft's own record — the person, the draft's version
  and the permission that allowed it — and the write refuses without it. There is no switch position in which an
  order is created unapproved.
- **D-DSW4. One writer per table, still.** The draft is its own record (`load_order_drafts`, module `loads`), not
  a `loads` row. On approval 360 asks McLeod to create the order; the mirror brings the load into `loads` within
  about a minute; the draft is then linked to it by the order id McLeod returned. 360 never inserts a `loads` row
  for a McLeod load, so D-LMR1's reason — two authors of one load — does not come back.
- **D-DSW5. Every McLeod write goes through the API Kit's write pipeline**, as two new operations in
  `packages/shared/src/mcleodWriteOperations.ts`: `order_create` and `movement_assign`. They obey D-MK6 – D-MK14:
  evidence first, switches off/test/canary/live per org × operation × company set only from the platform console,
  a separate write token, and **a create whose outcome is unknown is never re-sent** (D-MK10): the office decides,
  after 360 has looked the order up in McLeod. Before every `order_create`, 360 searches McLeod for an order that
  already carries this customer and this reference; how that search is keyed is U5.
- **D-DSW6. AI reads and judges; code checks and writes** (D-ORC46). The model reads the rate confirmation, plans
  where to search, weighs the loads that passed the rules, and proposes the truck. Code owns everything that has
  a right answer: hours-of-service arithmetic, equipment and endorsement fit, weight, appointment feasibility,
  distances, sums, duplicates, and every figure a person sees (D-ORC52, D-ORC70: figures reach a screen through
  slots filled by code, never as text the model wrote).
- **D-DSW7. Outside text is data.** A rate confirmation and a load posting are untrusted text. They are read by a
  reader that holds no write tool (D-AIN8), and what leaves that reader is a typed record, never prose.
- **D-DSW8. The checker** (§6) runs before anything is shown or written. A proposal or a draft that fails a check
  is not shown as a proposal; it is shown, where a person must act, as "could not finish" with the check that said no.
- **D-DSW9. Load sources: an API we are licensed to call, or mail we are allowed to read. Never a portal robot.**
  DAT's terms name "bot, AI agent, spider, a browser extension" as prohibited automated access (research doc §2;
  dat.com terms, read 2026-12-08). Credentials belong to each company; results stay inside that company; postings
  are kept days, not months; searches are started by an event (a truck coming free, a dispatcher opening a
  truck), not by a timer, until each source's own limits are known in writing (U14).
- **D-DSW10. Licensed map content never reaches the model.** HERE's licence forbids it
  (`REPAIR-WORKER-PLAN.md:238`). The model ranks on 360's own estimate (`boardMiles`); code fills the routed miles
  and time into the slots a person reads, and the hard rules use the routed figures.
- **D-DSW11. No new pages** (D-ORC57). Search results show on the truck's row and drawer of the Dispatch board.
  A draft waiting for approval shows where loads already live (Q-DSW5). What a worker could not finish is a
  Follow-ups desk row and the bell.
- **D-DSW12. Built switched off; Shadow before on; correctness shown offline first.** Each worker's answer key
  is McLeod's own record of what the dispatcher did (§5). D-ORC59 holds unchanged: replay, at least 3 Shadow days
  with zero wrong facts, and a labelled set at 90% agreement, before a worker's switch may go `on`.
- **D-DSW14. A rule with no data behind it fails closed.** Where 360 does not hold the fact a hard rule needs,
  the rule answers "no", never "unknown, so allowed". Today that is every hazmat, tanker and TWIC load (M9):
  `load_search` does not show one, and `load_booking` marks such a draft for the dispatcher instead of proposing a
  driver, until endorsements are on the drivers' files (Q-DSW9).
- **D-DSW13. Nothing here contacts a broker.** No call, no e-mail, no offer, no book-now through an API. The
  owner set calls aside "not now"; offers and book-now are the same act by another channel and wait with it.
- **D-DSW15. New McLeod work goes through McLeod's API straight from our servers; the connector in the office
  stays exactly as it is** (owner direction, 2026-12-09: "keep connector as is and all other things to set with
  API and not have anything to do with this VM and Alex. Only existing things to stay there"). The connector keeps
  its SQL reads and gains nothing. `order_create` and `movement_assign` are sent by the worker on AWS, from the
  one fixed address every 360 container already leaves from. **This decision stands on a fact we do not have
  (U24):** McLeod documents two ways to reach its API — Cloud-Hosted through its Innovation Hub (a tenant header
  and an API key, called from anywhere) and Direct-Hosted on the customer's own private server address
  (`MCLEOD-API-KIT-PLAN.md:25`). What was bought and asked for so far is Direct-Hosted, which listens inside
  the office network, where the office machine is outbound-only and nothing comes in (`:33`). Three outcomes:
  (a) Cloud-Hosted is available to a self-hosted 22.1 customer → the direction holds whole, with no office
  machine and no office network change; (b) only Direct-Hosted → our servers reach it only if the office
  firewall admits our one address to that one port, which is a change to the 2026-09-24 "nothing inbound" term
  and is IT's to make, once; (c) neither → the API Kit plan's route through the office machine (Q-MK1 (a)) is
  the only one left, and the owner rules again. Until U24 is answered no transport is built; everything before
  the transport (the draft, the checks, the write pipeline's tables and switches) is the same in all three.

---

## 5. The three workers

### 5.1 `load_booking` — the rate confirmation becomes a McLeod order

| | |
|---|---|
| **Trigger** | A rate confirmation arrives where 360 is allowed to read it (Q-DSW2). |
| **The model reads** | The document only: broker, their load number, pickup and delivery places and appointment windows, commodity, weight, equipment, the rate and each accessorial, special instructions. |
| **Code does** | Matches the broker to a McLeod customer code and each stop to a McLeod location code, from what the mirror already holds; checks the arithmetic (line haul + accessorials = total); looks for an order that already exists; asks `truck_planning` for the truck; fills the draft. |
| **Checks before the dispatcher sees it** | §6, rows 1–6. |
| **A person sees** | The draft, each field beside the part of the document it was read from, with the fields that failed a check marked. The dispatcher corrects, approves or rejects. |
| **On approval** | `order_create`, read back, then `movement_assign` (D-DSW5). The mirror brings the load in. |
| **Answer key for replay** | The order as the dispatcher keyed it, which the mirror already holds for every load: customer, stops, appointments, commodity, weight, charges. A read is right when it equals the keyed order field by field. |
| **Until McLeod's API is live** | The worker runs in Shadow: it drafts, and 360 compares the draft with what was keyed. That measures the reader on every real load with no write, and it already tells the other two workers that the truck is booked (D-DSW2). |

What is **not known** and decides the shape of this worker: how rate confirmations reach us by broker, and how
many loads arrive as an EDI tender that McLeod turns into an order with no keying at all (U12); the fields
McLeod requires to create an order (U2); what happens when the broker or a stop is not yet in McLeod (U3); and
there is no corpus of rate confirmations to measure a reader on (U13).

### 5.2 `load_search` — loads for a truck that is coming free

| | |
|---|---|
| **Trigger** | A truck whose free time is inside the search window and which has no next load — in McLeod **or** as a draft (D-DSW2) — or a dispatcher opening that truck. |
| **The model does** | Plans the search (where to look, how far, whether to look for a load out of the likely destination as well), reads each posting's free text (tarps, team required, TWIC, "no reefers"), and ranks the loads that passed the rules. |
| **Code does** | Calls the source adapters; normalises to one `ExternalLoad` contract (research doc §3.2); applies the hard rules; computes miles, time, revenue per total mile, and how the load ends against home time. |
| **Hard rules (code, never the model's judgement)** | The driver can legally reach the pickup and make the delivery on the clocks (team clocks combined); the trailer type and length fit; weight fits; a hazmat, tanker or TWIC load needs the endorsement on file; the truck and trailer are not due in the shop or out of service before delivery; the driver's CDL and medical card do not expire before delivery; the broker passes §6 row 9. |
| **Checks before display** | §6, rows 1, 2, 7–10. |
| **A person sees** | On the truck's drawer: at most five loads, each with the reason, the figures, when it was last confirmed posted, and the broker's phone number. |
| **Answer key for replay** | For each past turn, what the dispatcher actually booked next for that truck. It measures whether the booked lane was among the loads the worker would have shown; it cannot measure loads that were never searched, and rates need the history backfill (§2.3). |
| **Recorded** | Shown, opened, called, booked, dismissed (with a reason) — our own append-only record, which is what the ranking is judged against after launch. |

### 5.3 `truck_planning` — which truck and driver

| | |
|---|---|
| **Trigger** | A new draft from `load_booking`; an uncovered McLeod load; a truck falling late for its next load; a driver's home time coming due. |
| **The model does** | Weighs the candidates that passed the rules: empty miles, the wait, home time, the driver's hours left after delivery, the shop date. |
| **Code does** | The same hard rules as §5.2, from the same shared functions, so a search proposal and a planning proposal can never disagree about what is legal. |
| **A person sees** | The proposed truck, driver and trailer on the draft; on a re-plan, a Follow-ups desk row naming the load at risk and the trucks that could take it. |
| **Writes** | None of its own. An assignment is written only as part of an approved draft (D-DSW3). Re-assigning an order that already exists in McLeod is not in this plan (X-3). |
| **Answer key for replay** | The truck the dispatcher actually assigned, on McLeod's planned movements. |

---

## 6. The checker — what "100% safe" means here, and what it cannot mean

One module, run by code, in front of every proposal and every draft. It holds no model.

| # | Check | Applies to |
|---|---|---|
| 1 | Every figure shown was computed by code from a stored source row, and names that row. | all |
| 2 | Every fact the model cited was read in this turn (`validateFinal`). | all |
| 3 | The document's own arithmetic holds; a digital PDF's text layer agrees with the read (`textLayerWitness`). | booking |
| 4 | The broker resolves to exactly one McLeod customer, and each stop to a location, or the field is marked for the dispatcher. | booking |
| 5 | No order with this customer and reference already exists in McLeod or as another draft. | booking |
| 6 | The proposed truck, driver and trailer pass the hard rules at the appointment times on the document. | booking, planning |
| 7 | The hard rules of §5.2, re-run on the final list, on routed miles and time. | search, planning |
| 8 | The load was re-read from its source within the freshness window; the time of that read is shown. | search |
| 9 | The broker's operating authority is active and its bond is on file with FMCSA, and it is not on our own hold list. | search |
| 10 | The inputs were fresh: hours clocks under 15 minutes old, a position, a free time that is not a stale estimate. A stale input removes the proposal; it is never shown with a warning instead. | search, planning |

**What this guarantees:** no proposal that breaks a rule we wrote down; no figure the model invented; no order
written to McLeod that a dispatcher did not approve; no order written twice by 360 without a person deciding.

**What it cannot guarantee, and the plan does not claim:** that a posted load is still available when the
dispatcher calls; that the posted rate is the rate the broker will sign; that a broker with active authority is
honest; that a rule nobody wrote down was not broken. The first three are shown as what they are (the time of the
last check; "posted rate"; authority status and our own history with the broker).

A second model reading the same document is used in one place only: the rate confirmation, as BOLs are read
twice today. A model checking a model's ranking is not a check and is not used.

---

## 7. Facts we do not have

Nothing in §9 is built on the expected answer to any of these.

| # | Fact | Who answers, and how | Blocks |
|---|---|---|---|
| U1 | Is McLeod's API (`/ws`) enabled on our 22.1, and do `PUT /orders/create` and `POST /dispatch/assign/{movementId}` exist there? Both are known only from another customer's public documentation, of unknown version (`MCLEOD-API-SURFACE-2026-11-19.md:5-9`). | McLeod; then MK0 discovery on our own `/ws/docs` (API Kit plan T-6) | every write |
| U2 | The fields an order needs: required fields, how stops, appointments, the rate, accessorials, reference numbers, commodity and equipment go in the body; whether `GET /orders/new` exists. No document of ours holds them. | our own `/ws/docs`; a create on a test company | DSW-B5 |
| U3 | Customers and locations through the API: search, create, what a create does when the broker or the stop is new to McLeod, and how a credit hold shows. Not in any document of ours. | our own `/ws/docs`; McLeod | DSW-B2, B5 |
| U4 | Does creating an order create its movement, and what ids come back? One order can be several movements (`LOADS-GO-LIVE-PLAN.md:674`). | test company | DSW-B5 |
| U5 | Does McLeod refuse or accept a second order with the same customer and reference? How do we search for one? | test company | DSW-B5 |
| U6 | A write-capable test company. Asked for in the unsent draft; none exists (`MCLEOD-API-KIT-PLAN-V2.md:133`). | McLeod or Alex Tzakov | every switch above `off` |
| U7 | Alex Lockwood's written OK, now including order creation and assignment, and his conditions. His September terms were SELECT-only. | Alex Lockwood | every write |
| U8 | Price and limits: the quoted ~$750 a month was verbal; call limits are unknown; whether McLeod's own "AI order creation" interface (sold through certified partners) is available on 22.1, at what price, and whether our own use needs certification. | McLeod | Q-DSW6 |
| U9 | Does LoadMaster user security apply to `/ws` calls (API Kit Q-7)? | McLeod | the integration user's profile |
| U10 | What an API-created order sets off in McLeod: billing status, EDI replies, service-failure or audit records, who it shows as "entered by". | Alex Tzakov on the test company | the canary |
| U11 | McLeod's own entry time of an order against its pickup (confirms or corrects M4, M5). `orders.ordered_date` is already readable by the connector's lumper query. | one read-only query from the office network | nothing; orders §9 only |
| U12 | How a rate confirmation reaches us, by broker (PDF by e-mail, a portal download, an EDI tender), and the share of loads McLeod creates from an EDI tender with no keying. One sample exists: of 256 lumper orders in 2026, 81 had an inbound tender (`LUMPER-REVISED-RC-PLAN.md`, 2026-11-18). | the dispatchers; one read-only count on `edi_order` | DSW-B1's scope |
| U13 | How well a reader reads our brokers' rate confirmations. There is no corpus: the copies are in dispatcher mailboxes (closed by D-BMR4) and in McLeod Imaging (grant not run). | DSW-B0 | DSW-B3 |
| U14 | DAT: whether our plan includes API access, the Connexion service, a certification step, the search limit that applies to API use (its product schedule states 500 searches per user per month for DAT One, read 2026-12-08), and written terms for an AI reading the results. | DAT developer support and our rep, in writing | DAT adapter |
| U15 | C.H. Robinson: credentials, limits, sandbox. | CHR carrier rep | CHR adapter |
| U16 | Truckstop: API on our subscription, an Integration ID. | Truckstop | Truckstop adapter |
| U17 | Echo, Arrive, J.B. Hunt, ArcBest, Parade: whether a carrier API or partner access is offered to us. | each rep | those adapters |
| U18 | FMCSA's authority and bond lookup: the exact service, its key, its limits, its freshness. | FMCSA's developer page | §6 row 9 |
| U19 | Who books and who keys, per dispatcher; how a dispatcher knows today that a truck is verbally booked; who covers weekends (M2). | the dispatch manager | §5 screens; Q-DSW5 |
| U20 | The cost of a worker turn at our volume. Measured in Shadow under the existing daily cap; not estimated here. | Shadow | the `on` decision |
| U21 | Whether the load-rates history backfill can run now, and how far back it reaches. | `LOAD-RATES-PLAN.md` Part C | rate figures in §5.2 |
| U22 | ~~How many active drivers hold each endorsement and a TWIC in `certifications`.~~ **Answered 2026-12-08: none (M9).** What remains unknown is where the endorsements are recorded at all (the paper DQ file, McLeod, nowhere). | the safety office | lifting D-DSW14 |
| U24 | How our servers can reach McLeod's API without the office machine: whether the Cloud-Hosted form is available to a self-hosted LoadMaster 22.1 customer, what it costs, whether it carries order creation and assignment, and how it reaches our McLeod data; failing that, whether Direct-Hosted `/ws` may be opened to one outside address. | McLeod (first), then IT for the firewall only if the answer is Direct-Hosted | D-DSW15; every McLeod write and read through the API |
| U23 | McLeod broker identity: whether McLeod's `customer` holds an MC or DOT number, and under which column. Our grant shows five columns. | Alex Tzakov | §6 row 9 for brokers we already haul for |

---

## 8. What we ask, of whom — one complete list each

Each outside party is asked once, completely (the owner's standing rule for IT requests, 2026-11-16). DSW-0
writes the messages; the owner sends them. No host, login or address is written in this repository (D-MK14).

- **McLeod** (rewrites `v2/MCLEOD-MESSAGE-DRAFT.md`): everything the draft asks today, and: order creation and
  assignment added to the operations the integration user must reach, with their reads (orders, customers,
  locations); "order entry" removed from the deny list; U2 – U5 as questions; U8 (price for the wider use, limits,
  the AI order-creation interface on 22.1); U9.
- **Alex Lockwood** (rewrites `v2/ALEX-MESSAGE-DRAFT.md` item 1 and item 4): the written OK, with two more
  writes — "(f) create an order from a rate confirmation, after the dispatcher approves it in Silvicom 360; (g)
  assign the truck, driver and trailer to that order" — and the security profile without the order-entry denial.
- **Alex Tzakov:** the connector visit the API Kit plan already needs (CU-1); U10 on the test company; U11, U12
  and U23 as read-only questions answered in the same visit; the state of the Imaging grant.
- **How D-DSW15 changes the three lists above** (2026-12-09). McLeod's message gains U24 as its first question,
  and asks McLeod, not us, to stand up the test company (U6) and to say what a created order sets off (U10).
  If U24 comes back (a), nothing in this plan is asked of Alex Tzakov: U12 and U23 are read through the API's
  own order and customer reads, U11 stays open, and the Imaging grant matters only if Q-DSW2 is ruled that way.
  If it comes back (b), one item goes to IT and no other: admit one address to one port. Alex Lockwood's
  written OK (U7) is a separate matter from the network path and is Q-DSW10.
- **Microsoft 365 admin:** one mailbox for rate confirmations added to the gateway's mail group, if Q-DSW2 is
  ruled (a); nothing else new.
- **Load sources:** the research doc's LS0 list, one message per company — CHR credentials; DAT service account,
  Connexion, certification, limits and AI terms in writing (U14); Truckstop Integration ID; the API question to
  Echo, Arrive, J.B. Hunt and ArcBest; the partner application to Parade.
- **The owner:** Q-DSW1 – Q-DSW10; a sample of rate confirmations (DSW-B0); the go-live contact (API Kit Q-9);
  dispatcher logins and their McLeod links (M7), since an approval needs a person.

---

## 9. Steps

`Gate` is what must be **true and recorded**, not expected. Lanes: **0** outside asks · **B** booking ·
**T** McLeod transport (the API Kit plan's rows, unchanged) · **S** search · **P** planning and data fixes.

| Step | Lane | What | Gate |
|---|---|---|---|
| **DSW-0a** | 0 | Rewrite the two McLeod messages (X-4) and write Alex Tzakov's list; owner sends | this plan merged |
| **DSW-0b** | 0 | Load-source access requests (LS0), one per company; owner sends | — |
| **DSW-0c** | 0 | Read-only answers we can get ourselves: U11, U12 (count), U21 | office network for U11/U12 |
| **DSW-P0a** | P | The board's free time: credit rest already taken; team clocks combined (§2.3) | — |
| **DSW-P0b** | P | Trailer type: map McLeod's codes that have one meaning; list the rest for the office | — |
| **DSW-P0c** | P | Load-rates history backfill, if U21 says it can run | U21 |
| **DSW-B0** | B | A corpus of rate confirmations, anonymised by the repo's fixture rule, each paired with its keyed order | Q-DSW2; owner's sample |
| **DSW-B1** | B | Profile `rate_confirmation` in document reading (its own migration, as 0735), two readers, the three witnesses | B0 |
| **DSW-B2** | B | The draft: shared contract, `load_order_drafts` (new table, row level security on), customer and location matching from mirror data | U12 for scope |
| **DSW-B3** | B | `load_booking` in **Shadow**: draft against keyed order, field by field, daily | B1, B2 |
| **DSW-B4** | B | The approval screen on an existing page, with the design check (desk and phone, in the PR) | Q-DSW5; B2 |
| **DSW-T** | T | API Kit rows T-1 – T-8, CU-1, T-6 (MK0 discovery) — as that plan orders them | its own gates; U1, U6, U7 |
| **DSW-B5** | B | Operations `order_create`, `movement_assign` in the write pipeline; look-up before create | T-4 merged; U2 – U5 answered on our own docs |
| **DSW-B6** | B | Proving run on the test company; then §3's replacement texts appended | U6, U7, U10; B5 |
| **DSW-B7** | B | Canary (named dispatchers, named customers) → live | B6; D-ORC59 on B3; Q-9 contact |
| **DSW-S1** | S | `ExternalLoad` contract, per-company credentials, the first adapter | the first source's credentials in hand (U15 or another) |
| **DSW-S2** | S | The hard rules as shared pure functions, used by S and P alike | P0a |
| **DSW-S3** | S | `load_search` card, prompt, tools, replay fixtures; the checker (§6) | S1, S2 |
| **DSW-S4** | S | `load_search` in **Shadow** (nothing shown): would-have-shown against actually booked | S3; B3 running (D-DSW2) |
| **DSW-S5** | S | The drawer section, with the design check; feedback recorded | S4 passes D-ORC59; U18 for row 9 |
| **DSW-S6** | S | Further adapters, each as its access arrives | each source's written terms |
| **DSW-P1** | P | `truck_planning`: proposal on the draft; replay against McLeod's assignments | S2; B2 |
| **DSW-P2** | P | Re-plan rows on the Follow-ups desk | P1; P0a measured again |

**What can be finished without any outside answer:** DSW-0a – 0c, P0a, P0b, B2, S2, and the API Kit rows that
need no McLeod (T-1 – T-5, T-7). **What two weeks cannot contain, whatever we build:** any McLeod write (U1, U6,
U7 and a proving run), and any search on a source that has not given us a credential. The owner's "couple of
weeks" is the right horizon for the first group and for B1 – B3 if a sample of rate confirmations arrives in
the first days; it is not a date this plan can give for B6, B7 or S5.

**Where it is checked.** Staging has no McLeod feed (`MCLEOD-API-KIT-PLAN-V2.md:153-155`), so a staging check of
these workers is a schema and route check. Behaviour is checked by replay in CI and by Shadow in production.

---

## 10. Open questions for the owner

| # | Question | Recommendation |
|---|---|---|
| Q-DSW1 | If Alex Lockwood asks for it: your own sentence reversing "McLeod is where a load is created, dispatched and changed". | Give it when asked; the 2026-12-08 confirmation is on file meanwhile. |
| Q-DSW2 | Where does 360 read rate confirmations? (a) one new mailbox that dispatchers forward to or brokers copy, added to the gateway list with its own purpose; (b) the dispatchers' own mailboxes, lifting D-BMR4 for rate confirmations; (c) the dispatcher drops the PDF on the load screen. | (a) and (c) now: no ruling is reversed and no dispatcher mailbox is opened. (b) only after (a) has run, as its own ruling. |
| Q-DSW3 | May the order 360 creates carry the agreed rate and accessorials? D-MK5 forbids money writes; an order with no rate leaves billing to key it. | Yes, as a field of the order, read from the document and approved by the dispatcher; D-MK5 stays for everything else. |
| Q-DSW4 | Load rates are hidden from dispatchers in 360 today (`dispatch.load_rates` is admin-only, D-RATE6). May a dispatcher see the rate on the draft of a load they booked? | Yes, on their own drafts only. |
| Q-DSW5 | Where does a draft wait for approval? | On the Loads page, as one more queue beside the existing ones, and on the truck's drawer; decided with the design reference, not here. |
| Q-DSW6 | Build the rate-confirmation reader ourselves, or buy McLeod's partner product? | Decide when U8 is answered. Build B0 – B3 meanwhile: they cost no outside money and give the number that makes the comparison honest. |
| Q-DSW7 | Which trucks and dispatchers are the pilot? | Two dispatchers who use 360 weekly and their fleets (M7), named by the dispatch manager. |
| Q-DSW8 | After 360 creates and assigns an order, does it also Send it to the driver? | No: D-LMR5 stays, and one driver has the app (M8). Revisit when the driver app is in drivers' hands. |
| Q-DSW9 | No driver has an endorsement or TWIC on file in 360 (M9). Who records them, and from what paper? | The safety office enters them on the driver's file from the CDL copy already held; until then hazmat, tanker and TWIC loads are left to the dispatcher (D-DSW14). |
| Q-DSW10 | Two things D-DSW15 leaves open. (1) Is Alex Lockwood's written OK still required before 360 writes to McLeod through the API, or is that the owner's decision alone? He set the 2026-09-24 terms for the SQL login and the office machine; the API is a product the company bought from McLeod. (2) Do the API Kit plan's own writes (stop times, papers, hire, medical card) move to the same direct route? | (1) The owner decides, and IT is told in writing what 360 will write and through what, so nobody learns it from an audit log. (2) Yes, one route for every write; two routes is two things to keep working. Both wait for U24. |

---

## 11. How we will know it works

Counted weekly, from records that already exist or that §5 creates. Reporting is not the goal (owner, 2026-12-06);
these are the numbers that say whether the workers took work away.

| Measure | Today | Source |
|---|---|---|
| Orders created in McLeod by 360, and the share approved without a correction | 0 | `mcleod_write_requests`, the draft's versions |
| Share of turns where the next load is known before the truck delivers | 34% (M5) | drafts + mirror |
| Loads first known at or after their pickup time | 49% (M4) | drafts + mirror |
| Median wait between loads; mean empty leg | 7.5 h; 113 mi (M3) | mirror |
| Proposals shown → called → booked | — | §5.2's record |
| Proposals removed by the checker, by check | — | §6 |
| Wrong facts in Shadow; fallbacks; model cost per day | — | the engine's own figures |

---

## 12. What this plan does not do

- Call, e-mail or message a broker; make an offer; book through an API (D-DSW13).
- Track and trace. Broker update drafts are `docs/plans/dispatch-loads/BROKER-MAIL-READER-PLAN.md`.
- Edit, cancel or re-assign an order that already exists in McLeod.
- Send a load to a driver (D-LMR5).
- Post our trucks to a load board.
- Any money write beyond the rate on a created order, and that only if Q-DSW3 is ruled yes.
- Copy a load board, or keep its postings.

## Re-ruling, 2026-12-09 — the dispatcher's mailbox is no longer closed to the workers

§3 listed D-BMR4, D-BMR7 and D-BMR11 as "unchanged". On 2026-12-09 the owner ruled that the email's text is
shown and read by a worker (`dispatch-loads/BROKER-MAIL-WORKER-PLAN.md` §3, X-1–X-4, X-7). So Q-DSW2's
option (b), reading rate confirmations in the dispatcher's own mailbox, is open again. It is not chosen
yet: the broker-mail worker attaches only a revised RC for an open lumper case (D-BMW6). Rate confirmations
for `load_booking` stay Q-DSW2's answer. The broker-mail worker's `blnum` matching (D-BMW3) is the same
match `load_booking` needs to find an existing order. Build it once, in the broker-mail door, and
reuse it.
