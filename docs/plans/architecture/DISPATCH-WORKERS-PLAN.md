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

**Owner direction, 2026-12-09, on an audit:** *"Let's do one more layer of audit of this plan and let's make sure
that we have not made some gaps, blockers or assumptions. Also we want to make sure logic we have planned is
consistent and coherent, so we are sure when we start building we will not have any assumptions."* That is §17.
Facts it found wrong are corrected where they stand and marked; what it found open is listed there with an ID.

**The zero-assumption rule of this file.** Every statement is one of three kinds and says which:
**measured** (a number read from production or from code on a named day, with its method and its caveat),
**ruled** (a decision with its ID and date), or **unknown** (listed in §7 with who answers it and what it blocks).
A step that depends on an unknown fact is gated on that fact in §9; it is never built on the expected answer.

IDs in this file: **D-DSW\*** (decisions), **Q-DSW\*** (open questions), **DSW-\*** (steps), **M\*** (measurements),
**U\*** (facts we do not have), **E\*** (facts about the engine, §2.4), **EF\*** (findings for the orchestrator plan,
§5.9, §17.3), and the units **SIG-**, **RES-**, **LOG-**, **JDG-**, **CHK-**, **ACT-**, **MKT-** (§5, §6, §13, §15). Progress goes in `orchestrator-log/`, one file per entry, named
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
  bills from 2025-12-12). Stage 2's RES-22 would read that table; nothing in stage 1 does.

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
- **Document reading.** Five profiles, and a 0735-style migration per new profile
  (`packages/shared/src/documentReadingContract.ts:231-287`). *Corrected 2026-12-09 (§17):* the three witnesses
  (`arithmeticWitness`, `rowWitness`, `textLayerWitness`) are the shipping-document profile's own — they check a
  BOL's rows, weights and counts. The other profiles get OCR and text-layer evidence, and a repair bill's money
  arithmetic is its own function (`packages/shared/src/repairBillArithmetic.ts`). A rate confirmation's
  arithmetic is new code.
- **The mail gateway and the mailbox list with purposes** (`apps/mail-gateway`, migration 0738): built; on
  2026-12-07 it had never run in production (`REPAIR-WORKER-PLAN.md:546-549`). *Corrected 2026-12-09 (§17):* it is live. In
  its first week it stored 7,002 messages from 7 dispatcher mailboxes, 944 of them with a rate-confirmation
  subject (`dispatch-loads/BROKER-MAIL-WORKER-PLAN.md` §1, F1 and F12, production 2026-12-09).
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
  (`tools/mcleod-agent/review/SILVICOM-GRANTS.sql:79-83`). *Added 2026-12-09 (§17):* the load does carry
  the broker's own load number, `loads.broker_ref` (0749; McLeod's `blnum`, on 13,089 of 13,134 movements of 30
  days — `BROKER-MAIL-WORKER-PLAN.md` F10). It is the reference LOG-8 and CHK-11 need.
- **A per-truck cost per mile.** Not built. D-FLEET1 forbade it until the owner reversed that on 2026-10-19
  (`docs/plans/financial/FINANCE-FLEET-REPORT-PLAN.md:61-63`); the per-truck plan was ruled the same
  day and its first steps are built; the per-truck profit figure itself is not (`TRUCK-DRIVER-PNL-PLAN.md`,
  progress log). The fleet figure exists (`getFleetReport`).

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
- **Hazmat, tanker, TWIC.** McLeod's `orders.hazmat` is `Y` on 1 of 134,996 orders
  (`mcleod/tmsLoadIngest.ts:225-228`). **M9 — no endorsement is on file for any driver** (production,
  2026-12-08): `certifications` holds 249 medical-card and 247 CDL rows for drivers, none of kind `endorsement`
  or `twic`, no qualifier on any CDL row, and `drivers` has no endorsement column (only `cdl_class` and
  `cdl_restrictions`). 360 cannot say today which driver may haul hazmat or enter a port (D-DSW14).
  *Scope, added 2026-12-09 (§17):* M9 read `certifications` only. The job application also records the
  endorsements an applicant declares and has document slots for TWIC, passport and hazmat
  (`application_intakes.endorsements`, 0376; 0534). Whether those hold rows for today's drivers is U43.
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
  *Corrected 2026-12-09 (§17):* no model runs on either side of that hand-off today — the tire playbooks are code rules
  and the repairs playbook is not registered — so it is a record hand-off, and the ads chain is the only
  AI-to-AI chain on main.
- **E4 — reads run in parallel only in code.** A `gather` uses `Promise.all`, each source wrapped so that a
  failure becomes an unknown (`orchestration/playbooks/repairs/gather.ts:45, 80`). Inside a conversation, tool
  calls run one after another (`apps/api/src/lib/toolTurn.ts:189`).
- **E5 — limits.** A conversation: 120 seconds in all (`OPS_TURN_DEADLINE_MS`, `turn/runTurn.ts:57`) and 8 tool
  calls unless its card says otherwise (`OPS_DEFAULT_MAX_TOOL_CALLS`, `packages/shared/src/ops/worker.ts:243`).
  A company: $25 of model use a day, all playbooks together (`OPS_AI_DAILY_BUDGET_MICRO_USD`, `:284`). It counts
  conversation turns only (E13).
- **E6 — a code rule is not optional.** `plan` is a required member of the runtime; it is what runs when a
  conversation cannot (D-ORC54), and the worker wakes only after the gate said act (D-ORC68,
  `runtime.ts:50-53`).
- **E7 — switches.** One per company × playbook (off, Shadow, on), lowered per truck by a pilot list and a
  hold-out list, and per action by its risk class (`packages/shared/src/ops/modes.ts:61-69`). There is no switch
  per tool or per unit, and no pilot list of drivers or of dispatchers.
- **E8 — what a run records.** For a read tool, the ids of the facts read (`turn/runTurn.ts:159`), not their
  text; for an action, its input; then the final decision and the turn's cost. The model's text between tool calls is not kept; its closing
  summary and reason, and the inputs of its actions, are (`turn/runTurn.ts:235`; corrected 2026-12-09).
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
- **D-MK5, no money writes** (vouchers, tolls, deductions). An order's agreed rate is a field of the order;
  whether 360 may send it is Q-DSW3.
- **D-LMR5** — a load reaches a driver only when the office presses Dispatch → Send. Unchanged (Q-DSW8).
- ~~**D-BMR4, D-BMR7, D-BMR11** — a dispatcher's mailbox: no attachments, no stored body, the broker's text
  never reaches the model. Unchanged.~~ **Re-ruled 2026-12-09** by the broker-mail worker plan: see the re-ruling
  after §12, and X-13 (§17.5) for what Q-DSW2 still needs.
- **D-MK2's "never SQL"** and every lock of D-MK6 – D-MK14, D-MK34 – D-MK37. *Audit, 2026-12-09:* D-MK2 is
  also a closed list of what 360 writes, which D-DSW5 widens (X-7); and several of these locks are written for
  the office machine's agent, which D-DSW15 leaves out (X-8). Neither was listed in the table above.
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
  `packages/shared/src/mcleodWriteOperations.ts` (a file the API Kit plan creates; it is not on main):
  `order_create` and `movement_assign`. They obey D-MK6 – D-MK14:
  evidence first, switches off/test/canary/live per org × operation × company set only from the platform console,
  a separate write token, and **a create whose outcome is unknown is never re-sent** (D-MK10): the office decides,
  after 360 has looked the order up in McLeod. Before every `order_create`, 360 searches McLeod for an order that
  already carries this customer and this reference; how that search is keyed is U5.
