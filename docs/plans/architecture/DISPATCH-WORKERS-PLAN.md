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

**Owner direction, 2026-12-09 (spelling and punctuation normalised, words unchanged):** *"I think we should
plan this little bit more complex to secure precision and reliability: research layer, checking layer, logical
layer, and I think we should create smaller and more precise workers that will be precisely orchestrated in our
orchestrator layer."* Asked whether the plan should be rewritten in that structure: *"Yes, rewrite it."* §0, §2.4, D-DSW1,
D-DSW16 – D-DSW22, §5, §6 and §9 were rewritten that day for it. The first version's three workers are now three
flows of small units. Asked the same day whether the angles a dispatcher weighs that this plan lacked, and the
path to an autonomous dispatcher, should be added: *"Yes, add them."* Those are §13 and §14.

**Owner direction, 2026-12-09, on settings and the market:** a settings layer and settings pages are wanted, *"so
we can have control and optionality to set some parameters for this workers and orchestrators"*; and, of a first
proposal that listed a minimum rate and excluded regions among them: *"We can't set permanent parameters about
regions and money, because this is not dictated by us and it is decided by market. That is why I have mentioned
intelligence and that we need system that will follow trends and market on daily-weekly-monthly base."* Those
are §15 (the market layer) and §16 (settings).

**The zero-assumption rule of this file.** Every statement is one of three kinds and says which:
**measured** (a number read from production or from code on a named day, with its method and its caveat),
**ruled** (a decision with its ID and date), or **unknown** (listed in §7 with who answers it and what it blocks).
A step that depends on an unknown fact is gated on that fact in §9; it is never built on the expected answer.

IDs in this file: **D-DSW\*** (decisions), **Q-DSW\*** (open questions), **DSW-\*** (steps), **M\*** (measurements),
**U\*** (facts we do not have), **E\*** (facts about the engine, §2.4), **F\*** (findings for the orchestrator plan,
§5.9), and the units **SIG-**, **RES-**, **LOG-**, **JDG-**, **CHK-**, **ACT-** (§5, §6). Progress goes in `orchestrator-log/`, one file per entry, named
`<date>-DSW-<step>-<what>.md`. It never goes in this file's body.

---

## 0. What we build, in one paragraph

Three **flows** — find a load, book a load, plan the truck — each a fixed sequence of small **units** in six
layers. A unit does one job, takes one typed input, gives one typed output, answers "unknown" instead of
guessing, and has its own tests. The orchestrator runs the sequence; no unit calls another.

| Layer | Its job | Made of | Units |
|---|---|---|---|
| 1 Signals | notice that something needs doing | code | 7 |
| 2 Research | gather the facts, one subject each | code, and two AI readers that each answer one question about one text | 14 |
| 3 Logic | rules and arithmetic | pure code | 10 |
| 4 Judgement | choose among what passed | AI, one conversation each | 2 |
| 5 Checking | refuse what is wrong, on facts read again | code | 14 |
| 6 Action | show, draft, write, hand to a person | code | 7 |

54 units, AI in four of them (D-DSW17). The first version of this plan named three workers; those are now the
three flows, and their names remain the three playbooks. This is stage 1 of four on the way to an autonomous
dispatcher (§14); stage 2 adds 19 further units, none of them AI, for what a dispatcher weighs beyond the law, the
equipment and revenue per mile (§13), and a seventh layer of 13 units that follows the market by the day, the week
and the month, so that no worker ever compares a load with a rate or a region a person typed (§15). What a
person does set is in §16.

**Find a load.** For a truck that is coming free and has nothing booked next, 360 searches the load sources we
hold a licence to search, drops every load the truck, the driver or the hours cannot legally and physically
take, ranks the rest, and shows the top few on that truck's row of the Dispatch board with the reason and the
broker's phone number. The dispatcher calls.

**Book a load.** Today a dispatcher books by phone, the broker e-mails a rate confirmation, and the dispatcher
types the order into McLeod and assigns the truck, driver and trailer. 360 reads the rate confirmation, drafts the
order and the assignment, and shows the draft. On the dispatcher's approval, 360 creates the order in McLeod and
assigns it, through McLeod's own API.

**Plan the truck.** 360 proposes which truck and driver take a load — on each drafted order, and again when a
truck runs late, a driver's time off comes near or a unit comes due for the shop.

The dispatcher keeps three jobs: calling to book, tracking and tracing, and dealing with drivers. Nothing in this
plan calls a broker, books a load, negotiates a rate or sends anything to a broker. AI reads and judges. Code
gathers, filters, computes, deduplicates, checks and writes. No new pages.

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

### 1.5 The market moves, and what our own history can say about it

Production, read-only, 2026-12-09. No rate is written here in dollars: this repository is public, and load rates
are admin-only inside 360. Movements are percentages of our own figures.

- **M10 — a rate history exists.** `load_charges` holds line haul and billed miles on 13,036 loads, delivered
  from 2026-03 to 2026-12, about 1,400 – 1,500 a month. No row in it is older than 2026-11-23 by its own
  `updated_at`, so the history was filled in after M2's week. This corrects §2.3 as first written (198 rows on
  2026-11-20) and answers U21.
- **M11 — the rate moves.** Our middle line haul per billed mile, by delivery month, rose 22% from March to
  October 2026. By week over the last twelve weeks, the lowest and the highest weekly figure were 12% apart. On
  the 16 state-to-state lanes that had three or more loads a week in at least six of those weeks, the gap
  between a lane's lowest and highest week was 27% for the middle lane and 57% for the widest tenth.
  *Caveats:* a split order carries its whole total on every leg (D-RATE4); three loads make a noisy week, so
  part of the lane spread is sample size; and the mix of customers changes month to month, so this is our
  freight's price, not the market's.
- **M12 — our own history is dense for under half our freight.** 4,693 loaded loads were delivered in 90 days,
  on 1,015 state-to-state lanes. The 68 lanes with at least one load a week carry 2,001 of them (43%); the 12
  lanes with at least three a week carry 792 (17%). By delivery state it is wide: 44 of 48 states had 13 or more
  deliveries. So a weekly figure of our own exists for a minority of lanes, and for nearly every delivery state.
- **Found, and belongs to the finance lane:** the newest bill in `mcleod_billing` is dated 2026-10-09 (14,156
  bills from 2025-12-12). Nothing in this plan reads that table.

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
- **A per-truck cost per mile.** Not built. D-FLEET1 forbade it until the owner reversed that on 2026-10-19
  (`docs/plans/financial/FINANCE-FLEET-REPORT-PLAN.md:61-63`); the per-truck report is still a proposal
  (`TRUCK-DRIVER-PNL-PLAN.md`). The fleet figure exists (`getFleetReport`).

### 2.3 Exists, and is wrong enough to mislead a worker

Each of these is an input to a proposal. Each is fixed before the worker that reads it leaves Shadow (§9).

- **The free time.** The board's ETA is straight-line distance × 1.2 at 50 mph plus a 10-hour reset, and the
  reset is added even to a driver who is already resting: 90th-percentile error 689 minutes within 4 hours of
  arrival (`DISPATCH-BOARD-PLAN.md:595-649`, measured 2026-11-24/25). The fix is described there and is not on main.
- **Team trucks.** The board reads one driver's clock; `combineTeamLegalDriveMs` exists
  (`packages/shared/src/smartFueling/hos.ts:23`) and the board does not use it.
- **Trailer type.** Only McLeod's `R` maps to `reefer`; `V`, on 184 trailers, is left unmapped on purpose
  (`MCLEOD-FIELD-GAP-PLAN.md:294-306`).
- **Rate history.** ~~`load_charges` covers loads open since 2026-11-20 (198 rows); the history backfill has
  not run.~~ **Corrected 2026-12-09 (M10):** it holds 13,036 loads delivered since 2026-03. It is our own
  freight's price, on a mix of customers that changes, and lane by lane it is thin (M12). There is still no
  benchmark of the market's rate.
- **Hazmat, tanker, TWIC.** `loads.hazmat` is `Y` on 1 of 134,996 McLeod orders
  (`mcleod/tmsLoadIngest.ts:225-228`). **M9 — no endorsement is on file for any driver** (production,
  2026-12-08): `certifications` holds 249 medical-card and 247 CDL rows for drivers, none of kind `endorsement`
  or `twic`, no qualifier on any CDL row, and `drivers` has no endorsement column (only `cdl_class` and
  `cdl_restrictions`). 360 cannot say today which driver may haul hazmat or enter a port (D-DSW14).
- **The trailer on a truck.** McLeod's planned trailer is the truth; the GPS pairing agreed with it on 12 of 114
  trucks (`TRAILER-LINK-PLAN.md`).

### 2.4 What the engine runs today, and what it does not

Read from code on `origin/main`, 2026-12-09. These facts decide the shape of §4 and §5.

- **E1 — a playbook is a code pipeline with at most one AI conversation in it.** `PlaybookRuntime`
  (`apps/api/src/modules/ops/runtime.ts:74-105`): `gather` (code reads the facts), `resolved`, the contract's
  gate, `plan` (the code rule) and an optional `worker`. A worker (`:55-72`) is one system prompt, read tools,
  action tools and an optional `prepare` that reads more facts once per turn.
- **E2 — the model cannot start a read.** A read tool is a projection over facts that `gather` and `prepare`
  already read (`modules/ops/turn/runTurn.ts:156-160`: `readTool.read(read.facts)`). Everything the model may look
  at was fetched by code before the conversation began.
- **E3 — one run, one conversation.** There is no second prompt inside a run and no call by which a run starts
  another playbook's run. Two AI steps are chained today in two ways only, both outside a run: in code, one
  single-question call after another (the ads workers — `modules/ads/compose/composeCreative.ts:155-163`, the
  copy and then its judge), or through a record the next step's detector reads (tires hand a case to repairs:
  `packages/shared/src/ops/playbooks/tireHandoff.ts`, `orchestration/playbooks/repairs/tireDetector.ts:81`).
- **E4 — reads run in parallel only in code.** A `gather` uses `Promise.all`, each source wrapped so that a
  failure becomes an unknown (`orchestration/playbooks/repairs/gather.ts:45, 80`). Inside a conversation, tool
  calls run one after another (`apps/api/src/lib/toolTurn.ts:189`).
- **E5 — limits.** A conversation: 120 seconds in all (`OPS_TURN_DEADLINE_MS`, `turn/runTurn.ts:57`) and 8 tool
  calls unless its card says otherwise (`OPS_DEFAULT_MAX_TOOL_CALLS`, `packages/shared/src/ops/worker.ts:243`).
  A company: $25 of model use a day, all playbooks together (`OPS_AI_DAILY_BUDGET_MICRO_USD`, `:284`).
- **E6 — a code rule is not optional.** `plan` is a required member of the runtime; it is what runs when a
  conversation cannot (D-ORC54), and the worker wakes only after the gate said act (D-ORC68,
  `runtime.ts:50-53`).
- **E7 — switches.** One per company × playbook (off, Shadow, on), lowered per truck by a pilot list and a
  hold-out list, and per action by its risk class (`packages/shared/src/ops/modes.ts:61-69`). There is no switch
  per tool or per unit, and no pilot list of drivers or of dispatchers.
- **E8 — what a run records.** For a read tool, the ids of the facts read (`turn/runTurn.ts:159`), not their
  text; for an action, its input; then the final decision and the turn's cost. The model's own words are not kept.
- **E9 — `validateFinal`** (`turn/runTurn.ts`) checks that every fact the model cited was read in this turn. It
  does not test that the fact supports the sentence it is cited for.
- **E10 — how an AI unit is tested today.** A single-question worker: `EvalWorker`
  (`modules/ads/workers/evalKit.ts:20-43`) — fixtures of two kinds, a real model answer and a "planted" wrong one
  that the worker's own code check must refuse, with a judge and a recorded baseline. A playbook's worker:
  replay — an anonymised corpus, labels, recorded turns and a baseline. Both are required by
  `lint:agent-fixtures` (`.github/workflows/ci.yml:371`). That gate checks the baseline exists under the current
  prompt; it does not read whether the baseline cleared its bar (`scripts/check-agent-fixtures.mjs`).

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
| X-4 | `v2/ALEX-MESSAGE-DRAFT.md` item 1 and item 4 (`:65`); `v2/MCLEOD-MESSAGE-DRAFT.md` items 5 and 6 (`:41`) | the integration user "denies … order entry"; the write list has no order or assignment operation | Both drafts are **not sent**. 2026-12-09 (DSW-0a, `orchestrator-log/2026-12-09-DSW-0a-mcleod-message.md`): the McLeod message was rewritten — the hosting question first (U24), order creation and assignment in, "order entry" out of the deny list; the message to IT is on hold until McLeod answers. |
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
  reaches the model. Unchanged; flow B (§5.7) routes around none of them (Q-DSW2).
- **D-MK2's "never SQL"** and every lock of D-MK6 – D-MK14, D-MK34 – D-MK37.
- **D-ORC57** — no new pages.

---

## 4. Decisions

- **D-DSW1. Three flows of small units on the existing harness; the engine does not change** (rewritten
  2026-12-09; the first version said "three workers"). `load_search`, `load_booking` and `truck_planning` remain
  the three playbooks. Each is the four parts of D-ORC60 — a detector, a card and prompt, tools, replay
  fixtures — and inside it the work is the units of §5. An engine gap found on the way is an engine step in the
  orchestrator plan, not done inline; the ones found while planning are in §5.9.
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
- **D-DSW16. One unit, one job, one contract** (owner, 2026-12-09). A unit has a name, a version, one typed
  input, one typed output and its own tests. It reads its input and the sources its row in §5 names, and it calls
  no other unit: the order of units belongs to the flow (§5.7) and is written in one place. Units of layers 3
  and 5 are pure — no reads, no clock, no randomness — the rule the hazmat engine already lives under.
- **D-DSW17. Smaller units do not mean more AI.** A chain of AI steps multiplies their errors: five steps that
  are each right 95 times in 100 are right together 77 times in 100. So AI sits in exactly four units — two
  readers and two judges — and every other unit is code with one right answer. A reader asks one question of one
  piece of outside text through one forced tool call, and its own code check drops whatever is not found in that
  text. A judge chooses among candidates that code prepared and names them by id; it never writes a load's
  field, a figure or a place.
- **D-DSW18. "Unknown" is an answer, and the flow stops on it.** Every research output is a value or
  `{ unknownWhy }`, the shape the repair research already uses (`packages/shared/src/ops/playbooks/repairsTools.ts`,
  D-RW12). A rule that needs an unknown fact answers no (D-DSW14). A flow whose required unit answered unknown
  does not guess and does not skip the unit: it shows nothing, or hands the case to a person with the unit and
  the reason named (§5.7).
- **D-DSW19. The flow record is the trace.** The engine records the ids of facts a model read, not their text
  (E8). So each flow keeps its own append-only record: one row per unit run — the unit, its version, a hash of
  its input, its output, when, and how long it took. Any proposal or draft can be opened and read back unit by
  unit; replay re-runs any one unit on a stored input; and time per unit is measured there (U25). Two new
  tables (the flow, its unit runs), row level security on, and days of retention for anything that holds a
  posting (D-DSW9).
- **D-DSW20. Units are chained by record, never inside a run** (E3). Layers 1 – 3 run as code before the
  conversation, in the flow's detector and the playbook's `gather`, and write the flow record. The conversation
  reads projections of that record (E2). Booking hands its draft to truck planning the way tires hand a case to
  repairs: a pure shared contract, and the next flow's detector reading the record. No unit asks a model twice,
  and no run starts a run.
- **D-DSW21. Where to search is computed, not judged, in the first build.** LOG-1 builds the search plan from
  the truck's free place and time, the hours, the trailer and the driver's booked time off. An AI strategist in
  front of the search would be a fifth AI unit and a second AI step in one flow (D-DSW17). It is added only if
  Shadow gives the number that argues for it: the share of turns in which the load the dispatcher really booked
  lay outside what LOG-1 searched.
- **D-DSW22. A check is independent by its inputs, and the plan says so.** Layer 5 reads the facts again at
  check time and runs the rules again. That catches a stale input, a posting that changed and a judge that
  altered the list. It does not catch a mistake inside a rule, because it is the same rule; the rule's own
  tests and the replay against what was really hauled are what catch that (§5.8). A second model reading the
  same thing is used in one place only, the rate confirmation.

---

## 5. The units, layer by layer

Kinds. **code**: reads our own tables or an outside API, and has one right answer. **pure**: no reads, no clock,
no randomness. **AI reader**: one forced tool call over one piece of outside text, with a code check on what
comes back. **AI judge**: the playbook's one conversation (E1). **executor**: an action in the capability
registry. "Stands on" names what exists today; "new" means nothing does.

### 5.1 Layer 1 — signals (code)

| Unit | Fires when | Starts | Stands on |
|---|---|---|---|
| SIG-1 `truck_coming_free` | a truck's free time is inside the search window and RES-7 says nothing is next | find a load | `readBoardRows`' `available`, after DSW-P0a |
| SIG-2 `dispatcher_asked` | a dispatcher asks for loads on a truck | find a load, at once | new |
| SIG-3 `rate_confirmation_arrived` | a document arrives where 360 may read it (Q-DSW2) | book a load | the mail gateway's purposes; an upload |
| SIG-4 `draft_needs_truck` | a draft is saved with no assignment | plan the truck | the draft's record (D-DSW20) |
| SIG-5 `load_at_risk` | an assigned truck's arrival falls after the appointment; the driver's booked time off begins before delivery; the unit comes due in the shop before delivery | plan the truck again | the board's free time after P0a; `driver_time_off`; `readUnitMaintenance` |
| SIG-6 `no_longer_needed` | the truck got a next load (in McLeod or as a draft), or a shown posting is gone from its source | withdraws what is shown and closes the flow | RES-7; RES-8 |
| SIG-7 `load_uncovered` | a McLeod load nears its pickup with no truck on it | plan the truck | the mirror — whether it shows such a load at all is U26 |