- **D-DSW6. AI reads and judges; code checks and writes.** The model reads the rate confirmation and a
  posting's free text, weighs the loads that passed the rules, and proposes the truck; where to search is
  computed (D-DSW21 — the first wording here said the model plans it). Code owns everything that has
  a right answer: hours-of-service arithmetic, equipment and endorsement fit, weight, appointment feasibility,
  distances, sums, duplicates, and every figure a person sees (the rule D-ORC52 and D-ORC70 set for a
  worker's message, applied here to every figure on a screen: slots filled by code, never text the model wrote).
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
  is McLeod's own record of what the dispatcher did (§5). The orchestrator's bar before `on` holds as that plan
  states it on the day (D-ORC59, D-ORC111, D-ORC118, D-ORC120 and the kill-switch drill of D-ORC77); none of its
  numbers is restated here. *Corrected 2026-12-09 (§17):* the first wording quoted a superseded form of that bar. How
  it reads for a playbook with no judge, and what its outcome label is for a load search, is Q-DSW19.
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
  no other unit: the order of units belongs to the flow (§5.7) and is written in one place. Units of layer 3
  are pure — no reads, no clock, no randomness — the rule the hazmat engine already lives under. A check (layer
  5) is named research units read again, then the same pure rule (D-DSW22, D-DSW40; the first wording called
  layer 5 pure, which D-DSW22 contradicted).
- **D-DSW17. Smaller units do not mean more AI.** A chain of AI steps multiplies their errors: five steps that
  are each right 95 times in 100 are right together 77 times in 100. So AI sits in exactly four units of the flows — two
  readers and two judges — and every other unit is code with one right answer. A reader asks one question of one
  piece of outside text through one forced tool call, and its own code check drops whatever is not found in that
  text. A judge chooses among candidates that code prepared and names them by id; it never writes a load's
  field, a figure or a place. *Counted honestly, 2026-12-09 (§17):* a fifth AI unit, the weekly brief (MKT-9),
  sits outside every flow; and flow B needs document reading's page classifier to learn the class "rate
  confirmation", which is a model call in the flow though not a new unit. Model calls per flow: A — one reader
  call per posting still standing, and one conversation; B — the classifier and two reads; C — one conversation.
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
  conversation and write the flow record — in a worker job, not in the playbook's `gather` (D-DSW27, which
  corrects the first wording). The conversation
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
| RES-7 `booked_state` | code | the truck's next load, in McLeod or as a draft | the mirror itself is stale (U46). Otherwise never: "nothing next" is an answer, and M4/M5 say how often McLeod alone gives it wrongly | the mirror and the drafts (D-DSW2) |
| RES-8 `source_<name>` | code, one unit per source | the postings that answer a search plan, each with the time it was read | that source failed or refused; the other sources carry on | new (research doc §3.2) |
| RES-9 `posting_reader` | AI reader | a posting's free text as typed requirements (tarps, team, TWIC, "no reefers"), each with the words it was read from | the read failed, and the posting is then dropped (D-DSW36). "States none" is an answer, not an unknown; a requirement whose words are not in the posting is dropped by code | new; the ads Researcher's pattern (E10) |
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
| LOG-3 `eligibility` | for each load and each rule: pass or fail, with the fact it used. The rules: the hours reach the pickup and the delivery (team clocks combined); trailer type and length; weight; the endorsement on file for a hazmat, tanker or TWIC load; shop and out-of-service dates before delivery; CDL and medical card valid through delivery. *Added 2026-12-09 (§17):* the driver is not barred by a return-to-duty status (X-15, U42); the broker's authority and the company's block list (D-DSW37); the truck holds no other load or person-confirmed draft in the window (D-DSW38). Weight capacity, trailer length and which trucks are teams have no source named yet (U38) | RES-2, 3, 4, 6, 7, 9, 13; LOG-4 |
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
  → LOG-2
  → LOG-4 on our own estimate → LOG-3 on the posting's own fields
  → RES-9 → LOG-3 on what the reader found                (only the loads still standing)
  → RES-14 → LOG-4 on routed figures → LOG-3 again        (only the loads still standing)
  → RES-12 · RES-13 → LOG-3's broker rules → LOG-5 · LOG-6
  → JDG-1
  → CHK-1 … CHK-8
  → ACT-1                                   later: SIG-6 → ACT-2
```

*Order corrected 2026-12-09 (D-DSW35):* the first drawing sent every posting to the AI reader before any rule
had run, and ran LOG-5 beside the research it reads.

It stops, and shows nothing, when RES-1, RES-2 or RES-3 is unknown, when RES-7 finds a next load, when every
source failed, or when no load passed. Each of those is written to the flow record with the unit and the reason
(D-DSW19); none is a row on a dispatcher's desk, because "nothing to show" is not a task. A truck that is shown
nothing for the same reason day after day is counted in §11.

**B — book a load** (playbook `load_booking`)

```
SIG-3
  → the page classifier: is this a rate confirmation?      (no → the flow ends; nothing is shown)
  → RES-10 (two reads) → RES-11
  → LOG-7 · LOG-8 · LOG-9
  → CHK-9 · CHK-10 · CHK-11
  → ACT-3                                   the draft exists
  → SIG-4 → flow C → ACT-4                  a proposal; it books nothing (D-DSW29)
  → the dispatcher corrects, sets or confirms the truck, approves or rejects
        each correction is a new version; LOG-7 – LOG-9 and CHK-9 – CHK-12 run again on it
  → CHK-6 · CHK-9 · CHK-10 · CHK-11 · CHK-12 · CHK-13 → ACT-5 → CHK-14 → ACT-6 → CHK-14
```

A field the two reads disagree on, or a broker or stop that did not match, does not stop the flow: the field is
marked on the draft for the dispatcher. It stops with ACT-7 when a write's outcome is unknown
(never re-sent, D-MK10) or when the order was created and its assignment was not (D-DSW31). A document that is
not a rate confirmation ends the flow with nothing shown, and an order that already exists in McLeod closes the
draft with a link to that order (D-DSW32) — *corrected 2026-12-09:* the first wording made both a desk row, and
in Shadow every order already exists. Until
McLeod's API is live the flow ends at ACT-3 in Shadow, and 360 compares each draft with the order the
dispatcher keyed: that measures RES-10 and LOG-7 on every real load with no write.
In Shadow the engine performs no action, so the would-be draft is in the flow record and on no screen (E11,
D-DSW28).

**C — plan the truck** (playbook `truck_planning`)

```
SIG-4 | SIG-5 | SIG-7
  → RES-1 … RES-7 for the fleet (the board is one read)
  → LOG-4 on our own estimate → LOG-3 → RES-14 → LOG-4 on routed figures → LOG-3 again
  → LOG-6 → LOG-10
  → JDG-2
  → CHK-1 · CHK-2 · CHK-3 · CHK-6 · CHK-12
  → SIG-4: ACT-4      SIG-5, SIG-7: ACT-7, naming the load and the trucks      no truck passes: ACT-7