### 5.2 Layer 2 — research

Every output is a value or `{ unknownWhy }` (D-DSW18). Units of one flow run at the same time (E4).

| Unit | Kind | Answers | Unknown when | Stands on |
|---|---|---|---|---|
| RES-1 `truck_state` | code | position, free place and time, current load, miles left | no position; the free time is a stale estimate | `readBoardRows`, `vehicle_positions` |
| RES-2 `trailer_state` | code | the trailer on the truck, its type and length | McLeod's trailer code has no single meaning (§2.3) | McLeod's planned trailer; DSW-P0b |
| RES-3 `driver_hours` | code | drive, shift and cycle time left; both drivers' for a team | the clock is older than 15 minutes | `driver_hos_clocks`; `combineTeamLegalDriveMs` |
| RES-4 `driver_file` | code | CDL and medical-card expiry; endorsements; TWIC | no row on file — every endorsement today (M9) | `certifications`, `getComplianceOverview` |
| RES-5 `driver_home` | code | home place; booked time off and when it begins | no time off booked is an answer; home has a city and no coordinates (§2.1) | `driver_time_off`, `readLiveHomeTimes` |
| RES-6 `unit_shop` | code | PM due, open work orders, annual inspection, out of service | the unit is not matched in FleetPal | `readUnitMaintenance` |
| RES-7 `booked_state` | code | the truck's next load, in McLeod or as a draft | never: "nothing next" is an answer, and M4/M5 say how often McLeod alone gives it wrongly | the mirror and the drafts (D-DSW2) |
| RES-8 `source_<name>` | code, one unit per source | the postings that answer a search plan, each with the time it was read | that source failed or refused; the other sources carry on | new (research doc §3.2) |
| RES-9 `posting_reader` | AI reader | a posting's free text as typed requirements (tarps, team, TWIC, "no reefers"), each with the words it was read from | the text states none; a requirement whose words are not in the posting is dropped by code | new; the ads Researcher's pattern (E10) |
| RES-10 `rate_confirmation_reader` | AI reader, two independent reads | the document's fields, each with its place on the page | the two reads disagree on that field | document reading; a new profile (DSW-B1) |
| RES-11 `mcleod_lookup` | code | customer codes, location codes, orders that already carry a reference | no match, or more than one | the mirror; later the API's own reads |
| RES-12 `lane_history` | code | our own loads on this lane and for this customer, and what they paid | the lane has too few of our loads in the window (M12) | the mirror; `load_charges` (M10) |
| RES-13 `broker_file` | code | operating authority and bond; our own history with the broker | the FMCSA lookup is not set up (U18); the broker cannot be identified (U23) | new |
| RES-14 `route` | code | routed miles and drive time for one leg | routing failed | HERE; never given to a model (D-DSW10) |

### 5.3 Layer 3 — logic (pure)

| Unit | Computes | From |
|---|---|---|
| LOG-1 `search_plan` | where, when and how far to search: the pickup area and window from the free place, the free time and the hours; the trailer type; a pull toward home when booked time off is near (D-DSW21) | RES-1, 2, 3, 5 |
| LOG-2 `normalise_dedupe` | one `ExternalLoad` per real load across the sources | RES-8 |
| LOG-3 `eligibility` | for each load and each rule: pass or fail, with the fact it used. The rules: the hours reach the pickup and the delivery (team clocks combined); trailer type and length; weight; the endorsement on file for a hazmat, tanker or TWIC load; shop and out-of-service dates before delivery; CDL and medical card valid through delivery | RES-2, 3, 4, 6, 9; LOG-4 |
| LOG-4 `trip_math` | empty miles, loaded miles, drive time, arrival against each appointment window, hours left after delivery — first on 360's own estimate, then on routed figures for the loads still standing | RES-1, 3, 14 |
| LOG-5 `economics` | revenue per total mile; the same beside our own history on the lane, where there is one | LOG-4; RES-12 |
| LOG-6 `home_fit` | where and when the load leaves the driver, against home and booked time off | RES-5; LOG-4 |
| LOG-7 `order_match` | the broker as one McLeod customer; each stop as one McLeod location; or "not matched" | RES-10, 11 |
| LOG-8 `duplicate_order` | whether this customer and reference already exist in McLeod or as a draft | RES-11 |
| LOG-9 `document_arithmetic` | line haul plus accessorials equals the total | RES-10 (`arithmeticWitness`) |
| LOG-10 `truck_candidates` | for one load: the trucks that pass LOG-3 at its appointment times, each with its LOG-4 and LOG-6 figures | RES-1 – 7 |

### 5.4 Layer 4 — judgement (AI, one conversation per run)

| Unit | Playbook | Chooses | May not | The code rule when the model cannot run (E6) |
|---|---|---|---|---|
| JDG-1 `load_ranker` | `load_search` | up to five of the loads LOG-3 passed, in order, each with a reason that cites facts it read; or "none worth showing" | name a load outside that set; write a figure, a place or a rate (those reach the screen through slots filled by code, D-DSW6); see licensed map content | the passed loads in order of revenue per total mile (LOG-5) |
| JDG-2 `truck_planner` | `truck_planning` | one truck, driver and trailer among LOG-10's candidates, with the reason; or a hand-off | name a truck outside the candidates | the candidate with the fewest empty miles that leaves booked time off intact |

`load_booking` has no judge. Its flow is a reader, a match, the checks and a draft; its playbook is a code rule
alone, as the tire playbooks are today (`orchestration/opsRegistry.ts:36-41`).

### 5.5 Layer 5 — checking

§6.

### 5.6 Layer 6 — actions (executors)

Each is an action contract with its risk class and its approval kind; the engine lowers an irreversible action
to "needs approval" whatever the switch says (E7).

| Unit | Does | Risk · approval |
|---|---|---|
| ACT-1 `show_load_proposals` | writes the checked list to the truck's drawer | reversible · none |
| ACT-2 `withdraw_proposals` | removes a shown list (SIG-6, or a check that now fails) | reversible · none |
| ACT-3 `save_order_draft` | saves the draft, each field with its source and each failed check | reversible · none |
| ACT-4 `propose_assignment` | puts the truck, driver and trailer on the draft, or on a re-plan row | reversible · none |
| ACT-5 `create_mcleod_order` | `order_create` through the write pipeline (D-DSW5) | irreversible until McLeod says an order can be voided through the API · `record_approval` (D-DSW3) |
| ACT-6 `assign_mcleod_movement` | `movement_assign` through the write pipeline | irreversible · the same recorded approval |
| ACT-7 `hand_off` | a Follow-ups desk row and the bell, naming the unit that stopped and why | `followups.open_case`, which exists |

What a dispatcher does with a proposal — opened, called, booked, dismissed with a reason — is written by the
screen to our own append-only record. It is not a unit; it is what JDG-1 is judged against after launch.

### 5.7 The three flows

The order is fixed here and nowhere else (D-DSW16). A dot joins units that run at the same time.

**A — find a load** (playbook `load_search`)

```
SIG-1 | SIG-2
  → RES-1 · RES-2 · RES-3 · RES-4 · RES-5 · RES-6 · RES-7
  → LOG-1
  → RES-8, once per source, together
  → LOG-2 → RES-9
  → LOG-4 on our own estimate → LOG-3
  → RES-14 → LOG-4 on routed figures → LOG-3 again        (only the loads still standing)
  → LOG-5 · LOG-6 · RES-12 · RES-13                        (only the loads still standing)
  → JDG-1
  → CHK-1 … CHK-8
  → ACT-1                                   later: SIG-6 → ACT-2
```

It stops, and shows nothing, when RES-1, RES-2 or RES-3 is unknown, when RES-7 finds a next load, when every
source failed, or when no load passed. Each of those is written to the flow record with the unit and the reason
(D-DSW19); none is a row on a dispatcher's desk, because "nothing to show" is not a task. A truck that is shown
nothing for the same reason day after day is counted in §11.

**B — book a load** (playbook `load_booking`)

```
SIG-3
  → RES-10 (two reads) → RES-11
  → LOG-7 · LOG-8 · LOG-9
  → CHK-9 · CHK-10 · CHK-11
  → ACT-3                                   the draft exists; the truck counts as booked (D-DSW2)
  → SIG-4 → flow C → ACT-4
  → the dispatcher corrects, approves or rejects
  → CHK-12 · CHK-13 → ACT-5 → CHK-14 → ACT-6 → CHK-14
```

A field the two reads disagree on, or a broker or stop that did not match, does not stop the flow: the field is
marked on the draft for the dispatcher. It stops with ACT-7 when the document is not a rate confirmation, when
LOG-8 finds the order already exists, or when a write's outcome is unknown (never re-sent, D-MK10). Until
McLeod's API is live the flow ends at ACT-3 in Shadow, and 360 compares each draft with the order the
dispatcher keyed: that measures RES-10 and LOG-7 on every real load with no write.

**C — plan the truck** (playbook `truck_planning`)

```
SIG-4 | SIG-5 | SIG-7
  → RES-1 … RES-7 for the fleet (the board is one read)
  → LOG-4 → LOG-10 → LOG-6
  → JDG-2
  → CHK-4 · CHK-6 · CHK-12
  → ACT-4, or ACT-7 when no truck passes
```

It writes nothing to McLeod of its own: an assignment is written only as part of an approved draft (D-DSW3).
Re-assigning an order that already exists in McLeod is not in this plan (X-3); for SIG-5 and SIG-7 the result
is a Follow-ups row naming the load and the trucks that could take it.

**Where each layer runs on the engine** (D-DSW20; E1 – E4):

| Layer | Runs as |
|---|---|
| 1 | the flow's detector, as the idling and tire detectors do: it opens the flow record and the run |
| 2 and 3 | the playbook's `gather` and the worker's `prepare`: code, in parallel, each unit's output written to the flow record. A unit runs again only when its stored output is older than its freshness window, so a re-check does not search a load source twice |
| RES-9, RES-10 | single forced tool calls made by code inside that stage; RES-10 inside document reading's own job |
| 4 | the worker's one conversation; its read tools are projections of the flow record (E2) |
| 5 | the action's executor, as its first act, and as its precheck in Shadow; CHK-2 is the engine's `validateFinal` |
| 6 | executors in the capability registry, through the runner's one action path |

### 5.8 How each kind of unit is proven before it touches a real load

| Kind | Proof | Answer key |
|---|---|---|
| code (research) | tests on recorded source rows; every "unknown" branch has its own test | the source rows |
| pure (logic) | a table test per rule with each boundary; and replay over the mirror: a load a truck really hauled should pass LOG-3 for that truck, so each failure is a rule that is wrong or a fact we do not hold, and is listed | McLeod's record of what was hauled, for the rules whose inputs we keep history of (U28) |
| AI reader | the single-question kit (E10): real answers and planted wrong ones, a baseline | RES-10: the order as keyed; RES-9: postings labelled by hand |
| AI judge | the playbook replay (E10), then D-ORC59 | JDG-1: what the dispatcher booked next for that truck; JDG-2: the truck the dispatcher assigned |
| check | one planted violation per check, which must be refused, and one clean case, which must pass | the planted case |
| executor | recorder tests; for ACT-5 and ACT-6, the proving run on McLeod's test company | McLeod's read-back |

JDG-1's key has a limit that the first version already stated and that stands: it measures whether the booked
lane was among the loads the flow would have shown. It cannot measure loads that were never searched.

### 5.9 Found while planning, and belongs to the orchestrator plan

Named, not fixed here (D-DSW1).

- **F1.** `lint:agent-fixtures` does not read whether a baseline cleared its bar (E10). A worker can pass CI
  with a recorded baseline that failed.
- **F2.** The single-question test kit lives inside the ads module (`modules/ads/workers/evalKit.ts`). RES-9
  needs it from another module, and a module does not import another's internals, so it moves to a shared
  place first, unchanged (DSW-E1).
- **F3.** There is no pilot list by dispatcher (E7). The pilot of these flows is named as trucks (Q-DSW7).
- **F4.** The $25 a day is one budget for every playbook of a company (E5). What these flows cost is not
  known (U20); they share that budget with idling, tires and repairs until it is.
- **F5.** A worker's settings page has no standard place for the worker's own settings card (§16.4, D-DSW26).
  The dispatch cards are the first; the repair workers will want the same.

---

## 6. The checker — what "100% safe" means here, and what it cannot mean

Layer 5. One module, run by code, in front of every proposal, every draft and every write. It holds no model.

| # | Check | Flow |
|---|---|---|
| CHK-1 | Every figure shown was computed by code from a stored row, and names that row. | all |
| CHK-2 | Every fact the judge cited was read in this turn (`validateFinal`). It does not test that the fact supports the sentence (E9), which is why a reason is shown beside its facts and no figure comes from the judge. | A, C |
| CHK-3 | The judge's list is a subset, by id, of what LOG-3 passed: nothing added, no field changed. | A, C |
| CHK-4 | The hard rules, run again on facts read at check time and on routed miles and time. | A, C |
| CHK-5 | Each posting was read again from its source inside the freshness window; the time of that read is shown. | A |
| CHK-6 | Our own inputs are fresh: hours clocks under 15 minutes old, a position, a free time that is not a stale estimate. A stale input removes the proposal; it is never shown with a warning instead. | A, C |
| CHK-7 | The broker's operating authority is active and its bond is on file with FMCSA. 360 keeps no hold list of brokers today (§2.2); when it does, that list joins this check. | A |
| CHK-8 | The truck still has nothing next: RES-7 read again at the moment of showing. | A |
| CHK-9 | The document: its arithmetic holds, the two reads agree, and a digital PDF's text layer agrees with them (`textLayerWitness`). A field that fails is marked, not dropped. | B |
| CHK-10 | The broker is exactly one McLeod customer and each stop exactly one location, or the field is marked for the dispatcher. | B |
| CHK-11 | No order with this customer and reference exists in McLeod or as another draft. | B |
| CHK-12 | The proposed truck, driver and trailer pass the hard rules at the appointment times on the document. | B, C |
| CHK-13 | The approval is on the draft's own record: a person allowed to give it, for this version of the draft. | B |
| CHK-14 | After each write the order is read back from McLeod and compared with the approved draft. A difference is a hand-off, never a second write. | B |

**How a check is independent** (D-DSW22). It reads the facts again and runs the rules again; it does not take
layer 3's word. That catches a stale input, a posting that changed, and a judge that altered the list. It does
not catch a mistake inside a rule, because it is the same rule: the rule's own tests and the replay against
what was really hauled (§5.8) are what catch that.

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
| U18 | FMCSA's authority and bond lookup: the exact service, its key, its limits, its freshness. | FMCSA's developer page | CHK-7 |
| U19 | Who books and who keys, per dispatcher; how a dispatcher knows today that a truck is verbally booked; who covers weekends (M2). | the dispatch manager | §5 screens; Q-DSW5 |
| U20 | The cost of a worker turn at our volume. Measured in Shadow under the existing daily cap; not estimated here. | Shadow | the `on` decision |
| U21 | ~~Whether the load-rates history backfill can run now, and how far back it reaches.~~ **Answered 2026-12-09 (M10):** it ran; the history reaches 2026-03. | — | — |
| U22 | ~~How many active drivers hold each endorsement and a TWIC in `certifications`.~~ **Answered 2026-12-08: none (M9).** What remains unknown is where the endorsements are recorded at all (the paper DQ file, McLeod, nowhere). | the safety office | lifting D-DSW14 |
| U24 | How our servers can reach McLeod's API without the office machine: whether the Cloud-Hosted form is available to a self-hosted LoadMaster 22.1 customer, what it costs, whether it carries order creation and assignment, and how it reaches our McLeod data; failing that, whether Direct-Hosted `/ws` may be opened to one outside address. | McLeod (first), then IT for the firewall only if the answer is Direct-Hosted | D-DSW15; every McLeod write and read through the API |
| U23 | McLeod broker identity: whether McLeod's `customer` holds an MC or DOT number, and under which column. Our grant shows five columns. | Alex Tzakov | CHK-7 for brokers we already haul for |
| U25 | How long each unit and each flow takes. Nothing is measured. The one known bound is the engine's 120 seconds for a conversation (E5). | the flow record, in Shadow (D-DSW19) | what a dispatcher sees after SIG-2; the search window of SIG-1 |
| U26 | Whether the mirror shows a McLeod load before it has a truck, and how many a day. | one read of the mirror | SIG-7 |
| U27 | For each research unit, the share of trucks and drivers it answers "unknown" for today. A rule answers no on an unknown (D-DSW14), so this is the number of trucks flow A would show nothing for. | DSW-S2a, read-only on production | which data is fixed first; whether flow A is useful before those fixes |
| U28 | Which rule inputs we keep history of — the hours at a past moment, the trailer on a past load. It decides how much of LOG-3 the replay can prove against loads really hauled. | a read of the schema in DSW-S2 | §5.8 |
| U36 | How many loads a lane needs in a week before its figure is worth reading: the smallest count at which last week's figure was close to this week's. | DSW-M0, read-only on production | every rung of §15's ladder |
| U29 | Outside market data: whether any load source we license includes going rates and load-to-truck figures per lane, at what price, and on what terms beside an AI. | each source's rep, in the same message as U14 – U17 | RES-16 |
| U30 | Whether our HERE plan returns toll costs for a truck route. Our request does not ask for them today. | HERE's documentation and our account | RES-25 |
| U31 | How many active drivers have a pay type and rate on file in 360 (typed in the roster only), and whether McLeod's pay tables can be read. | one read-only count; McLeod | RES-24; LOG-12's pay part |
| U32 | How many locations have enough measured stops — arrival and departure both present, neither equal to the appointment — for a usual wait to mean anything. | one read on production (DSW-A0) | RES-17, LOG-16 |
| U33 | The share of our loads in the last 30 days that touch California, Canada or Mexico. | one read on production (DSW-A0) | how much freight LOG-15 would remove while the papers are not on file |
| U34 | Broker payment dates. McLeod's receivables are not readable by the connector's login; whether the API gives them is not known. | McLeod | RES-22 |
| U35 | How much each stage-2 angle is worth. Nobody has measured it. | DSW-S4's flow record (§13.3) | the order of §13's steps |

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
- **The owner:** Q-DSW1 – Q-DSW14; a sample of rate confirmations (DSW-B0); the go-live contact (API Kit Q-9);
  dispatcher logins and their McLeod links (M7), since an approval needs a person.