```

It writes nothing to McLeod of its own: an assignment is written only as part of an approved draft (D-DSW3).
Re-assigning an order that already exists in McLeod is not in this plan (X-3); for SIG-5 and SIG-7 the result
is a Follow-ups row naming the load and the trucks that could take it.

**Where each layer runs on the engine** (D-DSW20; E1 – E4):

| Layer | Runs as |
|---|---|
| 1 | the flow's detector, as the idling and tire detectors do: it opens the flow record and starts the job; the run is opened when the record is ready (D-DSW27) |
| 2 and 3 | a worker job outside the engine's tick (D-DSW27; corrected 2026-12-09 — the first wording put them in `gather`, which has no deadline, E14): code, in parallel, each unit's output written to the flow record. The playbook's `gather` reads that record. A unit runs again only when its stored output is older than its freshness window, so a re-check does not search a load source twice |
| RES-9, RES-10 | single forced tool calls made by code inside that stage; RES-10 inside document reading's own job |
| 4 | the worker's one conversation; its read tools are projections of the flow record (E2) |
| 5 | twice (D-DSW40): at the end of the job, where each check's result is written to the flow record, and in the action's executor before it acts. CHK-2 and CHK-3 are this plan's own checks on the judge's list (D-DSW39), not the engine's `validateFinal` (E17) |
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

- **EF1.** `lint:agent-fixtures` does not read whether a baseline cleared its bar (E10). A worker can pass CI
  with a recorded baseline that failed.
- **EF2.** The single-question test kit lives inside the ads module (`modules/ads/workers/evalKit.ts`). RES-9
  needs it from another module, and a module does not import another's internals, so it moves to a shared
  place first, unchanged (DSW-E1).
- **EF3.** There is no pilot list by dispatcher (E7). The pilot of these flows is named as trucks (Q-DSW7).
- **EF4.** The $25 a day is one budget for every playbook's conversations (E5); today only idling's worker
  spends against it. What these flows cost is not known (U20). It does not count the two readers at all (E13,
  EF7).
- **EF5.** A worker's settings page has no standard place for the worker's own settings card (§16.4, D-DSW26).
  The dispatch cards are the first; the repair workers will want the same.

---

## 6. The checker — what "100% safe" means here, and what it cannot mean

Layer 5. One module, run by code, in front of every proposal, every draft and every write. It holds no model.

| # | Check | Flow |
|---|---|---|
| CHK-1 | Every figure shown was computed by code from a stored row, and names that row. | all |
| CHK-2 | Every fact id the judge names for a load is a fact of that load in the flow record. The reason a person reads is assembled by code from those facts (D-DSW39), because nothing can test that a fact supports a sentence a model wrote (E9). | A, C |
| CHK-3 | The judge's list is a subset, by id, of what LOG-3 passed: nothing added, no field changed. | A, C |
| CHK-4 | The hard rules, run again on facts read at check time and on routed miles and time. For a truck on a draft the same re-run is CHK-12. | A |
| CHK-5 | Each posting was read again from its source inside the freshness window; the time of that read is shown. | A |
| CHK-6 | Our own inputs are fresh: hours clocks under 15 minutes old, a position, a free time that is not a stale estimate, and a McLeod mirror that is current (U46). A stale input removes the proposal; it is never shown with a warning instead. | A, C |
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
| U5 | Does McLeod refuse or accept a second order with the same customer and reference? How do we search for one? In the mirror the broker's own number is `loads.broker_ref` (0749); how the API searches by it is not known. | test company | DSW-B5 |
| U6 | A write-capable test company. Asked for in the unsent draft; none exists (`MCLEOD-API-KIT-PLAN-V2.md:133`). | McLeod or Alex Tzakov | every switch above `off` |
| U7 | Alex Lockwood's written OK, now including order creation and assignment, and his conditions. His September terms were SELECT-only. | Alex Lockwood | every write |
| U8 | Price and limits: the quoted ~$750 a month was verbal; call limits are unknown; whether McLeod's own "AI order creation" interface (sold through certified partners) is available on 22.1, at what price, and whether our own use needs certification. | McLeod | Q-DSW6 |
| U9 | Does LoadMaster user security apply to `/ws` calls (API Kit Q-7)? | McLeod | the integration user's profile |
| U10 | What an API-created order sets off in McLeod: billing status, EDI replies, service-failure or audit records, who it shows as "entered by". | Alex Tzakov on the test company | the canary |
| U11 | McLeod's own entry time of an order against its pickup (confirms or corrects M4, M5). `orders.ordered_date` is already readable by the connector's lumper query. | one read-only query from the office network | nothing; orders §9 only |
| U12 | How a rate confirmation reaches us, by broker (PDF by e-mail, a portal download, an EDI tender), and the share of loads McLeod creates from an EDI tender with no keying. *Corrected 2026-12-09 (§17):* the tender figure first quoted here is in no document of this repository and is withdrawn. What is measured: 944 messages with a rate-confirmation subject reached 7 dispatcher mailboxes in 7 days (`BROKER-MAIL-WORKER-PLAN.md` F12). | the dispatchers; one read-only count on `edi_order` | DSW-B1's scope |
| U13 | How well a reader reads our brokers' rate confirmations. There is no corpus: the copies are in dispatcher mailboxes (open to a worker since the 2026-12-09 re-ruling; Q-DSW2 still decides for this flow) and in McLeod Imaging (grant not run). | DSW-B0 | DSW-B3 |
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
| U26 | Whether the mirror shows a McLeod load before it has a truck, and how many a day. **Partly answered 2026-12-09 (M18):** it does. How many a day is not measured. | one read of the mirror | SIG-7 |
| U27 | For each research unit, the share of trucks and drivers it answers "unknown" for today. A rule answers no on an unknown (D-DSW14), so this is the number of trucks flow A would show nothing for. | DSW-S2a, read-only on production | which data is fixed first; whether flow A is useful before those fixes |
| U28 | Which rule inputs we keep history of — the hours at a past moment, the trailer on a past load. It decides how much of LOG-3 the replay can prove against loads really hauled. | a read of the schema in DSW-S2 | §5.8 |
| U36 | How many loads a lane needs in a week before its figure is worth reading: the smallest count at which last week's figure was close to this week's. **Partly answered 2026-12-09 (M17).** | DSW-M0, read-only on production | every rung of §15's ladder |
| U29 | Outside market data: whether any load source we license includes going rates and load-to-truck figures per lane, at what price, and on what terms beside an AI. | each source's rep, in the same message as U14 – U17 | RES-16 |
| U30 | Whether our HERE plan returns toll costs for a truck route. Our request does not ask for them today. | HERE's documentation and our account | RES-25 |
| U31 | How many active drivers have a pay type and rate on file in 360 (typed in the roster only), and whether McLeod's pay tables can be read. **Answered for 360, 2026-12-09 (M14): none of 206.** McLeod's side is U47. | one read-only count; McLeod | RES-24; LOG-12's pay part |
| U32 | How many locations have enough measured stops — arrival and departure both present, neither equal to the appointment — for a usual wait to mean anything. **Answered 2026-12-09 (M15): 63 locations have ten or more.** | one read on production (DSW-A0) | RES-17, LOG-16 |
| U33 | The share of our loads in the last 30 days that touch California, Canada or Mexico. **Answered 2026-12-09 (M16): California 13%; Canada and Mexico none.** | one read on production (DSW-A0) | how much freight LOG-15 would remove while the papers are not on file |
| U34 | Broker payment dates. McLeod's receivables are not readable by the connector's login; whether the API gives them is not known. | McLeod | RES-22 |
| U35 | How much each stage-2 angle is worth. Nobody has measured it. | DSW-S4's flow record (§13.3) | the order of §13's steps |
| U37 | Each load source's written terms on three things: an AI reading its results, keeping figures derived from its postings, and using its postings as test fixtures. U14 asks DAT only. | each source's rep, in the same one message (DSW-0b) | DSW-S1, S3a, S3c's fixtures; MKT-2 |
| U38 | Inputs LOG-3 needs that no unit produces: a truck's and trailer's weight capacity, the trailer's length, which trucks run as teams. Where each is held, if anywhere. | a read of the schema and McLeod's fields in DSW-S2a | LOG-3's weight, length and team rules |
| U39 | The basis on which a posted rate, a rate confirmation's rate and our own `load_charges` figure can be compared: all-in or line haul, fuel surcharge, which miles. D-RATE5 defines ours as total charge over billed miles. | the first source's real postings; DSW-B3 | LOG-5; MKT-10's band |
| U40 | The share of rate confirmations that name the truck or the driver. | the DSW-B0 corpus | D-DSW29 |
| U41 | The time from a rate confirmation arriving to its order appearing in the mirror. Measurable from the mail gateway's rate-confirmation subjects matched by the broker's number (`BROKER-MAIL-WORKER-PLAN.md` F11, F12), with no office network. | one read on production | D-DSW2's premise; how long a "booked" click must hold (D-DSW29) |
| U42 | Where a driver's return-to-duty status is held today and which reader Dispatch uses for the gate that "moved to Dispatch" (`mcleod/LOADS-MIRROR-PLAN.md:637-638`). | a read of the code in DSW-S2 | LOG-3's rule (X-15) |
| U43 | Whether endorsements, TWIC or a passport are already recorded outside `certifications`: the job application's declared endorsements and its document slots (0376, 0534). | one read-only count | D-DSW14's scope; Q-DSW9; Q-DSW13 |
| U44 | The hours-of-service model for a trip longer than a shift: which existing function plans resets and breaks, or none. | a read of the code in DSW-S2 | LOG-3, LOG-4 |
| U45 | Routing and FMCSA calls per search, and their cost. | Shadow | the search budget (D-DSW34) |
| U46 | Where the connector's last successful read of McLeod is recorded, so a check can tell a stale mirror. | a read of the code in DSW-S2a | CHK-6; RES-7 |
| U47 | McLeod: whether `movement_assign` is safe to repeat; whether an API-created order can be voided through the API; which movement is assigned when an order has several; whether payment dates and pay tables are readable. | McLeod, in the one message (§8) | D-DSW31; ACT-5's risk class; RES-22, RES-24 |
| U48 | Whether dispatchers will mark a proposal called or booked. §11's "shown → called → booked" and D-DSW29 rest on it. | DSW-S5 | RES-27; MKT-12 |
| U49 | Which geocoder these units may use for a posting's city, a rate confirmation's stop and a driver's home (`lib/hereGeocode.ts` and `lib/censusGeocoder.ts` exist), under which licence and at what volume. | a read of the code and the HERE terms in DSW-S1 | LOG-4 on our own estimate; LOG-6 |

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
  Echo, Arrive, J.B. Hunt and ArcBest; the partner application to Parade. *Audit, 2026-12-09:* each message
  also asks U29 and U37 (market data; terms for an AI, for derived figures and for fixtures), so that no source
  is asked twice. The McLeod message, if it has not been sent, gains U47 and U34.
- **The owner:** Q-DSW1 – Q-DSW22; a sample of rate confirmations (DSW-B0); the go-live contact (API Kit Q-9);
  dispatcher logins and their McLeod links (M7), since an approval needs a person.

---

## 9. Steps

`Gate` is what must be **true and recorded**, not expected. Lanes: **0** outside asks · **F** foundation ·
**B** booking · **T** McLeod transport (the API Kit plan's rows) · **S** search · **P** planning and data fixes.
Later sections add **A** (§13.3), **M** (§15.4) and **G** (§16.4). In a `Gate` cell a bare step name (F1, S2a)
is that DSW- step; an engine finding is always written EF.
`Units` names what the step builds, from §5 and §6; a unit is done when its proof in §5.8 is in the PR.

| Step | Lane | What | Units | Gate |
|---|---|---|---|---|
| **DSW-0a** | 0 | The McLeod message, rewritten; the message to IT on hold. **Done 2026-12-09**; the owner sends it | — | — |
| **DSW-0b** | 0 | Load-source access requests (LS0), one per company; owner sends | — | — |
| **DSW-0c** | 0 | Read-only answers we can get ourselves: U41, U43 on production; U11 and U12's count only from the office network, and not asked there while U24 is open (D-DSW15). U26, U31 – U33 were read on 2026-12-09 (§17.1) | — | — |
| **DSW-F1** | F | The unit contract (name, version, input, output or `unknownWhy`) and the flow record: two new tables, row level security on, unit runs append-only (D-DSW16, 18, 19, 46); the research job (D-DSW27) | — | Q-DSW17 |
| **DSW-E1** | F | The single-question test kit moved out of the ads module to a shared place, unchanged (EF2) | — | — |
| **DSW-P0a** | P | The board's free time: credit rest already taken; team clocks combined (§2.3). Owned by the dispatch board plan (Q-DB4); this plan waits for it and does not build it (O4) | feeds RES-1, RES-3 | that plan's step |
| **DSW-P0b** | P | Trailer type: map McLeod's codes that have one meaning; list the rest for the office. Owned by the McLeod field-gap plan (D-FG12); this plan waits for it (O4) | feeds RES-2 | that plan's step; the office's answer on `V` |
| **DSW-P0c** | P | ~~Load-rates history backfill~~ — already run (M10) | — | — |
| **DSW-S2a** | S | The truck and driver research as units over the existing readers; then U27 measured on production, read-only; U38, U46 read | RES-1 – RES-7 (RES-2 complete only after P0b; RES-7's draft half after B2) | F1 |
| **DSW-S2** | S | The rules and the arithmetic as shared pure functions, used by flows A, B and C alike; U28 | LOG-3 – LOG-6, LOG-10; CHK-4, CHK-6, CHK-12 (the same rules, run again) | S2a; U38, U42, U44 read. P0a gates leaving Shadow, not this step |
| **DSW-B0** | B | Where a rate confirmation comes from (the intake Q-DSW2 rules: a mailbox purpose, or an upload), and a corpus of rate confirmations, anonymised by the repo's fixture rule with amounts replaced (D-DSW44), each paired with its keyed order; U40 | SIG-3 | Q-DSW2; owner's sample; Q-DSW19 for its size |
| **DSW-B1** | B | Profile `rate_confirmation` in document reading (its own migration, as 0735), the class "rate confirmation" in the page classifier, two readers, its own arithmetic (§2.1) | RES-10, LOG-9, CHK-9 | B0; one profile shared with the lumper and broker-mail plans (O1) |
| **DSW-B2** | B | The draft: shared contract, `load_order_drafts` (new table, row level security on), customer and location matching from mirror data; the broker's-number match reused from the broker-mail door, not built again (O2); the hand-off action | RES-11, LOG-7, LOG-8, ACT-3, ACT-7, CHK-10, CHK-11 | F1; Q-DSW17; U12 for scope |
| **DSW-B3** | B | Flow B in **Shadow**, ending at the draft: draft against keyed order, field by field, daily | flow B to ACT-3 | B1, B2 |
| **DSW-B4** | B | The approval screen on an existing page, with the design check (desk and phone, in the PR) | CHK-13; the approval permission in the catalogue (E16) | Q-DSW5; Q-DSW16; Q-DSW20; B2 |
| **DSW-T** | T | The McLeod write pipeline and its sender, for the route U24 settles (D-DSW15); the API Kit rows that do not depend on the route as that plan orders them | — | U1, U6, U24; Q-DSW10 |
| **DSW-B5** | B | Operations `order_create`, `movement_assign` in the write pipeline; look-up before create; read-back after | ACT-5, ACT-6, CHK-14 | the pipeline's switches merged; U2 – U5 and U47 answered on our own docs; Q-DSW3; Q-DSW15; EF8, EF9 |
| **DSW-B6** | B | Proving run on the test company; then §3's replacement texts appended | — | U6, U10; Q-DSW10; B5 |
| **DSW-B7** | B | Canary (named trucks, named customers) → live | flow B whole | B6; the bar of Q-DSW19 met on B3; Q-9 contact; a pilot that a playbook with no truck obeys (EF6, Q-DSW20) |
| **DSW-S1** | S | `ExternalLoad` contract, per-company credentials, the search plan, the first source | LOG-1, LOG-2, one RES-8; the search budget (D-DSW34) | the first source's credentials and its written terms in hand (U15 or another; U37); S2a; Q-DSW17; U49 read |
| **DSW-S3a** | S | The posting reader with its fixtures and baseline | RES-9 | E1; S1 |
| **DSW-S3b** | S | Broker, lane history and routing as units | RES-12 – RES-14 | U18 for the FMCSA half of RES-13 |
| **DSW-S3c** | S | `load_search`: detector, card, prompt, tools, replay fixtures; the checks; the show and withdraw actions | SIG-1, SIG-2, SIG-6, JDG-1, CHK-1 – CHK-3, CHK-5, CHK-7, CHK-8, ACT-1, ACT-2; the proposals table | S1, S2, S3a, S3b; Q-DSW19 for what its replay is scored against |
| **DSW-S4** | S | Flow A in **Shadow** (nothing shown): would-have-shown against actually booked; D-DSW21's number | flow A | S3c. Not gated on flow B: in Shadow nothing is shown and no draft exists (D-DSW28) |
| **DSW-S5** | S | The drawer section with SIG-2's button, with the design check; the screen's record | — | S4 passes the orchestrator's bar (Q-DSW19); flow B `on` to the draft with trucks confirmed by people (D-DSW2, D-DSW29); P0a and P0b done (§2.3); U18 for CHK-7 (Q-DSW21); Q-DSW7; Q-DSW16 |
| **DSW-S6** | S | Further sources, each as its access arrives | more RES-8 | each source's written terms |
| **DSW-P1** | P | `truck_planning`: proposal on the draft; replay against McLeod's assignments | SIG-4, JDG-2, ACT-4; CHK-1 – CHK-3 if S3c has not built them | S2; B2 |
| **DSW-P2** | P | Re-plan rows on the Follow-ups desk | SIG-5, SIG-7 | P1; P0a measured again; the dispatch board plan's own step for an uncovered load, so it is built once (O4) |

**What can be finished without any outside answer** — *corrected 2026-12-09; the list as first written was
wrong on DSW-0c and DSW-B2 and is replaced by §17.9.* In short: DSW-E1, the read-only measurements, RES-1 and
RES-3 – RES-6 of DSW-S2a, and the pure rules of DSW-S2 need nobody. DSW-F1, DSW-M1, DSW-G1 and DSW-B2 create
tables and wait for one architecture ruling (Q-DSW17). **What two weeks cannot contain, whatever we build:** any McLeod write (U1, U6, U24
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
| Q-DSW2 | Where does 360 read rate confirmations? (a) one new mailbox that dispatchers forward to or brokers copy, added to the gateway list with its own purpose; (b) the dispatchers' own mailboxes, lifting D-BMR4 for rate confirmations; (c) the dispatcher drops the PDF on the load screen. | *Rewritten 2026-12-09 (§17, X-13):* the first recommendation said (a) reverses no ruling, which was wrong — a new mailbox needs a new purpose and an attachment rule of its own, and the broker-mail plan has since dropped forwarding mailboxes. Since the same day's re-ruling, a worker may read a dispatcher's mailbox. Recommended now: (b) through the broker-mail door, which already sees 944 rate-confirmation subjects a week, with (c) as the fallback for a document that arrives another way. The owner rules; the attachment rule for this purpose is written with it. |
| Q-DSW3 | May the order 360 creates carry the agreed rate and accessorials? D-MK5 forbids money writes; an order with no rate leaves billing to key it. | Yes, as a field of the order, read from the document and approved by the dispatcher; D-MK5 stays for everything else. |
| Q-DSW4 | Load rates are hidden from dispatchers in 360 today (`dispatch.load_rates` is admin-only, D-RATE6). May a dispatcher see the rate on the draft of a load they booked? | *Rewritten 2026-12-09 (§17, X-10):* "their own drafts only" would be an exception beside the permission catalogue. Recommended: seeing a draft's rate is part of the permission to approve it (Q-DSW20), because a person cannot approve a rate they cannot see. Everything else about rates is Q-DSW16. |
| Q-DSW5 | Where does a draft wait for approval? | On the Loads page, as one more queue beside the existing ones, and on the truck's drawer; decided with the design reference, not here. |
| Q-DSW6 | Build the rate-confirmation reader ourselves, or buy McLeod's partner product? | Decide when U8 is answered. Build B0 – B3 meanwhile: they cost no outside money and give the number that makes the comparison honest. |
| Q-DSW7 | Which trucks are the pilot? The engine's pilot list is by truck; there is none by dispatcher (E7, EF3). | The trucks of two dispatchers who use 360 weekly (M7), named by the dispatch manager. |
| Q-DSW8 | After 360 creates and assigns an order, does it also Send it to the driver? | No: D-LMR5 stays, and one driver has the app (M8). Revisit when the driver app is in drivers' hands. |
| Q-DSW9 | No driver has an endorsement or TWIC on file in 360 (M9). Who records them, and from what paper? | The safety office enters them on the driver's file from the CDL copy already held; until then hazmat, tanker and TWIC loads are left to the dispatcher (D-DSW14). |
| Q-DSW10 | Two things D-DSW15 leaves open. (1) Is Alex Lockwood's written OK still required before 360 writes to McLeod through the API, or is that the owner's decision alone? He set the 2026-09-24 terms for the SQL login and the office machine; the API is a product the company bought from McLeod. (2) Do the API Kit plan's own writes (stop times, papers, hire, medical card) move to the same direct route? | (1) The owner decides, and IT is told in writing what 360 will write and through what, so nobody learns it from an audit log. (2) Yes, one route for every write; two routes is two things to keep working. Both wait for U24. |
| Q-DSW11 | Where does the office record what a driver will not or may not run (a region, a city, team only), and who keeps it? Nothing structured holds it today; notes are free text. | On the driver's file, as a short list a dispatch manager keeps. Until that list exists RES-19 is not built. Once it exists, an empty list is an answer and a listed restriction removes the load (corrected 2026-12-09: "unknown, and nothing removed" contradicted D-DSW14). |
| Q-DSW12 | Which customers and lanes are commitments we cover before spot freight, and how many loads a week? 360 holds only the customer's name on each load. | The dispatch manager gives the list once; 360 shows beside it what history says we actually haul, so the list can be checked. |
| Q-DSW13 | Who records each truck's California emissions status and each driver's and truck's border papers, and from what document? None is on file. | The safety office, on the truck's and driver's file, from the certificates already held. Until then such loads are left to the dispatcher (D-DSW14); U33 says how much freight that is. |
| Q-DSW14 | Who may change the dispatch settings of §16 — the company rules, the market posture and the temporary overrides? The workers' switches are the admin's alone today. | The switches stay the admin's. The dispatch manager sets the rest, under a permission in the role matrix, with every change audited. *Added 2026-12-09 (§17, X-12):* the Automations page is the admin's alone, so those cards cannot live there for a dispatch manager. Recommended: their own section of the existing Settings page, opened by that permission. |
| Q-DSW15 | A load is already booked by phone, and 360's own check on the truck says no — no endorsement on file, a stale clock, a trailer code with no meaning. What may the dispatcher do? | (a) 360 creates the order without the assignment, and the dispatcher assigns in McLeod as today. Not (b) an override with a reason: 360 would then write an assignment it could not verify. Never (c) refuse the order: the load is booked. |
| Q-DSW16 | May a dispatcher, and a model, see figures that come from our own paid rates — a lane's band, "what we were paid here before"? Load rates are withheld by the server from everyone without `dispatch.load_rates` (D-RATE6, D-RATE7). | A person without that permission sees the position only — below, inside or above the usual — and no figure. The model is given the position, never a dollar figure. Holders of the permission see the figures. |
| Q-DSW17 | Architecture, for the coordinator and the owner: where are unit runs recorded, and which module owns the postings, the market ledger and the dispatch settings? The orchestrator plan rules out a second state store beside its runs (D-ORC53), no new module starts before the hardening program's phase 2 (Q-PH8), and `dispatch` owns no tables today. | New tables in the existing `loads` module, recorded as an architecture decision with their lifecycle declared from the start. The flow record is the units' working record; the engine's run stays the one state of the run. |
| Q-DSW18 | `docs/SILVICOM-360.md` says a feature not in its inventory needs a product decision before its plan starts. Load sourcing, the market layer and creating orders are not in it. | Add them with one D-S360 decision, citing the owner's words of 2026-12-08 at the top of this file. |
| Q-DSW19 | The bars, for the coordinator of the orchestrator plan and the owner: what flow B must reach against the keyed order before it may write (it has no judge, so the orchestrator's labelled set does not fit); how many hazmat, tanker and TWIC mentions the posting reader may miss on planted postings; how large the rate-confirmation corpus must be; and what the outcome label is for a load search. | Not recommended here: these are numbers this plan must not invent. Each is set after its first measurement in Shadow is on the table. |
| Q-DSW20 | The permission to approve an order draft: its name in the catalogue, which roles hold it at the start, and whether holding it is the pilot for flow B (the engine's pilot list is of trucks, and a rate confirmation has none — EF6). | One new permission, off for every role but admin, switched on per role by the admin. Whether a role is fine enough for a two-dispatcher pilot is read from the catalogue before DSW-B4. |
| Q-DSW21 | A posting's broker cannot be checked — the FMCSA lookup is not set up, or the broker cannot be identified. Is the load left out, or shown marked "authority not checked"? | Left out, once the lookup exists; so the lookup (U18) is a gate on showing anything (DSW-S5), not on Shadow. |
| Q-DSW22 | May a driver's safety and on-time record (RES-18) weigh in which truck is proposed for a load? | The owner's to rule; it touches how drivers are treated. Until ruled, RES-18 is shown to the dispatcher and not given to the judge. |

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
| RES-17 `facility_history` | shipper and receiver behaviour | per location, from our own past stops: the usual time from arrival to departure | `load_stops.actual_arrival_at`, `actual_departure_at`, `location_code` (0366) | no reader computes it today. 30% of McLeod's actual arrivals equal the appointment exactly and are typed placeholders (`DISPATCH-BOARD-PLAN.md:651-653`): they are excluded. A place from a posting that we have never been to answers unknown. Only 63 locations have ten or more measured stops in 180 days (M15) |
| RES-18 `driver_record` | driver reliability | per driver: on-time arrivals on our own past stops; Samsara's safety and efficiency scores | the same stop times; `driver_scores`, `driver_performance_weeks` | no on-time reader exists; the same placeholder caveat applies |
| RES-19 `driver_preferences` | what a driver will not or may not run | lanes, regions or cities a driver is not sent to; solo or team by choice | nothing structured. `unit_notes` is free text; no decline is recorded anywhere: the app refuses Accept and Decline on a McLeod load (DL014, 0661), and every load is McLeod's (corrected 2026-12-09) | where the office records it, and who (Q-DSW11). It is not read out of free text: a restriction is a hard fact and is entered by a person |
| RES-20 `customer_commitments` | freight we owe before spot freight | which customers and lanes are committed, how many loads a week, with what priority | the customer's code and name on each load, nothing else (§2.2). Derivable from history: how many loads a week we haul per customer and lane — a pattern, not a commitment | no contract, dedicated-lane, priority or credit flag; McLeod's EDI tenders are not read. The list itself is the office's to give (Q-DSW12) |
| RES-21 `region_papers` | region rules | whether this truck and driver may run a state or cross a border | `vehicles`: year, make, model, VIN, plate state, registration, IRP and IFTA accounts, engine make and model (0099); `certifications` kinds registration, IFTA, IRP, permit by state, operating authority | engine model year; any California emissions status; IRP jurisdictions; a driver's passport or FAST card; Canada or Mexico authority. How much of our freight touches California or a border is U33; who records the papers is Q-DSW13 |
| RES-22 `broker_payment` | does the broker pay | days from bill to payment per customer | `mcleod_billing`: bill date and charges per invoice | payment dates: "in McLeod's receivables tables, which the connector's login does not read" (0629:11). Whether the API gives them is U34 |
| RES-23 `fuel_cost_inputs` | real profit | the truck's miles per gallon; the diesel price along the route | `getFleetMpg`, narrowable to named trucks (`modules/fuel-spend/fleetMpg.ts:310`); posted and paid prices (`fuel_prices`, `fuel_prices_posted`, `fuel_price_days`); smart fueling's route planner | a single day's MPG is noisy (`fleetMpg.ts:305-308`); which truck-stop networks are priced in production today is not verified |
| RES-24 `driver_pay_terms` | real profit | what this driver is paid for this trip | `drivers.pay_type`, `pay_rate`, typed in the roster only (0098); `mcleod_settlements`: what each past movement paid | McLeod's pay tables are not read (U47). No active driver has a pay type or rate on file in 360 (M14), so this unit has only past settlements to read |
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

- **Flow A** (*order corrected 2026-12-09, §17*): the research a hard rule needs runs before that rule — RES-19
  and RES-21 with RES-1 – RES-7, RES-17 and RES-20 for the loads still standing before the routed LOG-3 — and
  LOG-14, LOG-15 and LOG-16 run inside that LOG-3 pass. The rest of RES-15 – RES-27 run with RES-12; LOG-12 runs
  after LOG-5 and is read by JDG-1. LOG-11 needs a further search for each candidate and LOG-13 needs every free
  truck's candidates at once, which one run for one truck cannot give: **neither is designed yet**, and each is
  designed in its own step (DSW-A6, DSW-A2) before it is built.
- **Flow B:** RES-22 and RES-20 show on the draft, beside the broker and the customer. Nothing here changes a
  draft's fields.
- **Flow C:** RES-19 and LOG-14 feed LOG-3 and LOG-10 as hard rules; RES-18 is a soft fact, and whether the
  judge may read it is Q-DSW22.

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

**A unit that joins a worker already switched on** runs and records first with its result unused, then is
switched to used by an admin; a new read tool for a judge is a new prompt version and meets the orchestrator's
bar again (D-DSW43).

| Step | What | Units | Gate |
|---|---|---|---|
| **DSW-A0** | Read-only counts on production: U31, U32, U33; RES-15's figures by delivery area | — | — |
| **DSW-A1** | The research units over data we hold | RES-15, RES-17, RES-18, RES-23 | F1; S2a; A0 (read 2026-12-09, §17.1) |
| **DSW-A2** | Fleet-wide matching, proven by replay against the dispatchers' own assignments on total empty miles | LOG-13 | S2 |
| **DSW-A3** | Facility wait in the trip maths; trip cost with the parts we hold | LOG-16, LOG-12 | A1 |
| **DSW-A4** | The recorded facts and their rules, each after its question is answered | RES-19 – RES-21, RES-24, LOG-14, LOG-15 | Q-DSW11 – Q-DSW13, and the records they name filled in: LOG-15 fails closed and would remove 13% of our freight (M16) if it ran first |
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
| Stage 3 | flow B live (DSW-B7); for the class proposed: the count of drafts approved with no correction and of read-backs that matched, over a period and to a bar the owner names then | D-DSW3 for that class only; D-LMR5 for sending to a driver; the orchestrator plan's "no action in the `approve` class runs without a person, ever" and the engine's ceiling on irreversible actions; D-AIN7's ladder | a pilot list by dispatcher or by class (EF3); drivers on the app — 1 of 195 today (M8) |
| Stage 4 | stage 3 running; the same kind of count for messages a person approved unchanged | D-DSW13; D-BMW10 (360 never sends a reply; a broker's text reaching a model was re-ruled on 2026-12-09); the owner's "not now" on calls | whether any source's API offers booking is not established for any source; the terms of each broker and source for an automated counterpart; the law on automated calls, to be read then |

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
| MKT-1 `own_rate_ledger` | daily | adds yesterday's delivered loads to a ledger of paid rate per mile, by lane and day | `load_charges`: line haul and billed miles on 13,036 loads delivered since 2026-03 (M10) | a split order carries its whole total on every leg (D-RATE4), so such legs are left out. Freight at a repeated amount is kept apart from the rest (M13, D-DSW41); the figure follows D-RATE5's definition |
| MKT-2 `posting_pulse` | daily | from the searches flow A ran that day, per pickup area and trailer type: how many postings were seen, the middle posted rate per mile, — as counts and middles, never the postings. How quickly postings disappear is not measured: it would need timed re-reads (D-DSW33) | nothing: no source is connected | whether each source's terms let us keep figures derived from its postings (U14, U29). D-DSW9 keeps the postings themselves for days only, whatever the answer |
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

**Who writes and who reads** (*added 2026-12-09, D-DSW41*). The MKT units write the market memory. RES-12,
RES-15, RES-16 and RES-23 are its readers for one load — they are not second builders of the same figures,
which the tables of §13 and §15 read as if they were. MKT-3, MKT-11 and MKT-13 have one reader, the weekly
brief; if the brief is not built, they are not built. The ladder that M12 and M17 actually measured is the pair
of states, then the origin or delivery state, then the fleet; a finer area comes only with an outside source
that defines its own. Trailer type is not a dimension until DSW-P0b says what each trailer is.

### 15.3 How the flows use it

- **LOG-5** (§5.3: revenue per total mile, beside our own history) gains one more output once DSW-M1 exists: it
  places the posted rate in the lane's band for this week — below, inside, above — and says which witness and
  how many loads the band rests on. It stays pure: the band is read by RES-12 and handed to it (D-DSW41). The
  two rates are compared only on a basis that is the same for both, which is not established yet (U39). Where no rung has
  enough loads, it says "no benchmark" and the load is ranked on its other facts.
- **JDG-1** reads the lane's trend and the destination's trend as facts: a load into an area our trucks have
  been leaving slowly for three weeks is a different load from the same rate into an area they leave the same day.
- **LOG-11** plans the load after next on MKT-7 and MKT-10, not on a guess.
- **Regions are scored, never listed.** No area is switched off by a setting, and a temporary override (§16.2)
  moves an area's score, never removes it (D-DSW42). An area the market has turned against falls in the ranking
  by itself, and rises again by itself.
- **MKT-12 is what makes this intelligence rather than arithmetic:** each month the layer's own marks are
  scored against what happened, and a benchmark that was wrong is shown as wrong.

### 15.4 What it waits for

| Step | What | Units | Gate |
|---|---|---|---|
| **DSW-M0** | Read-only on production: the smallest count at which last week's lane figure was close to this week's (U36); the share of loads on split orders | — | — |
| **DSW-M1** | The ledger, the trends and the benchmarks from our own freight | MKT-1, 5, 6, 7, 10 | F1; M0; Q-DSW17; Q-DSW16 before any figure is shown. Staging has no worker for scheduled jobs (`docs/WORKER-DEPLOYMENT.md`), so these jobs are checked by tests and in production |
| **DSW-M2** | The public diesel series | MKT-8 | an API key from the Energy Information Administration; the series read from its documentation |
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
| **Company rules** | things that are ours and not the market's: spare hours required above the legal minimum; brokers we do not work with, each with its reason (home-time thresholds are not here: they are already the carrier's settings in `home_time_settings`, D-HT12, and home fit ranks and never removes — D-DSW45); how fresh a posting must be to be shown; which load sources are connected, and their credentials | the dispatch manager (Q-DSW14) | new: a dispatch settings record, shown as cards on the three workers' existing pages |
| **Market posture** | how selective the search is **against this week's band**: strict (inside or above the band), normal, or open (also below it when the truck has waited or the destination is strong). One dial, relative, never a rate | the dispatch manager; MKT-12's scorecard says each month what each position would have meant | the same record. **Not designed** (audit, 2026-12-09): what each position does, its default, and what it does on a lane with no benchmark — most lanes (M12) — are not defined, and a position that hides loads would contradict "only a hard fact removes". It is designed after MKT-12's first month and built only then (D-DSW42) |

**Nothing about money or regions is a permanent parameter.** There is no minimum rate and no list of regions.
Rates are judged against MKT-10's band; regions are scored by MKT-7.

**Temporary overrides are how a person steers the market layer, and each one ends.** An override moves a score;
it never removes a load (D-DSW42). "Rank this area lower this week", "favour loads toward that area until Friday", "treat this lane as strong": each has an area or
a lane, a direction, the person, a reason and an end date. The longest an override may run is the owner's to set (Q-DSW14); the
first wording said 14 days, a number nobody measured or ruled. It expires by itself;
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

- **D-DSW23. The settings are an input, read once per research pass and stamped on it** (a flow can live for
  hours, so "once per flow", the first wording, would keep an expired override alive — D-DSW45). One reader returns the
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
  modules'. The engine keeps what is the engine's. Where their cards live is Q-DSW14: the worker's existing settings
  page is the admin's alone, so it cannot be the dispatch manager's (X-12). The engine has no standard place for a worker's own card either, and that is finding EF5 for the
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

---

## 17. Audit, 2026-12-09 — what was wrong, what was open, what is closed

**How it was done.** Four reads of this file on `origin/main` `106410877`. (1) Every statement that can be
checked against this repository — about 165 — against the code, the migrations and the documents it cites: about
145 held, 14 were wrong or imprecise, 6 had nothing behind them. (2) Every ruling cited from another plan — about
57 — against its own text, and the other plans against this one for conflicts: 10 citations had problems, and
eleven rulings this plan touches were missing from §3. (3) The three flows walked unit by unit by a reader who
did not write them, as an engineer told to build with no guesses. (4) Every ID and count, by script. The first
three were done by independent reviewers; each claim written below was read again at its cited line before it
was written. Five open facts were then read on production, read-only.

**The verdict.** As it stood this morning the plan could not be built without guessing. Its facts were mostly
right; its flows had steps in an order that cannot run, an action reachable without the check a decision
demanded, a central decision (D-DSW2) with no input behind it, four places where the design needs the engine to
do what the engine does not do, and eleven standing rulings it crossed without saying so. Facts found wrong are
corrected where they stand, each marked with this date. Everything else is below with an ID: a decision where
the answer is this plan's to write, a question where it is the owner's or the coordinator's, an unknown where
it is a measurement. **Nothing below is decided by guessing a number.**

### 17.1 Measured in this audit

Production, read-only, 2026-12-09, same method as §1. No rate in dollars.

- **M13 — our busy lanes are mostly fixed-amount freight.** On the 62 state-to-state lanes with 13 or more loads
  in 90 days, 48% of the loads carry a line-haul amount that the same customer paid on the same lane three or
  more times in those 90 days. On the 940 thinner lanes it is 9%. Five customers are 57% of the loads. *What it
  means:* a "trend" in our own rate on a busy lane is mostly which customer's freight we hauled that week.
  *Caveat:* a repeated amount is taken as a sign of a fixed rate; 360 holds no contract flag (§2.2, Q-DSW12).
- **M14 — no driver has pay terms on file in 360.** Of 206 active drivers, none has a pay type or a pay rate.
- **M15 — facility history is thin.** In 180 days, 4,854 location codes have at least one stop whose arrival
  and departure are both recorded and are not the appointment itself; 162 have five or more, 63 have ten or
  more, 13 have twenty or more.
- **M16 — California is 13% of our freight; the borders are none.** Of 1,785 loads delivered in 30 days, 227
  have a stop in California. No stop in the mirror carries a state code outside the United States.
- **M17 — how many loads make a weekly figure.** For an origin state, the middle week-to-week change in our
  rate per mile was 16% with fewer than 5 loads a week, 8% with 5 – 12, 5% with 13 – 25 and 3% with 26 – 50
  (26 weeks, 957 pairs of weeks). For a pair of states the figure is flattened by M13's fixed amounts and says
  less. So below about 13 loads a week most of what moves is noise.
- **M18 — McLeod does hold loads with no truck.** Of 19 open loads with a pickup still ahead, 18 had no truck,
  12 of them picking up within 24 hours. *Caveat:* one moment; a truck McLeod names that 360 cannot match also
  reads as "no truck".
- **M19 — one search per truck turn is already more than one DAT seat allows.** M3 counted 1,390 truck turns in
  30 days. DAT's product schedule states 500 searches per user per month for DAT One (U14). What limit applies
  to API use is not known; the arithmetic is why D-DSW34 exists.

### 17.2 Engine facts added

Read from code on `origin/main`, 2026-12-09, each at the line given.

- **E11 — Shadow performs no action, a reversible one included.** In Shadow the runner records what it would do
  and calls only the executor's precheck (`apps/api/src/modules/ops/runner.ts:321-328`). An action that saves a
  draft or a list saves nothing in Shadow.
- **E12 — the pilot list does not apply to a run with no truck.** Pilot and hold-out are lists of vehicles, and
  a run whose subject is not a vehicle skips both (`packages/shared/src/ops/modes.ts:43-45`).
- **E13 — the daily AI budget counts conversation turns only** (`modules/ops/storeReads.ts:81-94`). A model call
  made by code outside a turn — RES-9, RES-10, MKT-9 — is neither counted nor stopped by it.
- **E14 — the runner walks runs one after another**, up to 20 a tick, with a 150-second budget for starting them
  and a 300-second lease (`modules/ops/scheduler.ts:19-27`); `gather` has no deadline of its own and runs again
  on every re-check (`runner.ts:169-171`).
- **E15 — an approval on a record wakes nothing.** The events that make a run due are a reply and a call
  summary (`packages/shared/src/ops/wake.ts:29-33`).
- **E16 — an action approved on a record must name a permission from the catalogue and the page it is given
  on**, or its contract is refused (`packages/shared/src/capabilities/action.ts:138-142`).
- **E17 — `validateFinal` checks cited facts on the closing decision only** (`turn/runTurn.ts:183-201`). A list
  with a reason per item travels in an action's input, where nothing checks citations item by item.
- **E18 — a step stores its facts only up to 4,096 bytes** (`packages/shared/src/ops/reviews.ts:27`).
- **E19 — a run that ended held is started again only when its reason is a data reason**
  (`orchestration/playbooks/sourceRuns.ts:26-27`).
- **E20 — after an action that failed, the runner goes on to the next planned action** (`runner.ts:447-449`); a
  plan's actions are all built before the first one runs.
- **E21 — staging has no worker for scheduled jobs** (`docs/WORKER-DEPLOYMENT.md:18`).

### 17.3 Engine findings added, for the orchestrator plan

Named, not fixed here (D-DSW1). None of EF1 – EF9 has a step in the orchestrator plan yet, and the three
playbooks are in neither that plan nor `docs/ARCHITECTURE.md`; putting them there is the coordinator's (O7).
"The engine does not change" (D-DSW1) is true only once these are steps there.

- **EF6.** A pilot that a playbook with no truck obeys (E12). `load_booking`'s subject is a document.
- **EF7.** Model calls outside a turn have no budget and no fixtures gate (E13): the two readers and the weekly
  brief. They need a counted cap and the same gate before any of them runs on real text.
- **EF8.** An approval given on a record must make its run due (E15), or the write waits for the next re-check.
- **EF9.** A second action that needs the first one's result — the assignment needs the ids the created order
  returns (E20, U4). Either one executor does create, read-back and assign in order, or the engine learns to
  plan again between actions.

### 17.4 Decisions added

- **D-DSW27. Research runs as a worker job, not inside the engine's tick** (E14). Layers 1 – 3 and the first
  pass of the checks run in a job that writes the flow record. The playbook's run starts when the record is
  ready, through a detector that reads it — the hand-off E3 already describes. `gather` reads the record and
  returns a projection small enough for E18. A flow's stops use reasons the engine restarts on (E19).
- **D-DSW28. What Shadow means for these flows** (E11). In Shadow the job still writes the would-be list or the
  would-be draft to the flow record, and the comparison with what the dispatcher did reads it there. No draft
  and no list exists for a person. So flow A's Shadow does not wait for flow B; showing proposals (DSW-S5) does.
- **D-DSW29. A draft books a truck only when a person says so.** A rate confirmation names a load, not always a
  truck (U40). The truck counts as booked for RES-7 when a person has set or confirmed it on the draft, or has
  marked a proposal booked. Flow C's proposal marks nothing and withdraws nothing. This is what D-DSW2 meant and
  did not say; how long a "booked" mark holds before a rate confirmation arrives is set from U41.
- **D-DSW30. What runs at approval.** CHK-6, CHK-9, CHK-10, CHK-11, CHK-12 and CHK-13, on the version being
  approved, before ACT-5. D-DSW5 demanded the duplicate look-up there and the first drawing left it out. A
  marked field blocks approval when McLeod requires that field (U2); until U2 is answered, every marked field
  blocks.
- **D-DSW31. One write per approved version, sent while the approver is there.** The pipeline's key is the draft
  and its version, unique in the database. The write is attempted once, at approval; if it cannot be sent then,
  the approval lapses and the person is told — nothing is sent later. An unknown outcome locks the draft
  (D-MK10). An order created whose assignment was refused or unknown becomes "created, not assigned", with a
  desk row; 360 sends no second assignment (U47).
- **D-DSW32. An order already in McLeod closes the draft with a link, not a desk row**, matched by customer and
  the broker's own number (`loads.broker_ref`). The same document arriving twice is one draft, keyed by the
  document. A draft not approved by its first pickup time closes. A revised rate confirmation for an existing
  order is the lumper and broker-mail plans' (O1).
- **D-DSW33. No source is read on a timer.** A shown proposal carries the time of its last check and is checked
  again when a dispatcher opens the drawer, at most once per freshness window. SIG-6 keeps only "the truck got
  a next load". This settles D-DSW9 against SIG-6, CHK-5 and MKT-2, which all implied timed reads.
- **D-DSW34. Searches are counted, per source, per company, per day, in code** (M19). SIG-1 searches once per
  truck turn and only in office hours until U19 says who works nights and weekends; SIG-2 is on demand; at the
  budget SIG-1 stops first. Each budget is the number in that source's written terms (U14 – U17), never ours.
- **D-DSW35. Cheap rules before the AI reader; research before the logic that reads it.** §5.7's drawings are
  corrected to this.
- **D-DSW36. The posting reader's empty answer is an answer.** Unknown means the read failed, and that posting
  is dropped. Because a missed hazmat, tanker or TWIC mention would pass a load D-DSW14 forbids, the reader has
  a miss bar on planted postings before anything is shown (Q-DSW19). What remains is stated in §6: the
  dispatcher's call and the rate confirmation are the second and third time the requirement is read.
- **D-DSW37. Broker rules and company rules are logic, so they are checked twice.** LOG-3 applies the broker's
  authority, the company's block list and the company's spare-hours rule before the judge; CHK-4 and CHK-7 run
  them again. A load removed after judging leaves the list shorter; nothing is added in its place.
- **D-DSW38. A truck is not committed twice.** LOG-10 and CHK-12 refuse a truck that holds another load or a
  person-confirmed draft overlapping the window.
- **D-DSW39. A reason is assembled by code.** The judge returns the loads in order and, for each, the ids of the
  facts behind its choice; the sentence a person reads is built from those facts in slots (E17).
- **D-DSW40. A check is not pure, and runs twice.** It is named research units read again, then the pure rule.
  It runs at the end of the job, where its result is recorded per check, and again in the executor before the
  action. In Shadow only the first runs.
- **D-DSW41. One owner for each market figure.** §15.2's units write; RES-12, RES-15, RES-16 and RES-23 read for
  one load. MKT-1 keeps repeated-amount freight apart (M13) and uses D-RATE5's definition of rate per mile. The
  ladder is what was measured: pair of states, state, fleet. A rung is used when it has about 13 loads in its
  window (M17); DSW-M0 confirms the number per rung before DSW-M1 is built on it.
- **D-DSW42. An override and a posture rank; they never remove.** Only a hard fact removes (§13). Market
  posture is not designed and is not built before MKT-12's first month.
- **D-DSW43. A unit that joins a live worker runs unused first.** It writes its result to the flow record with
  "used" off, so its effect can be read before it changes a proposal; an admin switches it to used. A new read
  tool for a judge is a new prompt version and meets the orchestrator's bar again.
- **D-DSW44. No real posting and no real rate in this repository.** It is public, and a source's licence may
  forbid passing its data on (U37). The posting reader's fixtures are written by us. The ranker's replay is
  built from loads we hauled. The rate-confirmation corpus is anonymised by the fixture rule with its amounts
  replaced.
- **D-DSW45. Settings are stamped per research pass; home-time thresholds are read, not restated.** They are
  the carrier's settings already (`home_time_settings`, D-HT12), and home fit ranks and never blocks
  (`HOME-TIME-PLAN.md:444`).
- **D-DSW46. The flow record keeps a unit's input, not only its hash** — or the ids of the stored rows it read —
  so replay has something to run on. Rows that hold a posting are purged after the source's days, as a declared
  lifecycle; replay over postings reaches only those days. What stage 3 and MKT-12 read as evidence is derived
  figures and outcomes, which hold no posting text and are kept.

### 17.5 Rulings this plan touches that §3 did not list

Nothing is edited in the other documents by this PR (§3's rule). Each row is closed by the step or the question
named.

| # | Ruling, and where | What this plan does to it | Closed by |
|---|---|---|---|
| X-7 | D-MK2's closed list of what 360 writes (`MCLEOD-API-KIT-PLAN-V2.md:35`) | D-DSW5 adds two operations | appended with X-1 at DSW-B6 |
| X-8 | D-MK10, D-MK13, D-MK14, D-MK35, D-MK37, D-MK38 — each written for the agent on the office machine (`V2:43-71`) | D-DSW15 sends from AWS and leaves that agent alone | rewritten with X-6, after U24 |
| X-9 | D-MK36 and `V2:134`: Alex Lockwood's written OK is a hard stop on every write | Q-DSW10's recommendation would end that | Q-DSW10; if ruled so, D-MK36 gets a replacement |
| X-10 | D-RATE6, D-RATE7: load rates are withheld by the server from everyone without `dispatch.load_rates` (`LOAD-RATES-PLAN.md:145-157`) | RES-12, LOG-5, MKT-10 and MKT-9 would show or feed figures from our paid rates to dispatchers and to a model | Q-DSW16 |
| X-11 | D-ORC53: no second state store beside the runs table (`OPERATIONS-ORCHESTRATOR-PLAN.md:164`, `:958`); Q-PH8: no new module before phase 2; `dispatch` owns no tables | D-DSW19's flow record; the postings, the market ledger, the dispatch settings | Q-DSW17 |
| X-12 | D-ORC50: the Automations page is the admin's alone | Q-DSW14 put a dispatch manager's cards on it | Q-DSW14, reworded |
| X-13 | The mail gateway's rules for a new mailbox: its own purpose and its own attachment rule (repair plan D-RW22, D-RW23; broker-mail D-BMR16, as reported by the review) | Q-DSW2 said option (a) reverses nothing | Q-DSW2, rewritten |
| X-14 | `docs/SILVICOM-360.md:145-146`: a feature not in the inventory needs a product decision before its plan starts | this plan started without one | Q-DSW18 |
| X-15 | The return-to-duty gate "moved to Dispatch" when 360's assign door was removed (`mcleod/LOADS-MIRROR-PLAN.md:637-638`) | ACT-6 assigns again, and LOG-3 had no such rule | LOG-3's rule, added; U42 |
| X-16 | "No action in the `approve` class runs without a person, ever" (`OPERATIONS-ORCHESTRATOR-PLAN.md:953`); D-AIN7's ladder | stage 3 | named in §14's table |
| X-17 | D-ORC59 with D-ORC111, D-ORC118, D-ORC120 | D-DSW12 quoted a superseded form and swapped its answer key | D-DSW12, corrected; Q-DSW19 |

### 17.6 Two plans, one thing — who owns it

| # | The thing | Also planned in | Owner |
|---|---|---|---|
| O1 | Reading a rate-confirmation PDF | the lumper plan; the broker-mail worker plan (D-BMW6) | one profile in document reading, built by whichever step lands first and reused |
| O2 | Matching a broker's number to a load | the broker-mail worker plan (D-BMW3) | the broker-mail door; DSW-B2 reuses it |
| O3 | Load offers that arrive by e-mail (1,401 in 7 days, that plan's F6) | D-BMW9 keeps them "as a kind only" for load sources | this plan, as one more source in DSW-S6; nobody owned it |
| O4 | The board's free time; trailer type; finding a truck for an uncovered load | the dispatch board plan (Q-DB4, its uncovered-load step); the McLeod field-gap plan (D-FG12) | those plans; this one waits |
| O5 | Trip cost, and rate per mile | `TRUCK-DRIVER-PNL-PLAN.md`; D-RATE5 | those definitions; LOG-12 and MKT-1 use them |
| O6 | The McLeod write pipeline and its transport | the API Kit plan | that plan; this one adds two operations |
| O7 | EF1 – EF9 and where these playbooks are listed | the orchestrator plan, which has no entry yet | its coordinator |
| O8 | The weekly brief (MKT-9) | the briefings of the insights module | that module sends it |
| O9 | Home-time thresholds | `home_time_settings` (D-HT12) | that table |

The status line says these flows come after idling, tires and the repair workers. No gate says so; the order
between playbooks is the coordinator's (O7).

### 17.7 Every number this plan uses, and where it comes from

A number with no source was an assumption. Each now has one of four sources, or is marked not set.

| Number | Where used | Source |
|---|---|---|
| Hours clock older than 15 minutes is missing | RES-3, CHK-6 | existing board code (§2.1) |
| How many loads are shown ("up to five") | JDG-1 | **not set**; decided with the design reference in DSW-S5, not by the worker |
| How long before a truck is free the search starts | SIG-1 | **not set**; Shadow runs several windows side by side and records each (DSW-S4) |
| How far from the free place to search | LOG-1 | first value from what dispatchers really ran: M3's 90th-percentile empty leg; then D-DSW21's number |
| A posting's freshness window; how many days a posting is kept | CHK-5, D-DSW9 | each source's written terms (U14, U37) |
| Searches a day | D-DSW34 | each source's written terms |
| Loads a rung needs | §15 | M17, confirmed per rung in DSW-M0 |
| Rising, flat, falling | MKT-6 | must exceed M17's noise for that rung; set in DSW-M0 |
| This week against the last 4 and the last 13 | MKT-6 | **not set**; a choice of the first build, scored by MKT-12 |
| The band's low, typical, high | MKT-10 | **not set**; decided in DSW-M1 and written there |
| Capacity "over the next three days" | MKT-3 | **not set**; built only with the brief (D-DSW41) |
| The longest an override may run | §16.2 | the owner (Q-DSW14) |
| The bars: flow B against the keyed order, the reader's miss bar, the corpus size | D-DSW12 | the coordinator and the owner (Q-DSW19) |
| The orchestrator's own bar before `on` | D-DSW12 | that plan, never restated |
| Actions a day per driver and per company | the engine's limits | declared in DSW-S3c from M3's count of turns |
| Home-time thresholds | LOG-6 | `home_time_settings` |

Also undefined until its step, and named so nobody builds on a guess: what one real load is across two sources
(LOG-2), how a broker and a stop are matched and how close is close enough (LOG-7), what makes two reads
independent (RES-10), which time zone a posting's times are in, and what a posting with no rate is ranked on.
Each is written into its contract in the step that builds it, from the first real data of that step.

### 17.8 Not designed

Named in §13 – §16 and not designed; none may be built from its one-line description.

- **LOG-11**, the load after next: it needs a search per candidate, which a pure unit cannot make, and a budget.
- **LOG-13**, the whole fleet at once: one run is one truck; this needs a pass over a company.
- **Market posture** (D-DSW42).
- **Stages 3 and 4** (§14).
- **A flow across three playbooks:** which record links the runs of flows B, C and B again, and which run owns
  the draft once flow C has answered. Written in DSW-F1.

### 17.9 What can be built today, corrected

| | Steps | Waits for |
|---|---|---|
| Nobody | DSW-E1; the read-only measurements still open (U27, U38, U41 – U46, DSW-M0's per-rung count); RES-1 and RES-3 – RES-6 of DSW-S2a; the pure rules of DSW-S2 | — |
| One architecture ruling | DSW-F1, DSW-M1, DSW-G1; then DSW-B2 | Q-DSW17, and Q-DSW18 for the product inventory |
| The owner | DSW-B0 (the sample; Q-DSW2); DSW-B4 (Q-DSW5, Q-DSW16, Q-DSW20); anything shown to a dispatcher (Q-DSW16, Q-DSW21) | those questions |
| The coordinator of the orchestrator plan | Shadow for flow B and flow A as engine runs; every `on` | EF6 – EF9 as steps there; Q-DSW19 |
| Other plans | DSW-P0a, DSW-P0b; the rate-confirmation profile; the broker's-number match; the write pipeline | O1, O2, O4, O6 |
| Outside parties | any search (a source's credentials and terms); any McLeod write (U1, U6, U24, U47); showing a load's broker (U18) | §8 |

### 17.10 What this audit did not do

- It did not re-run M1 – M8 or re-read every line of the API Kit plan and the load-sources research; the
  reviewers checked this file's citations of them.
- It did not confirm that every N row §2.2 names is merged (N-1 could not be confirmed), nor the date behind
  "185 of 186 active drivers" in §2.1, nor the source of U8's "sold through certified partners". Those three
  statements stand unverified.
- It did not design what §17.8 lists.
- X-13's citations of the repair and broker-mail plans are as the review reported them; they are read again
  when Q-DSW2 is ruled.