---

## 9. Steps

`Gate` is what must be **true and recorded**, not expected. Lanes: **0** outside asks · **F** foundation ·
**B** booking · **T** McLeod transport (the API Kit plan's rows) · **S** search · **P** planning and data fixes.
`Units` names what the step builds, from §5 and §6; a unit is done when its proof in §5.8 is in the PR.

| Step | Lane | What | Units | Gate |
|---|---|---|---|---|
| **DSW-0a** | 0 | The McLeod message, rewritten; the message to IT on hold. **Done 2026-12-09**; the owner sends it | — | — |
| **DSW-0b** | 0 | Load-source access requests (LS0), one per company; owner sends | — | — |
| **DSW-0c** | 0 | Read-only answers we can get ourselves: U11, U12 (count), U26 | — | office network for U11/U12 |
| **DSW-F1** | F | The unit contract (name, version, input, output or `unknownWhy`) and the flow record: two new tables, row level security on, unit runs append-only (D-DSW16, 18, 19) | — | — |
| **DSW-E1** | F | The single-question test kit moved out of the ads module to a shared place, unchanged (F2) | — | — |
| **DSW-P0a** | P | The board's free time: credit rest already taken; team clocks combined (§2.3) | feeds RES-1, RES-3 | — |
| **DSW-P0b** | P | Trailer type: map McLeod's codes that have one meaning; list the rest for the office | feeds RES-2 | — |
| **DSW-P0c** | P | ~~Load-rates history backfill~~ — already run (M10) | — | — |
| **DSW-S2a** | S | The truck and driver research as units over the existing readers; then U27 measured on production, read-only | RES-1 – RES-7 | F1 |
| **DSW-S2** | S | The rules and the arithmetic as shared pure functions, used by flows A, B and C alike; U28 | LOG-3 – LOG-6, LOG-10 | P0a; S2a |
| **DSW-B0** | B | A corpus of rate confirmations, anonymised by the repo's fixture rule, each paired with its keyed order | — | Q-DSW2; owner's sample |
| **DSW-B1** | B | Profile `rate_confirmation` in document reading (its own migration, as 0735), two readers, the three witnesses | RES-10, LOG-9 | B0 |
| **DSW-B2** | B | The draft: shared contract, `load_order_drafts` (new table, row level security on), customer and location matching from mirror data | RES-11, LOG-7, LOG-8, ACT-3, CHK-9 – CHK-11, SIG-3 | F1; U12 for scope |
| **DSW-B3** | B | Flow B in **Shadow**, ending at the draft: draft against keyed order, field by field, daily | flow B to ACT-3 | B1, B2 |
| **DSW-B4** | B | The approval screen on an existing page, with the design check (desk and phone, in the PR) | CHK-13 | Q-DSW5; B2 |
| **DSW-T** | T | The McLeod write pipeline and its sender, for the route U24 settles (D-DSW15); the API Kit rows that do not depend on the route as that plan orders them | — | U1, U6, U24; Q-DSW10 |
| **DSW-B5** | B | Operations `order_create`, `movement_assign` in the write pipeline; look-up before create; read-back after | ACT-5, ACT-6, CHK-14 | the pipeline's switches merged; U2 – U5 answered on our own docs |
| **DSW-B6** | B | Proving run on the test company; then §3's replacement texts appended | — | U6, U10; Q-DSW10; B5 |
| **DSW-B7** | B | Canary (named trucks, named customers) → live | flow B whole | B6; D-ORC59 on B3; Q-9 contact |
| **DSW-S1** | S | `ExternalLoad` contract, per-company credentials, the search plan, the first source | LOG-1, LOG-2, one RES-8 | the first source's credentials in hand (U15 or another); S2a |
| **DSW-S3a** | S | The posting reader with its fixtures and baseline | RES-9 | E1; S1 |
| **DSW-S3b** | S | Broker, lane history and routing as units | RES-12 – RES-14 | U18 for the FMCSA half of RES-13 |
| **DSW-S3c** | S | `load_search`: detector, card, prompt, tools, replay fixtures; the checks; the show and withdraw actions | SIG-1, SIG-2, SIG-6, JDG-1, CHK-1 – CHK-8, ACT-1, ACT-2 | S1, S2, S3a, S3b |
| **DSW-S4** | S | Flow A in **Shadow** (nothing shown): would-have-shown against actually booked; D-DSW21's number | flow A | S3c; B3 running (D-DSW2) |
| **DSW-S5** | S | The drawer section, with the design check; the screen's record | — | S4 passes D-ORC59 |
| **DSW-S6** | S | Further sources, each as its access arrives | more RES-8 | each source's written terms |
| **DSW-P1** | P | `truck_planning`: proposal on the draft; replay against McLeod's assignments | SIG-4, JDG-2, CHK-12, ACT-4 | S2; B2 |
| **DSW-P2** | P | Re-plan rows on the Follow-ups desk | SIG-5, SIG-7, ACT-7 | P1; P0a measured again; U26 for SIG-7 |

**What can be finished without any outside answer:** DSW-0b, 0c, F1, E1, P0a, P0b, S2a, S2 and B2 — that is
the flow record, every truck and driver research unit, every rule and the draft — and the parts of DSW-T that do
not depend on the route. **What two weeks cannot contain, whatever we build:** any McLeod write (U1, U6, U24
and a proving run), and any search on a source that has not given us a credential. The owner's "couple of
weeks" is the right horizon for the first group, and for B1 – B3 if a sample of rate confirmations arrives in
the first days; it is not a date this plan can give for B6, B7 or S5.

**Build order inside the first group, and why.** F1 first, because every unit writes to the flow record. Then
S2a with its measurement of U27: it is read-only, it needs nothing from outside, and its number says which data
gaps would leave trucks with nothing shown — before any load source is connected. Then S2, whose replay against
loads really hauled is the first proof that the rules agree with what the fleet does.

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
| Q-DSW7 | Which trucks are the pilot? The engine's pilot list is by truck; there is none by dispatcher (E7, F3). | The trucks of two dispatchers who use 360 weekly (M7), named by the dispatch manager. |
| Q-DSW8 | After 360 creates and assigns an order, does it also Send it to the driver? | No: D-LMR5 stays, and one driver has the app (M8). Revisit when the driver app is in drivers' hands. |
| Q-DSW9 | No driver has an endorsement or TWIC on file in 360 (M9). Who records them, and from what paper? | The safety office enters them on the driver's file from the CDL copy already held; until then hazmat, tanker and TWIC loads are left to the dispatcher (D-DSW14). |
| Q-DSW10 | Two things D-DSW15 leaves open. (1) Is Alex Lockwood's written OK still required before 360 writes to McLeod through the API, or is that the owner's decision alone? He set the 2026-09-24 terms for the SQL login and the office machine; the API is a product the company bought from McLeod. (2) Do the API Kit plan's own writes (stop times, papers, hire, medical card) move to the same direct route? | (1) The owner decides, and IT is told in writing what 360 will write and through what, so nobody learns it from an audit log. (2) Yes, one route for every write; two routes is two things to keep working. Both wait for U24. |
| Q-DSW11 | Where does the office record what a driver will not or may not run (a region, a city, team only), and who keeps it? Nothing structured holds it today; notes are free text. | On the driver's file, as a short list a dispatch manager keeps. Until it exists, RES-19 answers unknown and nothing is removed on its account. |
| Q-DSW12 | Which customers and lanes are commitments we cover before spot freight, and how many loads a week? 360 holds only the customer's name on each load. | The dispatch manager gives the list once; 360 shows beside it what history says we actually haul, so the list can be checked. |
| Q-DSW13 | Who records each truck's California emissions status and each driver's and truck's border papers, and from what document? None is on file. | The safety office, on the truck's and driver's file, from the certificates already held. Until then such loads are left to the dispatcher (D-DSW14); U33 says how much freight that is. |
| Q-DSW14 | Who may change the dispatch settings of §16 — the company rules, the market posture and the temporary overrides? The workers' switches are the admin's alone today. | The switches stay the admin's. The dispatch manager sets the rest, under a permission in the role matrix, with every change audited. |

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
| Proposals shown → called → booked | — | the screen's record (§5.6) |
| Proposals removed by the checker, by check | — | §6 |
| Flows stopped by an "unknown", by unit; trucks shown nothing for the same reason on consecutive days | — (U27) | the flow record |
| Time per flow and per unit, median and 90th percentile | — (U25) | the flow record |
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

---

## 13. Stage 2 — what a dispatcher weighs that stage 1 does not

Stage 1 (§5 – §9) covers what is legal, what is physical, and revenue per mile. A dispatcher weighs more than
that. This section names each further angle as units, in the same layers and under the same rules (D-DSW16 –
D-DSW22), and says for each what 360 holds today.

**How this section was read.** Migrations and code on `origin/main`, 2026-12-09. Production was **not** queried
for it: every coverage figure below is quoted from a dated document, and every count still to be taken is a U
row. "Held" means a table and a reader exist; it does not mean the data is complete.

**Three rules for every unit below.**
- **No new AI.** Every unit here is code. The AI count stays at four (D-DSW17). The new facts reach JDG-1 and
  JDG-2 as more read tools and more slots; a new hard rule joins LOG-3, and is therefore re-run by CHK-4.
- **A cost or a fact that is not held is shown as "not counted", never as zero** (D-DSW18). A margin with no toll
  figure says so beside the number.
- **A soft fact ranks; only a hard fact removes.** A facility that holds trucks for hours lowers a load in the
  ranking. A truck that may not enter a state removes the load. Which is which is written on the unit's row.

### 13.1 The units

| Unit | Angle | Answers | Held today | Not held, or unknown |
|---|---|---|---|---|
| RES-15 `destination_outlook` | the market where the load ends | from our own history: how long our trucks waited for the next load after delivering in that area, how far they ran empty to it, how many loads we took out of it | first pickup and last delivery place on every mirrored load (`load_stops`: city, state, postal code, coordinates); history from 2026-03-27 (`DISPATCH-LOADS-COUNTS-PLAN.md:341-361`); M3 is this figure for the whole fleet | the wait includes home time and resets (M3's caveat); an area we rarely deliver to answers unknown |
| RES-16 `market_outlook` | the market where the load ends; is the rate good | load-to-truck and going rate on a lane, from outside | nothing: no spot rate, no load-to-truck figure, no rate index is held | whether any source we license includes it, its price and its terms for use beside an AI (U29) |
| RES-17 `facility_history` | shipper and receiver behaviour | per location, from our own past stops: the usual time from arrival to departure | `load_stops.actual_arrival_at`, `actual_departure_at`, `location_code` (0366) | no reader computes it today. 30% of McLeod's actual arrivals equal the appointment exactly and are typed placeholders (`DISPATCH-BOARD-PLAN.md:651-653`): they are excluded. A place from a posting that we have never been to answers unknown. How many locations have enough measured stops is U32 |
| RES-18 `driver_record` | driver reliability | per driver: on-time arrivals on our own past stops; Samsara's safety and efficiency scores | the same stop times; `driver_scores`, `driver_performance_weeks` | no on-time reader exists; the same placeholder caveat applies |
| RES-19 `driver_preferences` | what a driver will not or may not run | lanes, regions or cities a driver is not sent to; solo or team by choice | nothing structured. `unit_notes` is free text; a declined load is recorded only in the driver app, which 1 of 195 drivers uses (M8) | where the office records it, and who (Q-DSW11). It is not read out of free text: a restriction is a hard fact and is entered by a person |
| RES-20 `customer_commitments` | freight we owe before spot freight | which customers and lanes are committed, how many loads a week, with what priority | the customer's code and name on each load, nothing else (§2.2). Derivable from history: how many loads a week we haul per customer and lane — a pattern, not a commitment | no contract, dedicated-lane, priority or credit flag; McLeod's EDI tenders are not read. The list itself is the office's to give (Q-DSW12) |
| RES-21 `region_papers` | region rules | whether this truck and driver may run a state or cross a border | `vehicles`: year, make, model, VIN, plate state, registration, IRP and IFTA accounts, engine make and model (0099); `certifications` kinds registration, IFTA, IRP, permit by state, operating authority | engine model year; any California emissions status; IRP jurisdictions; a driver's passport or FAST card; Canada or Mexico authority. How much of our freight touches California or a border is U33; who records the papers is Q-DSW13 |
| RES-22 `broker_payment` | does the broker pay | days from bill to payment per customer | `mcleod_billing`: bill date and charges per invoice | payment dates: "in McLeod's receivables tables, which the connector's login does not read" (0629:11). Whether the API gives them is U34 |
| RES-23 `fuel_cost_inputs` | real profit | the truck's miles per gallon; the diesel price along the route | `getFleetMpg`, narrowable to named trucks (`modules/fuel-spend/fleetMpg.ts:310`); posted and paid prices (`fuel_prices`, `fuel_prices_posted`, `fuel_price_days`); smart fueling's route planner | a single day's MPG is noisy (`fleetMpg.ts:305-308`); which truck-stop networks are priced in production today is not verified |
| RES-24 `driver_pay_terms` | real profit | what this driver is paid for this trip | `drivers.pay_type`, `pay_rate`, typed in the roster only (0098); `mcleod_settlements`: what each past movement paid | McLeod's pay tables are not read; how many active drivers have a rate on file is U31 |
| RES-25 `route_tolls` | real profit | tolls on the routed trip | toll statements and tags, per truck, for tolls already paid (0622 – 0636); none were in production on 2026-11-18 (`TOLLS-PER-TRUCK-PLAN.md:69`) | no estimate for a route: our routing request does not ask for tolls (`packages/shared/src/smartFueling/hereRoute.ts:45`). Whether our HERE plan returns them is U30 |
| RES-26 `road_conditions` | will it arrive when the maths says | drive time with traffic at the hour of travel; weather on the way | hourly temperature only (`weather_cache`), used for idling | the routing request sends no departure time and stores no traffic; no forecast, wind or road data |
| RES-27 `proposal_outcomes` | learning from what happened | for loads like this one: how often a shown proposal was called, booked or dismissed, and why | nothing yet: it is the screen's record of §5.6, which exists only after DSW-S5 | — |
| LOG-11 `chain_plan` | two loads ahead | for each load that passed: the best follow-on out of its delivery area that still gets the driver home before booked time off | LOG-1 – LOG-6; RES-15 | each chain costs a further search per candidate; the search limits of each source are not known in writing (U14) |
| LOG-12 `trip_cost` | real profit | fuel, tolls and driver pay for the trip, and the margin left; each part marked counted or not counted | RES-23 – RES-25 | per-truck cost was ruled in on 2026-10-19 (`FINANCE-FLEET-REPORT-PLAN.md:61-63`) and is not built (`TRUCK-DRIVER-PNL-PLAN.md`, proposed). LOG-12 is a trip estimate for ranking and does not stand in for that report |
| LOG-13 `fleet_match` | the whole fleet at once | the best pairing of all free trucks with all open loads together, and no posting shown to two trucks as each one's best | LOG-10's candidates | — |
| LOG-14 `commitment_guard` | freight we owe | a truck needed for a committed load in its window is not offered spot freight that would take it away (hard) | RES-20 | the commitments themselves (Q-DSW12) |
| LOG-15 `region_rules` | region rules | a load into a state or across a border passes only with the papers on file (hard; fails closed, D-DSW14) | RES-21 | the exact conditions of each rule are read from the regulator's published text when the unit is built, not from memory |
| LOG-16 `dwell_adjust` | shipper and receiver behaviour | adds the facility's usual wait to LOG-4's time and hours (soft for ranking; hard where the hours no longer reach the delivery) | RES-17 | — |

19 units. With stage 1's 54 that is 73, AI still in four.

### 13.2 Where they join the flows

- **Flow A:** RES-15 – RES-27 join the research that runs for the loads still standing (§5.7); LOG-14, LOG-15
  and LOG-16 run with LOG-3; LOG-11 and LOG-12 run after LOG-5; LOG-13 runs across the trucks of a company
  before JDG-1, so one posting is never the top proposal on two drawers.
- **Flow B:** RES-22 and RES-20 show on the draft, beside the broker and the customer. Nothing here changes a
  draft's fields.
- **Flow C:** RES-18, RES-19, LOG-13 and LOG-14 feed LOG-10 and JDG-2.

### 13.3 What each one waits for

| Group | Units | Waits for |
|---|---|---|
| **A — from data we hold, no outside party** | RES-15, RES-17, RES-18, RES-23, LOG-13, LOG-16; LOG-12's fuel part | DSW-F1 and DSW-S2a; U32 measured first for RES-17 |
| **B — someone in the office records it first** | RES-19, RES-20, RES-21, RES-24; LOG-14, LOG-15 | Q-DSW11 – Q-DSW13; a place to record each (existing files and screens, D-DSW11); U31, U33 |
| **C — an outside licence or access** | RES-16, RES-22, RES-25, RES-26 | U29, U34, U30; a routing request with a departure time |
| **D — stage 1's own record** | RES-27, LOG-11 | DSW-S5 for RES-27; DSW-S4 and U14 for LOG-11 |

**Which comes first is not known, and this plan does not guess it (U35).** No measurement says how much each
angle is worth. M3 argues for the angles that shorten the wait and the empty leg — RES-15, LOG-11, LOG-13 — and
that is all the evidence there is. DSW-S4 supplies the rest: for every load a dispatcher booked that flow A
would not have shown, or would have ranked low, the flow record names the unit that decided it, and the angles
are built in the order that count gives.

| Step | What | Units | Gate |
|---|---|---|---|
| **DSW-A0** | Read-only counts on production: U31, U32, U33; RES-15's figures by delivery area | — | — |
| **DSW-A1** | The research units over data we hold | RES-15, RES-17, RES-18, RES-23 | F1; A0 |
| **DSW-A2** | Fleet-wide matching, proven by replay against the dispatchers' own assignments on total empty miles | LOG-13 | S2 |
| **DSW-A3** | Facility wait in the trip maths; trip cost with the parts we hold | LOG-16, LOG-12 | A1 |
| **DSW-A4** | The recorded facts and their rules, each after its question is answered | RES-19 – RES-21, RES-24, LOG-14, LOG-15 | Q-DSW11 – Q-DSW13 |
| **DSW-A5** | The outside facts, each as its access arrives | RES-16, RES-22, RES-25, RES-26 | U29, U30, U34 |
| **DSW-A6** | Chains, and the record of outcomes as a ranking fact | LOG-11, RES-27 | S4; S5; U14 |

---

## 14. The path to an autonomous dispatcher

The owner's words (2026-12-08): *"In future we will maybe add dispatcher worker that will be able to do this
calls by itself, but not now."* Four stages. Only the first is designed in this plan and only the second is
named unit by unit. The third and fourth are written down so that nothing built in the first two has to be
rebuilt for them, and so that it is clear which rulings stand in their way.

| Stage | 360 does | A person does | Where |
|---|---|---|---|
| **1 — sees and proposes** | finds loads a truck can take; drafts the order from the rate confirmation; proposes the truck | calls and books; approves every order; everything else | §5 – §9 |
| **2 — thinks ahead** | weighs the market where the load ends, the next load after it, the whole fleet, the real cost, the facility, the driver, what we owe customers; follows the market's rates and regions week by week | the same as stage 1 | §13, §15 |
| **3 — acts within limits** | approves by itself a named, narrow class of orders; sends the load to the driver | books; handles every order outside the class; reviews what 360 did | not designed |
| **4 — talks** | writes to a broker; books where a source's own API allows it; later, calls | handles exceptions and relationships | not designed |

**What stage 1 and 2 already build for the later stages.**
- **The approval is a record, not a button** (D-DSW3, `record_approval`). Stage 3 changes who may give it for
  one class of order; the write path, the checks and the read-back stay as they are.
- **The flow record is the evidence** (D-DSW19). Whether a class of order is safe to approve without a person
  is read from it: drafts in that class approved with no correction, and read-backs that matched.
- **The units are the same units.** A stage-4 worker that answers a broker needs the same facts, rules and
  checks; it adds an action, not a second system.

**What must be true, and recorded, before each stage begins.**

| Before | Evidence | Rulings the owner would have to change | Missing today |
|---|---|---|---|
| Stage 2 | flow A in Shadow (DSW-S4) for group D; nothing for groups A – C beyond their own gates | none | §13.3 |
| Stage 3 | flow B live (DSW-B7); for the class proposed: the count of drafts approved with no correction and of read-backs that matched, over a period and to a bar the owner names then | D-DSW3 for that class only; D-LMR5 for sending to a driver | a pilot list by dispatcher or by class (F3); drivers on the app — 1 of 195 today (M8) |
| Stage 4 | stage 3 running; the same kind of count for messages a person approved unchanged | D-DSW13; D-BMR11 (a broker's text reaching a model); the owner's "not now" on calls | whether any source's API offers booking is not established for any source; the terms of each broker and source for an automated counterpart; the law on automated calls, to be read then |

No date is given for stages 3 and 4, and none can be: each begins on a count that does not exist yet.

---

## 15. The market layer — following the market by the day, the week and the month

**Owner, 2026-12-09:** *"We can't set permanent parameters about regions and money, because this is not dictated
by us and it is decided by market. That is why I have mentioned intelligence and that we need system that will
follow trends and market on daily-weekly-monthly base."*

M11 says the same in numbers: our own paid rate moved 22% in seven months, and a busy lane's weekly figure swung
by more than a quarter inside twelve weeks. A fixed rate floor or a fixed list of regions would be wrong within
weeks of being typed. So no worker in this plan compares a load with a number a person typed. It compares it
with **what the market is paying this week**, kept current by the units below.

### 15.1 What it is

A seventh layer, **market memory**. Its units do not run for a truck; they run on a clock, and they keep a
picture of the market that every flow reads. They are scheduled jobs in the worker's scheduler lane, added under
the rules of `docs/WORKER-DEPLOYMENT.md` (one scheduler fleet-wide), not playbooks.

**Four rules.**
- **Trend following first; forecasting only after it has been proven.** These units say what moved and by how
  much. A unit that predicts next week is admitted only after MKT-12 has shown, on our own past weeks, that its
  calls were right more often than "next week is like this week".
- **Every figure says where it came from and how much stands behind it.** Areas are a ladder — a lane, the pair
  of states, the region, the whole fleet — and a figure is taken from the finest rung that has enough loads in the
  window, and names the rung and the count. M12 says why: a lane-level weekly figure exists for under half our
  freight. How many loads are "enough" is measured, not chosen (U36).
- **Our own freight is one witness; the market is another; they are kept apart.** What we were paid is not what
  the market pays: it is the mix of customers we have. A benchmark says which witness it rests on.
- **No absolute rate is written in this repository.** It is public. Movements are written as percentages.

### 15.2 The units

| Unit | When | Does | Held today | Not held, or unknown |
|---|---|---|---|---|
| MKT-1 `own_rate_ledger` | daily | adds yesterday's delivered loads to a ledger of paid rate per mile, by lane and day | `load_charges`: line haul and billed miles on 13,036 loads delivered since 2026-03 (M10) | a split order carries its whole total on every leg (D-RATE4), so such legs are left out |
| MKT-2 `posting_pulse` | daily | from the searches flow A ran that day, per pickup area and trailer type: how many postings were seen, the middle posted rate per mile, how quickly postings disappeared — as counts and middles, never the postings | nothing: no source is connected | whether each source's terms let us keep figures derived from its postings (U14, U29). D-DSW9 keeps the postings themselves for days only, whatever the answer |
| MKT-3 `own_capacity` | daily | where our trucks come free over the next three days, by area | RES-1 over the fleet | — |
| MKT-4 `outside_market` | daily | going rate and load-to-truck figure per lane and market, from a licensed source | nothing | U29. Read 2026-12-09: DAT's rate product gives lane rates over windows from 7 days to a year and a load-to-truck ratio per market, and DAT says the ratio tends to move before rates do; a carrier-facing API for it is not documented publicly. Truckstop documents a Rate Insights API that returns today's estimated market rate for an origin, a destination and a trailer type; which subscription includes it is unclear from public pages |
| MKT-5 `fuel_price_daily` | daily | the diesel price we paid, and the posted price, by area | `fuel_price_days`, `fuel_prices`, `fuel_prices_posted` | which truck-stop networks are priced in production today is not verified |
| MKT-6 `lane_trend` | weekly | per lane or the rung above it: this week against the last 4 and the last 13 — rate and volume — marked rising, flat or falling, with the count behind it | MKT-1 | — |
| MKT-7 `destination_trend` | weekly | per delivery area: how long our trucks waited for the next load and how far they ran empty to it, and whether that is getting better or worse (RES-15 over time) | the mirror; 44 of 48 delivery states had 13 or more deliveries in 90 days (M12) | the wait includes home time and resets (M3's caveat) |
| MKT-8 `diesel_weekly` | weekly | the public on-highway diesel price by region | nothing | the U.S. Energy Information Administration publishes it every Monday and offers a free API (read 2026-12-09); the exact series are confirmed when the unit is built |
| MKT-9 `market_brief` | weekly | **AI.** Reads the week's trend facts and says in words what moved, where our trucks waited, which lanes pay more or less than a month ago, and which temporary overrides (§16) are still running. Figures reach the text through slots (D-DSW6) | — | off by default, as every briefing is; it is a fifth AI unit and sits outside every flow, so it lengthens no chain (D-DSW17) |
| MKT-10 `benchmarks` | daily | turns the ledger and the trends into what the flows read: for each lane, this week's band — low, typical, high — and for each delivery area, how well trucks get out of it; each with its rung, its count, its witness and its date | MKT-1, 6, 7 from our own data; MKT-2 and MKT-4 when they exist | — |
| MKT-11 `seasons` | monthly | month against month by lane and region; year against year once the same month exists twice | history from 2026-03 | our own data cannot show a season before 2027-03; until then seasonality comes only from an outside source (U29). A public weekly series exists for refrigerated produce only (USDA's truck rate report), which is not a general index |
| MKT-12 `scorecard` | monthly | checks the layer against what happened: were last month's rising and falling marks right the week after; did loads booked inside the band wait less than loads booked below it; what did the dispatchers book that the benchmarks would have ranked low | the flow record (D-DSW19); the mirror | needs flow A in Shadow |
| MKT-13 `mix_review` | monthly | how our freight changed: share by customer, lanes gained and lost, freight under commitment against spot | the mirror; commitments only after Q-DSW12 | — |

13 units. With stage 1's 54 and §13's 19 that is 86, AI in five.

### 15.3 How the flows use it

- **LOG-5** no longer asks "is this above a number". It places the posted rate in the lane's band for this week
  — below, inside, above — and says which witness and how many loads the band rests on. Where no rung has
  enough loads, it says "no benchmark" and the load is ranked on its other facts.
- **JDG-1** reads the lane's trend and the destination's trend as facts: a load into an area our trucks have
  been leaving slowly for three weeks is a different load from the same rate into an area they leave the same day.
- **LOG-11** plans the load after next on MKT-7 and MKT-10, not on a guess.
- **Regions are scored, never listed.** No area is switched off by a setting. An area the market has turned
  against falls in the ranking by itself, and rises again by itself.
- **MKT-12 is what makes this intelligence rather than arithmetic:** each month the layer's own marks are
  scored against what happened, and a benchmark that was wrong is shown as wrong.

### 15.4 What it waits for

| Step | What | Units | Gate |
|---|---|---|---|
| **DSW-M0** | Read-only on production: the smallest count at which last week's lane figure was close to this week's (U36); the share of loads on split orders | — | — |
| **DSW-M1** | The ledger, the trends and the benchmarks from our own freight | MKT-1, 3, 5, 6, 7, 10 | F1; M0 |
| **DSW-M2** | The public diesel series | MKT-8 | — |
| **DSW-M3** | The outside market and the pulse of postings | MKT-2, MKT-4 | U29; U14; a source connected (DSW-S1) |
| **DSW-M4** | The scorecard, the seasons and the mix | MKT-11 – MKT-13 | M1; S4 for MKT-12 |
| **DSW-M5** | The weekly brief | MKT-9 | M1; its own fixtures and baseline |

DSW-M1 needs nothing from outside and can be built beside DSW-S2. It is also what turns RES-12 and LOG-5 from a
look at past loads into a comparison with this week.

---

## 16. Settings — what a person controls, and what the market decides

**Owner, 2026-12-09:** a settings layer and settings pages, "so we can have control and optionality to set some
parameters for these workers"; and, the same day, that money and regions cannot be permanent parameters (§15).

### 16.1 What exists

Settings › Automations (`apps/web/src/pages/OperationsSettingsPage.vue`, D-ORC57, Q-ORC36): one row per worker,
and a page per worker. Stored per company and playbook in `ops_playbook_settings` (0691) and changed through
`PUT /api/ops/playbooks/:key/settings` (`packages/shared/src/ops/settingsContract.ts`): the switch (off, Shadow,
on); the trucks it covers (a pilot list, a hold-out list, or every truck); limits per driver and per company a
day; escalation minutes; and a cap over every worker of the company. It is the admin's alone (`ops.playbooks`);
raising a switch asks for a fresh sign-in; every change is audited. The three dispatch playbooks get all of it
with no new work.

**What does not exist:** any place for a worker's own parameters. The engine's settings hold the switch, the
trucks and the limits, and nothing else.

### 16.2 Three kinds of setting, and only two are typed by a person

| Kind | What | Who decides | Where it lives |
|---|---|---|---|
| **Controls** | switch, trucks covered, daily limits, the company cap | the admin | exists (§16.1) |
| **Company rules** | things that are ours and not the market's: spare hours required above the legal minimum; how long before booked time off a driver must be home; brokers we do not work with, each with its reason; how fresh a posting must be to be shown; which load sources are connected, and their credentials | the dispatch manager (Q-DSW14) | new: a dispatch settings record, shown as cards on the three workers' existing pages |
| **Market posture** | how selective the search is **against this week's band**: strict (inside or above the band), normal, or open (also below it when the truck has waited or the destination is strong). One dial, relative, never a rate | the dispatch manager; MKT-12's scorecard says each month what each position would have meant | the same record |

**Nothing about money or regions is a permanent parameter.** There is no minimum rate and no list of regions.
Rates are judged against MKT-10's band; regions are scored by MKT-7.

**Temporary overrides are how a person steers the market layer, and each one ends.** "Keep trucks out of this
area this week", "favour loads toward that area until Friday", "treat this lane as strong": each has an area or
a lane, a direction, the person, a reason and an end date no further than 14 days away. It expires by itself;
the weekly brief lists the ones still running; MKT-12 says afterwards whether it helped. A person who knows
something the data does not — a storm, a plant closing, a customer's promise — can act on it, and the system
does not carry that judgement long after it stopped being true.

### 16.3 What no setting can do

- Loosen a legal rule. A setting may add spare hours; it cannot take hours the law does not give.
- Turn off a check (§6).
- Let an order reach McLeod without a dispatcher's approval (D-DSW3). McLeod's own write switches stay in the
  platform console, as the API Kit plan rules (D-MK12).
- Hold a fact about one driver or one truck. A driver's restriction is on the driver's file (RES-19); a truck's
  papers are on the truck's (RES-21).
- Grant a permission. Who may approve a draft is read from the section-by-role matrix, not restated here.

### 16.4 How it is built

- **D-DSW23. The settings are an input, read once per flow and stamped on it.** One reader returns the
  company's dispatch settings as a typed, versioned record with a default for every field; each flow record
  (D-DSW19) carries the version it ran under, so "why was this load not shown" always has an answer, and replay
  can run last week again under different settings. Pure units receive the settings as an argument and stay pure.
- **D-DSW24. A default for everything, and no invented number.** The pages are optional: with nothing set, the
  flows run on the legal rules and the market's own band. Where a default needs a number, it is one this plan
  measured, or the setting starts as "not set".
- **D-DSW25. Bounds in the contract.** Every field has a range in its schema, so a typing mistake cannot become
  a dangerous setting, and a value outside the range is refused by the API, not only by the screen.
- **D-DSW26. The dispatch settings belong to the dispatch module, not to the engine.** They are dispatch policy
  read by dispatch units, as `idle_settings`, `route_fuel_settings` and `broker_mail_settings` are their
  modules'. The engine keeps what is the engine's. Their cards are hosted on the worker's existing settings
  page; the engine has no standard place for a worker's own card yet, and that is finding F5 for the
  orchestrator plan.
- **A preview before saving**, once the flow record exists: "with this change, last week's proposals would have
  been so many fewer". It is replay under the new settings, nothing more.
- **Credentials** for a load source are written once and never shown again, per company, in the platform's
  existing secret handling; the card shows only whether a source is connected and when it last answered.

| Step | What | Gate |
|---|---|---|
| **DSW-G1** | The dispatch settings record, its contract with bounds and defaults, its reader, its audit; stamped on the flow record | F1 |
| **DSW-G2** | The cards on the three workers' pages, with the design check (desk and phone, in the PR) | G1; Q-DSW14 |
| **DSW-G3** | Temporary overrides: record, expiry, their use by LOG-1, LOG-5 and JDG-1 | G1; DSW-M1 |
| **DSW-G4** | The preview | G1; S4 |
