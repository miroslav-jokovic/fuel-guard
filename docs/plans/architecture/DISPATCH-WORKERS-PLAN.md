# Dispatch workers — the orchestrator finds the load, plans the truck and keys the order · 2026-12-08

**Status:** PLAN, written 2026-12-08 and revised 2026-12-10, read against `origin/main` `106410877`. Nothing below is built. Its flows run as their own
pipeline under the operations orchestrator's switches, and call its runner only for a judge's conversation
(`OPERATIONS-ORCHESTRATOR-PLAN.md` v2; D-DSW1); where the three flows stand in that plan's order of work is its
coordinator's to say, and they are not listed there yet (O7). The off/Shadow/on switch, the pilot list, turns and
the capability registry are that plan's and are not restated here. Writing to McLeod extends `docs/plans/mcleod/MCLEOD-API-KIT-PLAN-V2.md`.
Load sources start from `docs/plans/dispatch-loads/LOAD-SOURCES-RESEARCH-2026-12-01.md`.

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
orchestrator layer."* Asked whether the plan should be rewritten in that structure: *"Yes, rewrite it."* The plan is built that way: three
flows of small units in layers (§0, §5). Asked the same day whether the angles a dispatcher weighs that this plan lacked, and the
path to an autonomous dispatcher, should be added: *"Yes, add them."* Those are §13 and §14.

**Owner direction, 2026-12-09, on settings and the market:** a settings layer and settings pages are wanted, *"so
we can have control and optionality to set some parameters for this workers and orchestrators"*; and, of a first
proposal that listed a minimum rate and excluded regions among them: *"We can't set permanent parameters about
regions and money, because this is not dictated by us and it is decided by market. That is why I have mentioned
intelligence and that we need system that will follow trends and market on daily-weekly-monthly base."* Those
are §15 (the market layer) and §16 (settings).

**Owner direction, 2026-12-09, on gaps and assumptions:** *"Let's make sure that we have not made some gaps,
blockers or assumptions. Also we want to make sure logic we have planned is consistent and coherent, so we are
sure when we start building we will not have any assumptions."* And: *"I want this to be perfect and enterprise
grade, reliable and precise."* The plan was read again for that — against the code, the other plans' rulings,
production, and each flow step by step — and rewritten wherever it was wrong or silent. It carries no list of
its own past mistakes: what it says now is what holds.

**Owner direction, 2026-12-09, on starting:** *"Analyze and research and update plan with proper solutions to
unblock Build 1."* Everything Build 1 waited for was taken to the code or to production the same day. What they
answered is §1.8 and §2.6; what was decided on those answers is D-DSW95 – D-DSW101; and Build 1 starts with
nobody. Of the two things it then waited for from the owner, both were given the
same day, below (D-DSW101, §9).

**Owner ruling, 2026-12-09, on rate confirmations.** Told that the ruling had three parts — whether 360 may
take the PDF of a rate-confirmation e-mail from the seven dispatcher mailboxes it already reads and have the
model read it; whether that starts now or after IT applies the mailbox scope; and how long such a document is
kept — with the recommendation "yes, starting now, in Shadow only, kept for the length of the Shadow run", and
asked: *"Do you approve reading rate-confirmation PDFs from the seven mailboxes starting now, in Shadow
only?"*, the owner answered: *"Yes, start now."* That rules Q-DSW2 and Q-DSW24 for those seven mailboxes and
for Shadow. He did not speak to how long a document is kept: the figure put with the question stands until he
says otherwise (§17). Nothing wider is ruled — not showing a draft made from such a document to anyone, and not
any other mailbox.

**Owner ruling, 2026-12-09, on staging's size.** Asked: *"Do you approve staging one size larger, about $25 a
month?"*, the owner answered: *"Yes, approve staging one size larger."* The staging server was changed from
`t4g.medium` to `t4g.large` the same day (E50). That closes the first line of Q-DSW33; its second line — the
spending ceiling, and production's size — is not ruled.

**Owner direction, 2026-12-10, on finding loads (spelling and punctuation normalised, words unchanged):**
*"Sometimes loads are listed with specific times, but when you call the broker he actually tells us that we can
pick up even later or earlier. So we need this to be more intelligent."* *"Most of the planning in this
intelligence system is focused to locate and check truck availability instead of focusing to improve
intelligence on load finding, and smarter selecting the best one."* *"We need to base this, instead of per earn a
day, to be focused on rate per mile."* *"We need to add more AI involvement and see how to properly and more
reliably find best loads for trucks."* The sources planned, in his list: Navisphere Carrier (C.H. Robinson),
Arrive Logistics, EchoDrive, J.B. Hunt, Parade, ArcBest, DAT360, Internet Truckstop; *"also we already
implementing dispatchers' emails in our system and we will also connect this in this feature."* Asked: *"Should
I update the plan with the 7 new workers and these 9 sources?"*, the owner answered: *"Yes, update the plan."*
Those are D-DSW110 – D-DSW115 and §5.11.

**The zero-assumption rule of this file.** Every statement is one of three kinds and says which:
**measured** (a number read from production or from code on a named day, with its method and its caveat),
**ruled** (a decision with its ID and date), or **unknown** (listed in §7 with who answers it and what it blocks).
A step that depends on an unknown fact is gated on that fact in §9; it is never built on the expected answer.

IDs in this file: **D-DSW\*** (decisions), **Q-DSW\*** (open questions), **DSW-\*** (steps), **M\*** (measurements),
**U\*** (facts we do not have; numbers skipped here and in the other lists are taken by a branch still being built), **E\*** (facts read from the code, §2.4 – §2.6), **EF\*** (findings for the orchestrator plan,
§5.9), **X-\*** (rulings of other plans that this one changes or touches, §3), **O\*** (things two plans both plan,
and who owns each, §3.3), and the units **SIG-**, **RES-**, **LOG-**, **JDG-**, **CHK-**, **ACT-**, **MKT-** (§5, §6, §13, §15). Progress goes in `orchestrator-log/`, one file per entry, named
`<date>-DSW-<step>-<what>.md`. It never goes in this file's body.

---

## 0. What we build, in one paragraph

Three **flows** — find a load, book a load, plan the truck — each a fixed sequence of small **units** in six
layers. A unit does one job, takes one typed input, gives one typed output, answers "unknown" instead of
guessing, and has its own tests. The flow runs the sequence; no unit calls another.

| Layer | Its job | Made of | Units |
|---|---|---|---|
| 1 Signals | notice that something needs doing | code | 7 |
| 2 Research | gather the facts, one subject each | code, and three AI readers that each answer one question about one text | 17 |
| 3 Logic | rules and arithmetic | pure code | 11 |
| 4 Judgement | say where else to look, weigh what passed, choose among it | AI | 4 |
| 5 Checking | refuse what is wrong, on facts read again | code | 13 |
| 6 Action | show, draft, write, hand to a person | code | 7 |

59 units, AI in seven of them: three readers and four judges (D-DSW17). A rule is not a unit, and neither is a
rule run a second time (D-DSW88). Every flow is complete in code: a judge only improves an order that code
already made (D-DSW89). The flows run as one pipeline under the orchestrator's switches (D-DSW1), and are built
in four builds, the first of which needs about 30 units and nobody outside the company (D-DSW91). This is
stage 1 of four on the way to an autonomous
dispatcher (§14); stage 2 adds 13 further units, none of them AI, for what a dispatcher weighs beyond the law, the
equipment and rate per mile (§13), and a seventh layer of 10 units — eight code, an AI brief that is off by default, and an AI coach that learns from what dispatchers booked — that follows the market by
the day, the week and the month, so that no worker ever compares a load with a rate or a region a person typed (§15). What a
person does set is in §16.

**Find a load.** For a truck that is coming free and has nothing booked next, 360 looks first at our own open
loads that have no truck, then searches the load sources we hold a licence to search and the load offers in
dispatchers' mail, drops every load the truck, the driver or the hours cannot legally and physically
take, says which of the others would fit only if the broker moved a time (D-DSW111), ranks them by rate per mile
(D-DSW69), and shows the top few on that truck's row of the Dispatch board with the reason and the
broker's phone number. The dispatcher calls.

**Book a load.** Today a dispatcher books by phone, the broker e-mails a rate confirmation, and the dispatcher
types the order into McLeod and assigns the truck, driver and trailer. 360 reads the rate confirmation, drafts the
order and the assignment, and shows the draft. On the dispatcher's approval, 360 creates the order in McLeod and
assigns it, through McLeod's own API.

**Plan the truck.** 360 proposes which truck and driver take a load — on each drafted order, and again when a
truck runs late, a driver's time off comes near or a unit comes due for the shop.

The dispatcher keeps three jobs: calling to book, tracking and tracing, and dealing with drivers. Nothing in this
plan calls a broker, books a load, negotiates a rate or sends anything to a broker. AI reads, suggests where else to search, and weighs. Code
gathers, filters, computes, ranks, deduplicates, checks and writes. Before a document or a posting is believed, 360
checks who it really came from; before anything is written to McLeod, a person approves exactly that version.
No new pages.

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
  `updated_at`, so the history was
  filled in on or after that day.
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

### 1.6 What our own records can support, and what they cannot

Production, read-only, 2026-12-09, by the same method. No rate in dollars.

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

### 1.7 Equipment, stops, customers and dock times — what the records hold

Production, read-only, 2026-12-09. A load's date here is its first pickup, not the day the mirror first saw it.

- **M20 — the equipment facts a rule needs are not on file.** Of 244 active trailers, none has a length, a
  weight capacity, an empty weight or a door type; the trailer type is empty on 189, `reefer` on 45 and `dry_van`
  on 10. Of 219 active trucks, none has a gross weight rating, an empty weight, a sleeper flag, a transmission
  or an ownership type (company, leased, owner-operator). The columns exist (migrations 0099, 0100); nobody
  has filled them.
- **M21 — driver restrictions are not on file either.** None of 206 active drivers has a CDL restriction
  recorded. 205 have a date of birth, and none is under 21.
- **M22 — most loads have a stop that is new to us.** Of 1,774 loads picked up in 30 days, 533 (30%) have every
  stop on a McLeod location code we had seen before. Of their 3,652 stops, 804 (22%) carry no location code at
  all, and 1,319 of the 2,848 coded stops (46%) are at a location first seen in those 30 days. *Caveat:* the
  mirror's history starts 2026-03-09, so "seen before" means in nine months.
- **M23 — a customer is rarely new.** 44 of those 1,774 loads (2.5%) came from a customer first seen in the 30
  days — 37 customers. Over 90 days: 134 of 4,733 loads (2.8%), 105 customers of 387.
- **M24 — McLeod's dock times are mostly typed, not measured.** Of 1,766 stops in 30 days with an arrival and a
  departure, the arrival not equal to the appointment, 603 (34%) lasted exactly 60 minutes and 254 exactly 120;
  934 (53%) lasted a whole number of hours. So M15's "measured" stops are largely somebody's round entry, and a
  facility's real wait cannot be read from these two columns (U57).
- **M25 — the shape of a load.** 1,662 of the 1,774 (94%) have two stops; 81 (5%) have three or more. A weight
  is on 551 (31%). A second driver is on 41 (2.3%), and on 4 trucks.
- **M26 — how many trucks the records can serve right now.** Read once, 2026-12-09 at 10:13 Central, a working
  Wednesday. Of 219 active trucks: 184 had a position under 15 minutes old; 186 had a driver logged in with
  drive, shift and cycle clocks under 15 minutes old; 177 had both. 179 had a trailer paired in 360, and for 47
  of those the trailer's type is recorded. All of it together: 44 trucks, one in five. The type counted here is
  360's own trailer record on 360's own pairing; McLeod's planned trailer and its codes are DSW-P0b's, and are
  what would raise it.

### 1.8 What Build 1 stands on

Production, read-only, 2026-12-09, between 10:40 and 12:30 Central.

- **M27 — our own loads with no truck.** 49 McLeod loads were open, in status `A`, with no truck. 47 of them
  had their stops in the mirror, and on all 47 every stop had coordinates and an appointment and the load had
  its charge. The first appointment was still ahead on 26. A weight and a commodity were on 38. 21 had been in
  the mirror under a day, 19 one to three days, 9 longer. **The trailer a load needs is on none of them:**
  `loads.equipment` is the type of the trailer already assigned, so it was filled on 1 (E49).
- **M28 — every driver's duty periods are already kept.** `hos_duty_segments` held 1,779,483 periods from
  2026-04-07 to the minute of the read, in six statuses (driving, on duty, off duty, sleeper, personal
  conveyance, yard move), a median of 10 a driver a day. Of 190 drivers with a clock under a day old and a
  truck, 182 had periods in the last nine days. 76 of the last eight days' 15,916 periods carry no 360 driver.
- **M29 — rate confirmations in the mail we already read.** In the seven days 12-02 to 12-08 the seven
  dispatcher mailboxes received 200 different first-time messages whose subject says rate, load or carrier
  confirmation (336 rows: one message often reaches several mailboxes), from 22 sender domains — five of them
  sent 80%, ten 91%. 122 matched exactly one load by its numbers (85 loads, 28 customers), 77 matched none and
  1 several. Over 304 matched rows, the load appeared in the mirror **after** the message on 251: half within
  188 minutes, a quarter within 51, a quarter later than 916, one in ten later than 1,479. On 53 the load was
  there first. *Caveats:* the subject is the only test there is — no kind for a rate confirmation and no
  attachment flag are stored (E42); "appeared" is when the mirror first saw the load. The broker-mail plan's
  944 for those mailboxes' first week (§2.1) counts by its own pattern, replies and forwards included; this
  read leaves those out, and the two were not laid against each other row by row.
- **M30 — how much of the freight that mail explains.** 386 loads that were not void first appeared between
  12-03 and 12-08. 71 (18%) had a matched message with such a subject; 175 (45%) had any matched broker
  message; 383 carry the broker's own number. They came from 89 customers: the largest 17% of them, the five
  largest 55%, the twenty largest 77%. Seven of the eighteen dispatcher mailboxes are read
  (`BROKER-MAIL-WORKER-PLAN.md:184`).
- **M31 — time at a stop, from the drivers' own logs.** For delivered stops of solo drivers over 14 days: the
  time from the end of driving nearest McLeod's arrival to the start of the next driving, where that was under
  ten hours. Pickups (451): half within 69 minutes, three quarters within 122, nine in ten within 186.
  Deliveries (406): 60, 121 and 182. Such a gap was found for 675 of 799 stops in a seven-day read; 13% of the
  pickup gaps and 25% of the delivery gaps were longer than ten hours — the driver rested there. *Caveats:*
  nothing confirms the truck stood at the dock, because 360 keeps no position history (E48); McLeod's typed
  arrival was within 30 minutes of the log's on 40% of stops.
- **M32 — how long a document read takes today.** The 22 shipping-document reads on record: half within 22
  seconds, nine in ten within 86, the longest 284; a median of 29,000 tokens in and 3,200 out, two readers. In
  the one read with stage times, reading the page's letters took 56 of its seconds.
- **M33 — a customer does not tell the trailer.** Of 12,884 delivered loads first mirrored in 90 days, 12,626
  carry the assigned trailer's McLeod type (`Van` 10,484, `Reefer` 2,142). Customers whose loads ran on both
  types carry 11,750 of them, so the trailer a new load needs cannot be read from its customer's history.

### 1.9 Pickup times, and what a rate per mile favours

Production, read-only, 2026-12-10, our own loads of the last 90 days.

- **M40 — appointments are mostly windows, and one arrival in six is outside its own.** Of 4,422 pickups whose
  arrival is recorded, 761 (17%) had a single time and 3,661 a window, the middle window 8 hours long. On 3,622
  the arrival is not the appointment itself; of those, 276 were more than an hour early and 374 more than an hour
  late — 650, or 18%. *Caveats:* nothing says why — a truck that ran late and a broker who agreed to a new time
  look the same; most recorded times are typed (M24); and these are McLeod's appointments after booking, not the
  times a posting carried. It is a sign that times move, not a measure of how often a broker agrees.
- **M41 — a bare rate per mile favours the shortest loads.** 4,301 loads on orders of one loaded movement, the
  middle figure of each length set against loads of 800 miles or more. "Days" runs from first pickup arrival to
  last delivery and leaves out the wait for the next load.

| Billed miles | Loads | Line haul per loaded mile | The same with 113 empty miles added (M3) | Days |
|---|---|---|---|---|
| under 150 | 73 | 2.6 × | 1.4 × | 0.7 |
| 150 – 299 | 331 | 1.6 × | 1.2 × | 0.9 |
| 300 – 499 | 658 | 1.3 × | 1.1 × | 1.0 |
| 500 – 799 | 952 | 1.1 × | 1.0 × | 1.2 |
| 800 and more | 2,287 | 1 | 1 | 2.8 |

  So counting the empty miles closes most of the gap and not all of it. *Caveat:* the 113 miles are the fleet's
  mean in a straight line, not each load's own.
- **M42 — how many loads a rung needs, rung by rung (DSW-M0, production, read-only, 2026-12-11).** Our own loads
  of the 26 full weeks before that week, dated by first pickup, on orders of one loaded movement: 8,419. Cut as
  D-DSW72 says: a load whose customer paid the same line haul on the same pair of states three or more times
  within 45 days either side (M13's repeated amount) — 2,118 cut, 6,301 kept. The figure is the middle line haul
  per **loaded** mile of a cell (rung, key, M41's length band) in a week, and the change is how far one week's
  figure stands from the week before, by the loads in the thinner of the two weeks. Median change, then the
  three-quarter point, then how many pairs of weeks:

| Rung | Lengths | Under 5 loads | 5 – 12 | 13 – 25 | 26 – 50 | 51 and more |
|---|---|---|---|---|---|---|
| Fleet | each band | 20% · 44% · 19 | 16% · 18% · 8 | 9% · 15% · 23 | 5% · 8% · 43 | 3% · 6% · 32 |
| Fleet | all | — | — | — | — | 2% · 4% · 25 |
| Origin state | all | 16% · 28% · 608 | 11% · 20% · 230 | 4% · 9% · 58 | 4% · 8% · 17 | — |
| Origin state | each band | 15% · 28% · 1,419 | 7% · 13% · 127 | 4% · 5% · 25 | one pair | — |
| Delivery state | all | 16% · 29% · 635 | 10% · 18% · 244 | 9% · 12% · 47 | 6% · 9% · 23 | — |
| Delivery state | each band | 15% · 28% · 1,513 | 10% · 17% · 96 | 8% · 12% · 27 | two pairs | — |
| Pair of states | all | 13% · 26% · 1,287 | 4% · 14% · 28 | none | none | — |
| Pair of states, 4 weeks | all | 13% · 26% · 1,393 | 10% · 17% · 49 | 11% · 13% · 14 | one pair | — |
| Three-digit postal area, origin | all | 19% · 35% · 1,651 | 8% · 13% · 36 | none | none | — |
| Three-digit postal area, delivery | all | 19% · 37% · 1,635 | 14% · 17% · 7 | none | none | — |

  The origin state over all lengths repeats M17 (16%, 11%, 4%, 4% against 16%, 8%, 5%, 3%), so the two methods
  agree. Of the 2,093 kept loads of the last eight of those weeks, the share whose cell held 13 loads or more in
  its own week: the fleet 100% (98% in its own band); the origin state 38% (16% in its own band, 29% with
  D-DSW118's borrowing); the delivery state 38% (13%, 25%); a pair of states 0% in a week and 9% over the four
  weeks ending with it; a three-digit postal area under 1%. *What it means:* 13 loads is where the change falls
  under about a tenth on every rung that reaches it; the postal rung never reaches it, and the pair of states
  reaches it for one load in eleven only over four weeks, and is no steadier there than a state over one week;
  both were dropped for Build 1 (ruled 2026-12-11).
  *Caveats:* loaded miles only — a load's own empty miles are not held for the past, so the minimum is measured
  again on all miles once LOG-4's empty legs exist (the DSW-S0 replay); the mix of customers still moves a
  figure (M13); trailer type is not a dimension (M20, DSW-P0b).
- **M43 — split orders are 2.1% of our loaded loads, and none has a pickup and a delivery on one row.** Of 8,779
  loaded loads whose first stop fell in those 26 weeks, 188 are legs of an order of two or more loaded movements.
  Each leg carries the order's whole total (D-RATE4), and in the mirror one leg holds only the pickups and the
  other only the deliveries (270 of the 274 such legs in `load_charges` since March). So a rate per mile over
  one leg is not a load's rate, and anything that joins a load's pickup to its delivery on one row (a lane, a
  rung, LOG-4's loaded miles) drops them without saying so. M41 and M42 leave them out by counting orders of one loaded movement only.

---

## 2. What already exists, and what does not

Read from code and plans on `origin/main`, 2026-12-08 and 2026-12-09.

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
  clock older than 15 minutes as missing. Behind the clocks, every driver's duty periods since 2026-04-07
  (`hos_duty_segments`, 0109, kept 400 days; reader `readDutySegments`; M28).
- **Position.** `vehicle_positions`, from the Samsara feed.
- **Home time.** `driver_time_off` and `readLiveHomeTimes` (HT1–HT7, merged 2026-11-13); a driver's home city,
  state and postal code — the postal code on 185 of 186 drivers (`dispatch-loads/HOME-TIME-PLAN.md:378`) — without
  coordinates.
- **Unit and driver constraints.** FleetPal PM schedules and open work orders (`readUnitMaintenance`), annual
  inspections, CDL and medical-card expiry (`getComplianceOverview`), endorsements and TWIC in `certifications`.
- **Document reading.** Five profiles, and a 0735-style migration per new profile
  (`packages/shared/src/documentReadingContract.ts:231-287`). The three witnesses
  (`arithmeticWitness`, `rowWitness`, `textLayerWitness`) are the shipping-document profile's own: they check a
  BOL's rows, weights and counts. The other profiles get OCR and text-layer evidence, and a repair bill's money
  arithmetic is its own function (`packages/shared/src/repairBillArithmetic.ts`). A rate confirmation's
  arithmetic is new code.
- **The mail gateway and the mailbox list with purposes** (`apps/mail-gateway`, migration 0738): live. In
  its first week it stored 7,002 messages from 7 dispatcher mailboxes, 944 of them with a rate-confirmation
  subject (`dispatch-loads/BROKER-MAIL-WORKER-PLAN.md` §1, F1 and F12, production 2026-12-09).
- **The McLeod mirror.** Orders, movements and stops, read every 60 seconds; customer code and name, stop
  location codes, appointments, charges.

### 2.2 Does not exist

- **Any load-source code or credential.** No adapter, no table, no setting.
- **Any reader of a rate confirmation.** The page classifier files one under "other"
  (`document-reading/model/classifyPage.ts:41`).
- **Any door a rate confirmation can come through.** No mailbox attachment of a dispatcher is read, no load
  has a place for a document, and McLeod's imaging cannot be opened (E42, E43).
- **Any way to create a load in 360.** The create, edit and approve routes and the form were removed under
  D-LMR1 (`LOADS-MIRROR-PLAN.md:630-640`); there is no `loads.create` permission.
- **Any McLeod write.** No `mcleod_write_*` table, no write operation, no `/ws` write client. The API Kit
  plan's transport and write rows (T-1 – T-12, D-1 – D-13, CU-1) are not built.
- **A customers or brokers table.** 360 holds a customer's code and name from the load, nothing else; no MC
  number, no credit or hold flag. Our SQL login's grant on McLeod's `customer` is five columns
  (`tools/mcleod-agent/review/SILVICOM-GRANTS.sql:79-83`). The load does carry
  the broker's own load number, `loads.broker_ref` (0749; McLeod's `blnum`, on 13,089 of 13,134 movements of 30
  days — `BROKER-MAIL-WORKER-PLAN.md` F10). It is the reference CHK-11 needs.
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
- **Rate history.** `load_charges` holds 13,036 loads delivered since 2026-03 (M10). It is our own freight's
  price, on a mix of customers that changes; on the busy lanes about half of it is repeated-amount freight
  (M13); and lane by lane it is thin (M12). There is no benchmark of the market's rate.
- **Hazmat, tanker, TWIC.** McLeod's `orders.hazmat` is `Y` on 1 of 134,996 orders
  (`mcleod/tmsLoadIngest.ts:225-228`). **M9 — no endorsement is on file for any driver** (production,
  2026-12-08): `certifications` holds 249 medical-card and 247 CDL rows for drivers, none of kind `endorsement`
  or `twic`, no qualifier on any CDL row, and `drivers` has no endorsement column (only `cdl_class` and
  `cdl_restrictions`). 360 cannot say today which driver may haul hazmat or enter a port (D-DSW14).
  M9 read `certifications` only. The job application also records the
  endorsements an applicant declares, and has one paper slot for an endorsement, hazmat's
  (`application_intakes.endorsements`, 0376; 0534). Neither is a certification, and nothing copies them at
  hire (E51).
- **Hours for a trip longer than a shift.** 360 holds four "time left" numbers per driver, as Samsara sends
  them (`driver_hos_clocks`, 0450: drive, shift, cycle, break), and the duty periods behind them (M28) — but
  nothing reads the two together, so nothing knows the hours that come back at midnight; and Samsara's own
  figure for tomorrow arrives with every poll and is thrown away (E48). The one function that walks a multi-day
  trip is the fuel planner's
  (`packages/shared/src/smartFueling/solver.ts:191-212`): it charges driving time only — no time at a dock, no
  clock running while the truck waits — and restores the cycle only by a 34-hour restart.
  `combineTeamLegalDriveMs` adds two drivers' remaining time, which is right for neither driver's own 14-hour
  window. None of them can say "the hours reach the delivery" (D-DSW67).
- **Weight, length and who owns the truck.** Empty for every unit (M20). **Trailer type** is empty on 189 of
  244 trailers, so RES-2 answers unknown for three trucks in four until DSW-P0b.
- **Time at a dock.** Mostly typed in McLeod (M24). The drivers' logs give a figure per kind of stop (M31).
- **The trailer a load needs.** Not on record for a load with no trailer yet (M27), and not derivable from
  the customer (M33). Where it can be read from is U65.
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
  No model runs on either side of that hand-off today — the tire playbooks are code rules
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
  summary and reason, and the inputs of its actions, are (`turn/runTurn.ts:235`).
- **E9 — `validateFinal`** (`turn/runTurn.ts`) checks that every fact the model cited was read in this turn. It
  does not test that the fact supports the sentence it is cited for.
- **E10 — how an AI unit is tested today.** A single-question worker: `EvalWorker`
  (`modules/ads/workers/evalKit.ts:20-43`) — fixtures of two kinds, a real model answer and a "planted" wrong one
  that the worker's own code check must refuse, with a judge and a recorded baseline. A playbook's worker:
  replay — an anonymised corpus, labels, recorded turns and a baseline. Both are required by
  `lint:agent-fixtures` (`.github/workflows/ci.yml:371`). That gate checks the baseline exists under the current
  prompt; it does not read whether the baseline cleared its bar (`scripts/check-agent-fixtures.mjs`).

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
- **E22 — a model reads a fact's text as it was written.** A read tool returns each fact's `text`
  (`turn/runTurn.ts:157-160`). Putting outside words in a marked data block is a convention of each playbook
  (`packages/shared/src/ops/playbooks/repairsSignals.ts:71-75`), not something the harness enforces.
- **E23 — the worker's own closing words reach a person's screen.** `summary` and `reason` are free text of up
  to 400 characters (`packages/shared/src/ops/worker.ts:103-108`) shown on the desk timeline
  (`packages/shared/src/ops/runTimeline.ts:43-47`). The frame that strips digits and links covers a message
  field only (`turn/harness.ts:104-109`).
- **E24 — the switch is read inside a run** (`turn/harness.ts:115-116`). Work that happens before a run exists —
  a search, a reader call, a scheduled market job — is not stopped by setting a playbook to off unless it reads
  the switch itself.

### 2.5 What the platform around the engine runs today

Read from code and plans on `origin/main`, 2026-12-09. These decide where this work can run and what it may cost.

- **E25 — a job started from a request runs inside that request, once.** Production runs
  `JOB_EXECUTION_MODE` at its default, `inprocess` (`apps/api/src/envScheduling.ts:41`; nothing under
  `infra/server` sets it): `dispatchJob` calls the handler in the calling process with one attempt
  (`queue/dispatch.ts:62-78`). The api containers run no lane (D-PH6), so a search started by a click would run
  in an api container.
- **E26 — a queued job is drained slowly.** The general lane's drain takes jobs of a fixed list of kinds, one
  row per pass, every two minutes (`queue/inprocessDrain.ts:41-46`, `:94`, `:126-129`): thirty an hour at most.
- **E27 — the runner is one walker.** It takes due runs oldest first with no priority
  (`0691_ops_engine.sql:383-387`), one after another (`modules/ops/scheduler.ts:131`), and takes its first tick
  six minutes after a restart (`:43`). A conversation may hold it for 120 seconds (E5).
- **E28 — purging and partitions.** The retention runner deletes at most 30 batches of 1,000 rows per table per
  daily run (`modules/org/dataRetention.ts:22`, `:31`). Partitions are by month only
  (`scripts/lib/partitions.mjs:24`). A new table must declare its growth, retention and rows a day, or
  `lint:table-lifecycle` refuses it (`scripts/check-table-lifecycle.mjs`).
- **E29 — the database and the budget it lives in.** 4,784 MB on Small compute; point-in-time recovery is off
  and a restore can lose up to 24 hours; the platform's whole run cost is to stay at or under $250 a month; 6 GB
  is the trigger for the next size (+$45 a month), and "evidence written in-app that no vendor can re-send" is
  the owner's trigger for buying point-in-time recovery (+$100 a month)
  (`PLATFORM-HARDENING-PROGRAM-PLAN.md:32`, `:35`, `:58`, `:203-204`).
- **E30 — the engine can hold a run only on a stale Samsara feed.** A playbook fact's source must be one of
  the Samsara feeds (`packages/shared/src/ops/playbookContract.ts:29`, `:214`); a stale McLeod mirror or a load
  source that stopped answering is not something its freshness breaker knows.
- **E31 — two outside calls have no time limit today.** The truck-route call retries but sets no timeout
  (`apps/api/src/lib/here.ts:40-46`), and the shared model client is built with its library's defaults
  (`lib/anthropic.ts:10`).
- **E32 — the model budget is one pool, checked before a turn** (`turn/runTurn.ts:109-113`). The workers'
  model costs $4 and $20 per million tokens in and out (`packages/shared/src/ops/worker.ts:268-281`). A two-page
  document read costs about $0.08 – 0.15, and a process that reads documents holds about 1.2 GB
  (`document-reading/TWO-CLICK-READER-PLAN.md:337`, `:376`).
- **E33 — office hours are not `operating_hours`.** That column is when the trucks run, which for this fleet is
  around the clock. Office hours are `OFFICE_HOURS`, Monday to Friday 07:00 – 18:00
  (`packages/shared/src/cardStatusUrgency.ts:14-25`). No holiday is modelled.
- **E34 — staging leaves from a different address than production** (D-AWS4: one address per server), and runs
  no scheduled work (E21). A key or a firewall rule bound to production's address cannot be tried from staging.
- **E35 — the server's memory.** Production is one `t4g.large`, 8 GB. Container limits: api 2 GB each of two,
  the general worker 2 GB, the egress worker 1 GB, web 768 MB, console 512 MB, the proxy 256 MB
  (`platform-hardening-log/2026-11-29-ph-06b-swap-and-memory-limits.md`, `2026-11-29-ph-10-retry.md`): 8.5 GB
  of limits, with 2 GB of swap behind them. Measured from the server's own memory metric, 2026-12-01 to
  2026-12-08: 48 – 49% used on average each day; the daily peak between 55% and 62%, and 75% on 2026-12-02, the
  day the general worker was restarting on memory.

### 2.6 What the code answers about Build 1

Read on `be239de54`, 2026-12-09. Each of these was an unknown of §7 until that day.

- **E36 — how a worker is listed.** One list, `opsPlaybooks` (`apps/api/src/orchestration/opsRegistry.ts:32-56`),
  feeds the runner, the escalation ladder, the settings routes and the briefings — "one list, so a playbook has
  settings exactly when it has runs" (`:103-116`). An entry is a contract with `gather`, `resolved` and `plan`;
  a model worker is optional, and four of the five listed have none: "the code rule alone"
  (`modules/ops/runtime.ts:76`). The settings routes answer 404 for a key that is not on the list
  (`modules/ops/routes.ts:270-274`). The settings table takes any well-formed key, and no row means Shadow
  (0691:10, :50).
- **E37 — the switches can be read outside the runner, and one worker already does.** `readSwitches` takes any
  key and returns the company's rows with the global switch (`modules/ops/store.ts:325-348`). The repairs
  detector reads a key that is declared and not listed, and decides with the same pure rule the runner uses,
  `effectiveMode` (`orchestration/playbooks/repairs/detector.ts:108-116`); since nothing can save a mode for
  such a key, it reads Shadow and can never be raised to act: "the detector ships off" (`:8-17`).
- **E38 — the outbox belongs to a run.** An action row needs a run and a key of the form `run:<run>:<step>:<n>`
  (0691:151-170); `callExecutor` marks the row sent before it calls. An executor can be called with no run —
  one caller does (`orchestration/driverStopCases.ts:45`) — and then no outbox row exists. Approval on the
  record's own page is built: `record_approval`, proven by the executor at the moment of the write — an
  approver present, the version not stale, the permission still held
  (`modules/fleetpal/write/approval.ts:52-77`).
- **E39 — the desk has no word for dispatch.** A follow-up case's categories, subjects and sources name no
  load, order or document (`packages/shared/src/followUpRules.ts:25-55`). A listed key with no runs shows
  zeros and "Not counted" on the Automations page; the pilot list applies only where a run has a vehicle.
- **E40 — where a table may live.** Every table has one owning module (`docs/ARCHITECTURE.md` D-ARC3).
  `dispatch` is carved under `loads` and owns none; `loads` owns the loads, stops, events, charges and
  dispatches. The owner's freeze is on new modules: "no new module until Phase 2 is done; features inside
  existing modules continue" (`PLATFORM-HARDENING-PROGRAM-PLAN.md:278`). D-ORC53's sentence about a second
  state store closes its reasons for not using a hosted agent, whose session would hold the state. Four
  workers keep their working state in tables of their own, linked to a run by its id: repair bills (0743),
  tires (0729), idle texts (0677), broker mail (0751). A new table needs a manifest entry with its lifecycle
  and the reason, a rows-a-day budget if it grows with time, its writers pinned and the schema snapshot
  regenerated (`lint:table-lifecycle`, `lint:table-writers`, `lint:schema-snapshot`).
- **E41 — the product inventory** asks for a D-S360 decision before a plan starts (`docs/SILVICOM-360.md:145`);
  the newest was D-S360-9.
- **E42 — what the mail reader reads.** A fixed list of nine kinds of request, with a test that fails on a
  tenth (`apps/mail-gateway/src/graphCalls.ts:39-43`). Per message: sender, recipients, times, subject — no
  headers and no attachment flag (`:36-37`). A message's kind is one of load, system, auto-reply, offer and
  other; none is a rate confirmation. An attachment is fetched only from a mailbox read for repair
  bills; code and database both refuse a dispatcher's (`:134`; 0738:376-380). A mailbox carries purposes from
  one list, `broker_mail` and `repair_bills`, and "a later feature adds a word here, never a second list"
  (`packages/shared/src/brokerMailContract.ts:107-112`). The one ruled exception for a dispatcher's
  attachment — a revised rate confirmation for an open lumper case, fetched only for a message the database
  named after four tests (D-BMW6) — is not built. Envelopes are kept 14 days and text 7. In production the
  reader signs in with a registration whose Microsoft consent covers every company mailbox; what limits it is
  the owner's approved list, seven dispatcher mailboxes, until IT applies the mailbox scope — nobody with that
  role is available before about 2026-12-28 (`BROKER-MAIL-READER-PLAN.md` D-BMR16, :246-281).
- **E43 — no other door exists.** No table or route files a document on a load. The reader's upload route is
  open to the hazmat section only (`document-reading/routes/documents.ts:66-68`). The lumper case's upload
  stores a file nobody reads, and holds none (0 files on 123 open cases). McLeod's imaging is not readable:
  the grant was never run (`tools/mcleod-agent/review/SILVICOM-GRANTS.sql:195`).
- **E44 — what a new reading profile is made of.** A page class (the shared list, the check of 0449, the
  classifier's prompt version); the profile's word in the check of 0735; a prompt; a gate, without which the
  job handler does not compile (`queue/handlers/documentRead.ts:47-54`); and an evidence entry, without which
  the types do not (`evidence/index.ts:16-30`). Two readers and the printed-on-the-page check are generic
  (`models.ts:20-26`, `evidence/positionalEvidence.ts`). Bytes the server already holds start a read through
  `intakeStoredBytes`; the read runs in the process that asked for it. Before a page is drawn: 25 MB, ten
  pages counted first, an encrypted file refused (`documentReadingContract.ts:187`, `pages/pdf.ts:99`). The
  PDF itself never goes to a model.
- **E45 — how a PDF is opened.** One call for the whole API, pdf.js 6.2.108, with system fonts off
  (`apps/api/src/lib/pdfRaster.ts:49-58`). Evaluation and XFA forms are left at the library's defaults.
- **E46 — coordinates without a geocoder.** Every McLeod stop arrives with McLeod's own coordinates (46,384
  of 46,384 measured in 2026, 0267). City centres for the whole country are in `overture_localities` (0739),
  open data, read by nothing but its loader. A driver's home is an address with no coordinates. HERE's
  geocodes may not be kept past 30 days or given to a model (`REPAIR-SEARCH-RESEARCH-2026-11-30.md:35-36`),
  yet `geocode_cache` holds HERE's answers from the fuel-price ingests with no end date (2,344 rows from HERE
  and Nominatim, 2026-12-09; O13); the Census geocoder takes street addresses only. The route request always asks for the drawn line
  (`packages/shared/src/smartFueling/hereRoute.ts:45`), and its cache is keyed on exact coordinates for 24
  hours (`modules/routing/routeGeometry.ts:22-47`).
- **E47 — the loads mirror has no heartbeat.** The connector reads McLeod every 60 seconds and posts only the
  movements that changed (`tools/mcleod-agent/agent.mjs:875-899`), so a quiet McLeod and a stopped connector
  look the same from 360. `org_integrations.last_synced_at` moves when anything was posted. The roster has a
  checkpoint after every read, changed or not (D-MR2); the loads feed has none, and nothing in 360 declares
  the mirror stale.
- **E48 — hours and positions, exactly.** The clocks table is four numbers a driver, overwritten every five
  minutes. Samsara's answer also carries `cycleTomorrowDurationMs` and `cycleStartedAtTime` (its API
  reference, read 2026-12-09), which the collector does not map (`packages/shared/src/hos.ts:428-458`). Its
  daily-logs call gives each day's on-duty time in the driver's own time zone; 360 does not call it. The
  board reads the first driver's clocks only (`livemap/dispatchBoard.ts:227`). Positions are one row a truck,
  with no history, by the owner's ruling of 2026-09-15 (0341); Samsara keeps the trail and serves it on
  request. `returnToDutyBlocked` answers for one driver; the fleet-wide pieces behind it exist
  (`medstopViolationsByDriver`, the overview's `return_to_duty_required`, the pure `returnToDutyCause`).
- **E49 — an uncovered load, and whose truck.** McLeod's `A` is mirrored as `pending_approval`, and one shared
  rule calls it uncovered when it lacks a driver or a truck (`packages/shared/src/loadBoard.ts:72-104`). The
  server counts them and no function lists them (`loads/truckLoadPlanReads.ts:84-97`). `loads.equipment` is the type of the trailer already assigned, and McLeod's own
  equipment field on an order is filled on 5 orders in 2026 (`tools/mcleod-agent/queries.mjs:1070-1072`). A
  dispatcher's trucks are derived through two confirmed links (`mcleod/dispatchLinks.ts:27-64`) and filtered
  in the browser; no server function returns them.
- **E50 — the staging server** was one `t4g.medium`, 4 GB, until 2026-12-09. Over the eight days to
  2026-12-08 it used 57 – 63% on average and 70 – 76% at each day's peak: about 1 GB free at the worst hour.
  On the owner's ruling it was changed that day to `t4g.large`, 8 GB — production's size — and came back
  serving the same commit and schema. Its use at the new size is not measured yet.
- **E51 — endorsements an applicant declared** stay on the application (`application_intakes.endorsements`,
  0376:115-120): a declaration has no start date, and nothing copies it to `certifications` at hire. The one
  endorsement paper an applicant can file is hazmat's.

---

## 3. Rulings this plan changes

### 3.1 Rulings the owner's 2026-12-08 ruling reverses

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
- **The dispatcher's mailbox** is governed by the broker-mail worker plan since the owner's re-ruling of
  2026-12-09 (`dispatch-loads/BROKER-MAIL-WORKER-PLAN.md` §3): a worker may read an e-mail's text; 360 never
  sends a reply (D-BMW10); the only attachment that worker stores is a revised rate confirmation for an open
  lumper case (D-BMW6). Reading rate confirmations there for `load_booking` needed its own
  purpose and its own attachment rule: D-DSW97 designs them, and the owner ruled them on 2026-12-09 (Q-DSW2,
  X-13).
- **D-MK2's "never SQL"** and every lock of D-MK6 – D-MK14, D-MK34 – D-MK37. Two of them do not survive
  this plan untouched: D-MK2 is also a closed list of what 360 writes, which D-DSW5 widens (X-7); and several of
  the locks are written for the office machine's agent, which D-DSW15 leaves out (X-8).
- **D-ORC57** — no new pages.


### 3.2 Rulings this plan touches without replacing them yet

Nothing is edited in the other documents by this plan's own PRs (the rule above). Each row is closed by the step
or the question named.

| # | Ruling, and where | What this plan does to it | Closed by |
|---|---|---|---|
| X-7 | D-MK2's closed list of what 360 writes (`MCLEOD-API-KIT-PLAN-V2.md:35`) | D-DSW5 adds two operations | appended with X-1 at DSW-B6 |
| X-8 | D-MK10, D-MK13, D-MK14, D-MK35, D-MK37, D-MK38 — each written for the agent on the office machine (`V2:43-71`) | D-DSW15 sends from AWS and leaves that agent alone | rewritten with X-6, after U24 |
| X-9 | D-MK36 and `V2:134`: Alex Lockwood's written OK is a hard stop on every write | Q-DSW10's recommendation would end that | Q-DSW10; if ruled so, D-MK36 gets a replacement |
| X-10 | D-RATE6, D-RATE7: load rates are withheld by the server from everyone without `dispatch.load_rates` (`LOAD-RATES-PLAN.md:145-157`) | RES-12, LOG-5, MKT-10 and MKT-9 would show or feed figures from our paid rates to dispatchers and to a model | Q-DSW16 |
| X-11 | D-ORC53: no second state store beside the runs table (`OPERATIONS-ORCHESTRATOR-PLAN.md:164`, `:958`); Q-PH8: no new module before phase 2; `dispatch` owns no tables | Neither is changed (E40): the tables are `loads`' (D-DSW95), and the flow record is a working record of the kind four workers keep. What is put to the coordinator is how a flow gets a saved mode and carries an act from Build 2 (D-DSW96) | Q-DSW17 |
| X-12 | D-ORC50: the Automations page is the admin's alone | a dispatch manager's settings cannot live on it | Q-DSW14 |
| X-13 | The mail gateway reads a mailbox only for a listed purpose (`REPAIR-WORKER-PLAN.md` D-RW22); each address is approved by the owner (D-BMR16's list); a dispatcher's attachment is never read but a revised rate confirmation for an open lumper case (D-BMR4 as re-ruled 2026-12-09; D-BMW6) | D-DSW97 adds a third purpose, and widens that one exception to a first-time rate confirmation | ruled by the owner, 2026-12-09 (Q-DSW2); the mail plans' own text is theirs to bring in line (O10) |
| X-14 | `docs/SILVICOM-360.md:145-146`: a feature not in the inventory needs a product decision before its plan starts | load sourcing, truck planning and creating orders were not in the inventory | recorded there as D-S360-10, 2026-12-09, from the owner's words at the top of this file |
| X-15 | The return-to-duty gate "moved to Dispatch" when 360's assign door was removed (`mcleod/LOADS-MIRROR-PLAN.md:637-638`) | ACT-6 assigns again, so the gate is a rule of LOG-3 | LOG-3; U42 |
| X-16 | "No action in the `approve` class runs without a person, ever" (`OPERATIONS-ORCHESTRATOR-PLAN.md:953`); D-AIN7's ladder | stage 3 | named in §14's table |
| X-17 | D-ORC59 with D-ORC111, D-ORC118, D-ORC120 | D-DSW12 defers to that bar as it stands on the day; it is a judge's bar, and does not fit a flow that ranks by code; it has no outcome label for a load search | Q-DSW19 |
| X-18 | "Irreversible external writes require `second_approver`"; money defaults to a second approver (`AI-NATIVE-PLATFORM-PLAN.md:252-253`, `:267`) | D-DSW3 asks for one recorded approval on an irreversible write that may carry a rate | Q-DSW23 |
| X-19 | Standard model processing was ruled for "the carrier's own operating data" (Q-AI9); return-to-duty is never exposed to an assistant (D-AI7) | a rate confirmation is a third party's document — broker staff names and phones, often the driver's name and cell, a signature, the agreed rate | ruled 2026-12-09 for rate confirmations in Shadow (Q-DSW24); D-DSW58 |
| X-20 | The broker-mail worker stores no attachment but a revised rate confirmation for an open lumper case, and keeps text 7 days (D-BMW6, D-BMW8) | flow B must keep the rate confirmation behind every draft a person acted on, as evidence | Q-DSW2, ruled 2026-12-09; D-DSW56 |
| X-21 | D-BMW9: load offers in a dispatcher's mail are kept as a kind only and not queued (`BROKER-MAIL-WORKER-PLAN.md:155`) | RES-29 reads such a message as a load (D-DSW114), on the owner's direction of 2026-12-10 | that plan's own change, proposed as D-BMW23 in pull request 3273 and not merged on 2026-12-10 (O3) |
| X-22 | D-S360-10: "a model reads documents and may later reorder what code already passed" | JDG-3 also suggests searches, inside bounds code sets (D-DSW113) | the owner's direction of 2026-12-10; the inventory's wording is his to widen |

### 3.3 Two plans, one thing — who owns it

| # | The thing | Also planned in | Owner |
|---|---|---|---|
| O1 | Reading a rate-confirmation PDF | the lumper plan; the broker-mail worker plan (D-BMW6) | one profile in document reading, built by whichever step lands first and reused |
| O2 | Matching a broker's number to a load | the broker-mail worker plan (D-BMW3) | the broker-mail door; DSW-B2 reuses it |
| O3 | Load offers that arrive by e-mail (1,401 in 7 days, that plan's F6) | the broker-mail worker plan: D-BMW9 today, and in its open pull request 3273 an offer reader (BM-W5) that writes each offer to `mail_offers` (D-BMW23, step BMW-23) | **read once, by the broker-mail plan**; RES-29 is that reader seen from here, and this plan reads its records as one more source (DSW-S8). Two things flow A needs from it: what the message says of its times, and the terms LOG-18 found in it, since the text itself is not kept |
| O4 | The board's free time; trailer type; finding a truck for an uncovered load | the dispatch board plan (Q-DB4, its uncovered-load step); the McLeod field-gap plan (D-FG12) | those plans; this one waits |
| O5 | Trip cost, and rate per mile | `TRUCK-DRIVER-PNL-PLAN.md`; D-RATE5 | those definitions; MKT-1 uses them, and LOG-5's order follows D-DSW69 |
| O6 | The McLeod write pipeline and its transport | the API Kit plan | that plan; this one adds two operations |
| O7 | The engine findings of §5.9, and where the three flows are listed | the orchestrator plan, which has no entry yet | its coordinator |
| O8 | The weekly brief (MKT-9) | the briefings of the insights module | that module sends it |
| O9 | Home-time thresholds | `home_time_settings` (D-HT12) | that table |
| O10 | The door that names one message for an attachment fetch | the broker-mail worker plan (D-BMW6, its step BMW-6, not built) | built once, by whichever of BMW-6 and DSW-B0 lands first; the other adds its purpose and its tests |
| O11 | A checkpoint for the loads feed after every read, as the roster has | nobody yet; the connector is the McLeod mirror's | the mirror's; CHK-6 reads it once it exists (D-DSW100) |
| O12 | Samsara's two cycle fields stored beside the four clocks | the samsara module owns `driver_hos_clocks` | made in that module by DSW-S2a: the columns in one merge, the collector's write in the next (`lint:migration-ordering`) |
| O13 | HERE geocodes kept without an end date in `geocode_cache` by the price ingests (E46) | those ingests | theirs; this plan stores no HERE geocode (D-DSW99) |

---

## 4. Decisions

- **D-DSW1. One pipeline, the orchestrator's switches, and the engine's conversation only where a judge sits.**
  The three flows — `load_search`, `load_booking`, `truck_planning` — run as a pipeline in the dispatch lane
  (D-DSW73): signals, research, logic and checks are code, and their state is the flow record (D-DSW19) and the
  draft. Each step reads the orchestrator's switches for its flow before it acts (D-DSW64), by the function and
  the rule the runner itself uses (E37), so the global switch and the runbook stop these flows as they stop
  every worker (§16.1). In Build 1 the engine's runner is asked for nothing; flow A's judges are single calls made by the job (D-DSW115). Later it is asked for flow C's
  judge's conversation, which no flow waits for (D-DSW89), and — if Q-DSW17 is ruled that way — to carry an act. Why: the runner carries one conversation about one vehicle, one run after another (E3,
  E27). Booking a load has no conversation at all; carried whole as a run it needed the engine to learn a
  document as a subject, an approval that wakes a run, a second action fed by the first, and a second runner
  beside ranking — four changes to the engine that serve nothing else. This was put to the owner on 2026-12-09
  and written in at his word. In Build 1 the keys are declared and not listed, which holds every flow in
  Shadow (D-DSW96); how a flow gets a switch a person can turn, and what carries its acts, is settled before
  Build 2 (Q-DSW17). What the engine still owes is §5.9.

- **D-DSW2. The booking is captured first.** `load_booking` shows drafts to dispatchers before `load_search`
  shows a proposal (DSW-S5's gate), because M4 and M5 say McLeod does not know a truck is booked until late, and
  a proposal for a booked truck is the failure a dispatcher forgives least. What makes a truck "booked" before
  McLeod has the order is a person's word on a draft or on a proposal, never the draft alone (D-DSW29).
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
  posting's or an offer's free text and, once a judge is used, may add searches inside the bounds code sets (D-DSW113) and
  reorder the loads and the truck that code chose (D-DSW89). Code owns everything that has
  a right answer: hours-of-service arithmetic, equipment and endorsement fit, weight, appointment feasibility,
  distances, sums, duplicates, and every figure a person sees (the rule D-ORC52 and D-ORC70 set for a
  worker's message, applied here to every figure on a screen: slots filled by code, never text the model wrote).
- **D-DSW7. Outside text is data.** A rate confirmation and a load posting are untrusted text. They are read by a
  reader that holds no write tool (D-AIN8), and what leaves that reader is a typed record, never prose.
- **D-DSW8. The checker** (§6) runs before anything is shown or written. A proposal or a draft that fails a check
  is not shown as a proposal; it is shown, where a person must act, as "could not finish" with the check that said no.
- **D-DSW9. Load sources: an API we are licensed to call, or mail we are allowed to read. Never a portal robot.**
  DAT's terms name "bot, AI agent, spider, a browser extension" as prohibited automated access (research doc §2;
  dat.com terms, read 2026-12-08). Credentials belong to each company; results stay inside that company; postings are kept days, not months (what was shown to a person is kept as D-DSW56 says, where the licence allows); searches are started by an event (a truck coming free, a dispatcher opening a
  truck), not by a timer, until each source's own limits are known in writing (U14).
- **D-DSW10. Licensed map content never reaches the model.** HERE's licence forbids it
  (`REPAIR-WORKER-PLAN.md:238`). A judge, where one is used, sees only 360's own estimate (`boardMiles`); code
  orders on the routed figures, fills them into the slots a person reads, and the hard rules use them.
- **D-DSW11. No new pages** (D-ORC57). Search results show on the truck's row and drawer of the Dispatch board.
  A draft waiting for approval shows where loads already live (Q-DSW5). What a worker could not finish is a
  Follow-ups desk row and the bell.
- **D-DSW12. Built switched off; Shadow before on; correctness shown offline first.** Each worker's answer key
  is McLeod's own record of what the dispatcher did (§5). The orchestrator's bar before `on` holds as that plan
  states it on the day (D-ORC59, D-ORC111, D-ORC118, D-ORC120 and the kill-switch drill of D-ORC77); none of its
  numbers is restated here. That bar is a judge's. A flow that ranks by code
  has this plan's own bar (D-DSW90); what the outcome label is for a load search is Q-DSW19.
- **D-DSW13. Nothing here contacts a broker.** No call, no e-mail, no offer, no book-now through an API. The
  owner set calls aside "not now"; offers and book-now are the same act by another channel and wait with it.
- **D-DSW14. A rule with no data behind it fails closed.** Where 360 does not hold the fact a hard rule needs,
  the rule answers "no", never "unknown, so allowed". Today that is every hazmat, tanker and TWIC load (M9):
  `load_search` does not show one, and `load_booking` marks such a draft for the dispatcher instead of proposing a
  driver, until endorsements are on the drivers' files (Q-DSW9).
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
  5) is named research units read again, then the same pure rule (D-DSW22, D-DSW40).
- **D-DSW17. Smaller units do not mean more AI.** A chain of AI steps multiplies their errors: five steps that
  are each right 95 times in 100 are right together 77 times in 100. So where AI was added on 2026-12-10
  (D-DSW110) it stands beside the code and not in line with it: take any judge away and the flow still finishes.
  AI sits in seven units of the three flows — three readers (RES-9, RES-10, RES-29) and four judges (JDG-1 –
  JDG-4) — and every other unit is code with one right answer. A reader asks one question of one
  piece of outside text through one forced tool call, and its own code check drops whatever is not found in that
  text. A judge chooses among things that code prepared and names them by id; it never writes a load's
  field, a figure or a place. Three more model calls exist and are counted here so that nobody
  finds them later: the weekly brief (MKT-9) and the learning coach (MKT-14), which sit outside every flow and make
  nine AI units in all; and document reading's page classifier, which flow B needs to learn the class "rate
  confirmation" — a model call in the flow, though not a new unit. Model calls per flow: A — at most one for the
  searches, one reader call per outside posting still standing (an offer in mail is read once, as it arrives), one for the pros and cons and one for the
  order; B — the classifier and two reads; C — one conversation once its judge is used. On our own open loads flow A reads no outside text.
- **D-DSW18. "Unknown" is an answer, and the flow stops on it.** Every research output is a value or
  `{ unknownWhy }`, the shape the repair research already uses (`packages/shared/src/ops/playbooks/repairsTools.ts`,
  D-RW12). A rule that needs an unknown fact answers no (D-DSW14). A flow whose required unit answered unknown
  does not guess and does not skip the unit: it shows nothing, or hands the case to a person with the unit and
  the reason named (§5.7).
- **D-DSW19. The flow record is the trace.** The engine records the ids of facts a model read, not their text
  (E8). So each flow keeps its own append-only record: one row per unit run — the unit, its version, its
  input or the ids of the stored rows it read (D-DSW46), its output, when, and how long it took. Any proposal or draft can be opened and read back unit by
  unit; replay re-runs any one unit on a stored input; and time per unit is measured there (U25). Its tables are D-DSW75's, row level security on, and days of retention for anything that holds a
  posting (D-DSW9). They are tables of `loads` (D-DSW95).
- **D-DSW20. Units are chained by record, never inside a run** (E3). The job runs every layer as code and
  writes the flow record (D-DSW27). A judge's conversation, where one is used, reads projections of that
  record (E2). Booking hands its draft to truck planning the way tires hand a case to
  repairs: a pure shared contract, and the next flow's detector reading the record. No unit asks a model twice,
  and no run starts a run.
- **D-DSW21. The first search is computed; a strategist may add to it.** LOG-1 builds the base search from
  the truck's free place and time, the hours, the trailer and the driver's booked time off, and it always runs. The
  strategist (JDG-3, D-DSW113) was to wait for a number from Shadow; the owner asked for it on 2026-12-10, so it is
  built beside LOG-1 and unused first, and that number is what switches it on: the share of turns in which the load
  the dispatcher really booked lay outside what LOG-1 searched and inside what the strategist would have.
- **D-DSW22. A check is independent by its inputs, and the plan says so.** Layer 5 reads the facts again at
  check time and runs the rules again. That catches a stale input, a posting that changed and a judge that
  altered the list. It does not catch a mistake inside a rule, because it is the same rule; the rule's own
  tests and the replay against what was really hauled are what catch that (§5.8). A second model reading the
  same thing is used in one place only, the rate confirmation.

- **D-DSW23 – D-DSW26** are the settings decisions and stand in §16.4.

**How the flows run, and what they do when something fails.**

- **D-DSW27. The flow is a worker job, not an engine tick** (E14), in the dispatch lane (D-DSW73). Every layer
  runs in a job that writes the flow record. Flow A's judges are calls the job makes (D-DSW115). Where flow C's judge is used, the job opens one engine run for it when the
  record is ready and marks it due; that run's `gather` reads the record and returns a projection small enough
  for E18, and its answer comes back to the job (D-DSW89).

- **D-DSW28. What Shadow means for these flows** (E11). In Shadow the job still writes the would-be list or the
  would-be draft to the flow record, and the comparison with what the dispatcher did reads it there. No draft
  and no list exists for a person. So flow A's Shadow does not wait for flow B; showing proposals (DSW-S5) does.
- **D-DSW29. A draft books a truck only when a person says so.** A rate confirmation names a load, not always a
  truck (U40). The truck counts as booked for RES-7 when a person has set or confirmed it on the draft, or has
  marked a proposal booked. Flow C's proposal marks nothing and withdraws nothing. How long a "booked"
  mark holds before a rate confirmation arrives is not measured — nothing records a booking before its
  document — and is set from Build 2's own marks (§17).
- **D-DSW30. What runs at approval.** CHK-9, CHK-10, CHK-11, CHK-13 and CHK-15, on the version being
  approved, before ACT-5; CHK-4 and CHK-6 before ACT-6, because only the assignment needs the truck's and the
  driver's facts (D-DSW81). D-DSW5 demands the duplicate look-up there. A
  marked field blocks approval when McLeod requires that field (U2); until U2 is answered, every marked field
  blocks.
- **D-DSW31. One write per approved version, sent at once (D-DSW74).** The pipeline's key is the draft
  and its version, unique in the database. The write is attempted once, at approval; if it cannot be sent then,
  the approval lapses and the person is told — nothing is sent later. An unknown outcome locks the draft
  (D-MK10). An order created whose assignment was refused or unknown becomes "created, not assigned", with a
  desk row; 360 sends no second assignment (U47).
- **D-DSW32. An order already in McLeod closes the draft with a link, not a desk row**, matched by customer and
  the broker's own number (`loads.broker_ref`). The same document arriving twice is read once, by its file's
  hash, and makes one draft: a draft is keyed by customer and the broker's own number (D-DSW54). A draft not approved by its first pickup time closes. A revised rate confirmation for an existing
  order is the lumper and broker-mail plans' (O1).
- **D-DSW33. No source is read on a timer.** A shown proposal carries the time of its last check and is checked
  again when a dispatcher opens the drawer, at most once per freshness window. SIG-6 keeps only "the truck got
  a next load". This is D-DSW9 applied to SIG-6, CHK-5 and MKT-2.
- **D-DSW34. Searches are counted, per source, per company, per day, in code** (M19). SIG-1 starts one search plan per
  truck turn — LOG-1's search and any the strategist adds, each counted — and only in office hours until U19 says who works nights and weekends; SIG-2 is on demand; at the
  budget SIG-1 stops first. Each budget is the number in that source's written terms (U14 – U17), never ours.
- **D-DSW35. Cheap rules before the AI reader; research before the logic that reads it.** §5.7's drawings
  follow it.
- **D-DSW36. The posting reader's empty answer is an answer.** Unknown means the read failed, and that posting
  is dropped. Because a missed hazmat, tanker or TWIC mention would pass a load D-DSW14 forbids, the reader has
  a miss bar on planted postings before anything is shown (Q-DSW19). What remains is stated in §6: the
  dispatcher's call and the rate confirmation are the second and third time the requirement is read.
- **D-DSW37. Broker rules and company rules are logic, so they are checked twice.** LOG-3 applies the broker's
  authority, the company's block list and the company's spare-hours rule before anything is ranked; CHK-4 runs
  them again. A load removed after judging leaves the list shorter; nothing is added in its place.
- **D-DSW38. A truck is not committed twice.** LOG-3 and CHK-4 refuse a truck that holds another load or a
  person-confirmed draft overlapping the window.
- **D-DSW39. A reason is assembled by code.** The judge returns the loads in order and, for each, the ids of the
  facts behind its choice; the sentence a person reads is built from those facts in slots (E17).
- **D-DSW40. A check is not pure, and runs twice.** It is named research units read again, then the pure rule.
  It runs at the end of the job, where its result is recorded per check, and again in the executor before the
  action. In Shadow only the first runs.
- **D-DSW41. One owner for each market figure.** §15.2's units write; RES-12 and RES-23 read for
  one load. MKT-1 keeps repeated-amount freight apart (M13) and uses D-RATE5's definition of rate per mile. The
  ladder is what was measured: pair of states, state, fleet. A rung is used when it has about 13 loads in its
  window (M17); DSW-M0 confirms the number per rung before DSW-M1 is built on it.
- **D-DSW42. An override and a posture rank; they never remove.** Only a hard fact removes (§13). Market
  posture is not designed and is not built before MKT-12's first month.
- **D-DSW43. A unit that joins a live worker runs unused first.** It writes its result to the flow record with
  "used" off, so its effect can be read before it changes a proposal; an admin switches it to used. A new read
  tool for a judge is a new prompt version and meets the orchestrator's bar again.
- **D-DSW44. No real posting and no real rate in this repository.** It is public, and a source's licence may
  forbid passing its data on (U37). The posting reader's fixtures are written by us. No real rate confirmation enters the repository, as a
  picture or otherwise — the fixture gate reads text and cannot see a logo, a name or a number in an image
  (`scripts/check-agent-fixtures.mjs:89-135`): the corpus lives in private storage, and the repository holds
  documents we composed, with hashes and scores of the real ones. The key of keyed orders holds made-up codes.
  The ranker's replay uses coarsened lanes and no customer. Thresholds of the fraud checks live in settings,
  not in code.
- **D-DSW45. Settings are stamped per research pass; home-time thresholds are read, not restated.** They are
  the carrier's settings already (`home_time_settings`, D-HT12), and home fit ranks and never blocks
  (`HOME-TIME-PLAN.md:444`).
- **D-DSW46. The flow record keeps a unit's input, not only its hash** — or the ids of the stored rows it read —
  so replay has something to run on. Rows that hold a posting are purged after the source's days, as a declared
  lifecycle; replay over postings reaches only those days. What stage 3 and MKT-12 read as evidence is derived
  figures and outcomes, which hold no posting text and are kept.

**Trust — who sent it, who approved it, and what is kept.**

- **D-DSW47. A rate confirmation is checked for where it came from before it is believed.** Reading a document
  correctly proves nothing about who made it: whoever sends the PDF controls its picture, its text layer and its
  arithmetic alike. So every draft carries two facts beside its fields (RES-28, CHK-15): what the mail says
  about its sender — the authentication verdict, From against Reply-To, whether this customer has written from
  this domain before — and whether a person-marked booking or a called proposal matches it on broker, lane and
  dates. A draft whose sender failed or is new for that customer, whose delivery place was never used for that
  customer, or that matches no booking on record is **unverified**: it cannot be approved in one step, and the
  approver records that they booked this load. Whether an unverified draft is shown at all is Q-DSW25. The
  gateway does not read message headers today (`apps/mail-gateway/src/graphCalls.ts:36-37`); whether it can is
  U50.
- **D-DSW48. A posting's contact is checked, and nothing is shown as a mark of safety that is not one.** Fraud
  in this trade is a real broker's name and number with a thief's phone. LOG-3's broker rule requires **broker** authority
  specifically and shows its age; CHK-16 compares the posting's phone and e-mail domain with the broker's
  contact of record and with the contacts on our own past loads for that customer. A mismatch is said in words
  — "contact not on file for this broker" — with the number of record beside it; our history with the broker is
  shown only when the contact matches. Authority alone is never shown as a positive mark. A posted rate far
  above the lane's band is a warning to verify the broker, never a reason to rank the load higher (how far is
  "far": §17). LOG-2 never merges two postings whose broker number or contact differ; it shows them as
  conflicting.
- **D-DSW49. The carrier named on the document is us** (CHK-15): our legal name and DOT number, or the draft
  is unverified. Whether the company runs more than one authority or McLeod company is U51.
- **D-DSW50. 360 never creates a McLeod customer.** Opening a customer is a credit decision and stays a
  person's. A draft whose broker matches no McLeod customer is handed to a person (M23: about one load in
  forty). **A stop is different, and the plan cannot settle it:** 70% of loads have a stop that is new to us or
  has no location code (M22). A rule that every stop must match one existing location would stop most drafts,
  so what an order needs for a stop — a location code, or an address — is the first thing read on McLeod's own
  documentation (U3), and whether 360 may create a location is Q-DSW27.
- **D-DSW51. An approval is bound to exactly what was approved.** Draft versions and approvals are append-only
  and kept as evidence (pinned in `RETENTION_FORBIDDEN`). An approval row holds the hash of the version's
  content, the hash of the source document, the ids of the check results the approver was shown, the approver,
  the permission and the time. The executor builds what it sends from that stored version and refuses when the
  hash does not match, so an edit made after approval cannot go out under it. Every correction is stored as
  from, to and who; a draft whose rate, customer or delivery differs from the document says so on the approval
  screen and in the record. CHK-14 compares McLeod with the approved version; this is what ties the approved
  version to the document.
- **D-DSW52. Who approves.** A person with the approval permission (Q-DSW20) whose 360 login is linked to an
  active McLeod dispatcher code — 9 of 18 are today (M7) — and the order carries that code if the API has a
  field for it (U2), because McLeod will otherwise show every such order as entered by the integration user
  (U10). The approver by default is the dispatcher whose mailbox received the document; anyone else is recorded
  as approving for them. The permission changes hands only through the existing fresh-sign-in route for role
  permissions.
- **D-DSW53. "A dispatcher approved it" is measured, not assumed.** At a hundred orders a day a finished-looking
  draft invites a click. So the record keeps the seconds from opening a draft to approving it, per approver; and
  the evidence for §14's stage 3 is not "approved with no correction" — careless approval produces that too —
  but "approved unchanged, not edited in McLeod afterwards, and billed at the approved rate", read from the
  mirror. The approval screen shows at least: the original page beside each field, the sender and its verdict,
  the booking it matches or "none", what changed since the last version, and every marked field (DSW-B4).
- **D-DSW54. A later document for the same load replaces the draft, it does not collide with it.** A draft is
  keyed by customer and the broker's own number. A second document for that key before approval is a new
  version with a field-by-field difference; it voids any approval of the older version and gets its own sender
  check. How often that happens, and how a cancellation arrives, is U53.
- **D-DSW55. 360 never signs or returns a rate confirmation.** A broker's document is an offer until the
  carrier signs it. Who signs here, and by what means, is U52; the draft carries one of "received", "signed
  copy seen" or "not known", and never treats a document in an inbox as proof of a booking (D-DSW29).
- **D-DSW56. What is kept, and for how long, is stated per kind — and evidence is not purged with postings.**
  (a) Whatever led to an order or to a booked load — draft versions, approvals, check results, the source
  document, the proposal as it was shown — is evidence: append-only and kept. FMCSA lists dispatch records among
  the supporting documents for hours of service that a carrier keeps at least six months (49 CFR 395.8(k) and
  FMCSA's guidance on supporting documents, read 2026-12-09); the
  full period is Q-DSW28. (b) One row per shown proposal — source, the source's own posting id, broker and
  contact as shown, rate as shown, check results, who opened, called or booked — is kept; ACT-2 marks it
  withdrawn and never deletes it. Whether each source's licence allows keeping that row is asked with U37.
  (c) Posting text lives days, in its own purgeable table, so the unit-run table stays append-only. (d) A
  document that turned out not to be a rate confirmation is dropped at once, keeping its hash and class; a rate
  confirmation nobody acted on is dropped after a stated number of days (§17). In Build 1 nobody acts on any,
  and the documents are the corpus (D-DSW97): there the number is the length of the Shadow run —
  the figure put to the owner with Q-DSW2, which his answer did not speak to and which he may change.
- **D-DSW57. The flow record is not a back door to gated data.** It holds hours, driver-file facts and rates.
  The unit-by-unit trace is the admin's; every other reader gets a projection that applies the gate of the page
  the data came from (D-RATE6 for rates; the board's own gates for a driver's file). A unit run stores row ids
  and hashes where the source row is kept, and values only for outside data.
- **D-DSW58. What a judge may read.** Ids, numbers, pass or fail, and names taken from our own records or
  FMCSA's. Never a string that came from outside — a posting's comments, a broker's text, the words RES-9
  quoted, which go to the screen only, clipped around the matched term with digits, links and addresses
  removed (E22). Never a driver's file fact, pay, return-to-duty status or home postal code: a pass or fail, a
  distance, a yes or no instead. Never a reason a person typed on an override or a block list. The closing
  words of a run that read outside-derived facts are assembled by code (E23, EF10). Planted instructions are
  part of every judge's fixtures.
- **D-DSW59. A mailbox attachment is fetched only after code says it is worth fetching** — the tests
  of D-DSW97: a mailbox that carries the purpose, an outside sender, and a rate-confirmation subject or a match
  to a load by the broker's number or to a booking a person marked. Of such a message only a PDF inside the
  size limit is taken. It is the mechanism the broker-mail worker was ruled (D-BMW6). The page classifier never sees an attachment that failed those tests.
- **D-DSW60. A PDF from anyone on the internet is opened carefully.** Today's PDFs come from drivers and known
  vendors, and are opened in a process that holds database access (`apps/api/src/lib/pdfRaster.ts:49-58`). The
  limits that exist already hold for this intake — 25 MB, ten pages counted before one is drawn, an encrypted
  file refused, the file itself never sent to a model (E44). Added: evaluation and XFA forms switched off in
  that one opening call, for every reader that uses it, since they are at the library's defaults today (E45);
  a time limit on drawing; and drawing in a child process that holds no credentials, whose cost in memory and
  seconds is measured in DSW-R0.
- **D-DSW61. A load source's credential is the admin's, sealed, and never borrowed.** Connecting an integration
  is admin-only with a fresh sign-in and an audit row today
  (`apps/api/src/modules/fleetpal/routes/integration.ts:35`, `:79`); a load source is the same, one named grant
  per source. The key and any access or refresh token are sealed with `secretBox`
  (`apps/api/src/lib/secretBox.ts`) under the company and a purpose. There is no shared fallback credential,
  ever — Samsara's reader falls back to a platform token (`modules/samsara/lib/samsaraToken.ts:45`), and copied
  here that would run one company's searches on another's licence. The card shows "connected" and "last
  answered" only; disconnecting is its own switch; rotating is entering it again.
- **D-DSW62. The McLeod API key.** Under D-DSW15 a key that can create orders sits with our servers, and the
  dispatcher's approval is enforced only by our code. So: one key per company, sealed under its own purpose;
  opened only by the worker that sends, never by an api container; never logged; its rotation and revocation
  written down before DSW-T; and the write switch and the approval's proof are read in the same step as the
  send. McLeod is asked (§8) for an integration user limited to creating an order, assigning it and the named
  reads, for a restriction of the key to our one address, and for the token's lifetime and how it is revoked.
- **D-DSW63. Market figures belong to one company.** Every market table carries the company and row level
  security. Nothing derived from one company's freight or licensed searches is read by another; only a public
  series is shared. "The fleet" as a rung means that company's fleet. The weekly brief goes only to people who
  hold `dispatch.load_rates`.
- **D-DSW64. The research job obeys the switches and has ceilings of its own** (E24). Before every outside call
  it reads the playbook's switch and the source's connected flag. Each reader has a cap per company per day and
  per sender, with known senders served first, so a flood of PDFs cannot stop real bookings or spend without
  limit. A fixed number of postings per search goes on to the reader and to routing, chosen by the cheap rules
  (§17). A dispatcher's own "search now" is limited per person and per truck inside one freshness window. The
  kill-switch drill of D-ORC77 is run for the job as well as for the run.
- **D-DSW65. Guards on the things a person can turn.** A unit's "used" switch (D-DSW43) is per company, the
  admin's, behind a fresh sign-in, audited; a unit that carries a hard rule cannot go back to unused while its
  playbook is on, because that would be a check switched off (§16.3). Taking a broker off the block list is the
  admin's. An override in force is named, with who set it, on every proposal it moved.

**The dispatch rules themselves.**

- **D-DSW66. Our own freight first.** The first load source is McLeod's own open loads that have no truck
  (M18): it needs no licence, no credential and no outside answer. Flow A offers a free truck those loads ahead
  of any posting, through the same rules, as one more RES-8 (`source_own`). It can be built and shown before
  any load board is connected.
- **D-DSW67. One hours model, written down, conservative, replayed, and signed by the safety office** (LOG-17).
  Nothing that exists can say whether hours reach a delivery (§2.3). The model is written out rule by rule in
  §5.10: each driver's clocks carried forward from now to the free time and then through the trip; driving,
  the 14-hour window running through every wait at a dock, the 30-minute break, and the cycle; rest planned as
  full 10-hour periods only — never a sleeper split, never the adverse-conditions extension, never personal
  conveyance; a team planned as two drivers each with their own clocks, not as a sum; and a time at each kind
  of stop taken from the drivers' own logs (M31). The cycle's hours come back as the regulation says they do:
  at each midnight of the driver's log, the on-duty time of the day that leaves the eight — read from the duty
  periods 360 already keeps (M28) — and tomorrow's figure is checked against the one Samsara sends (E48, O12).
  Where the two disagree, or a driver's periods are missing, the answer is unknown and the rule says no. The
  fleet runs the 70-hour, 8-day rule (`smartFueling/solver.ts:45-47`, D-FP2). The same periods let the model
  be replayed against loads really hauled since April: how many it would have refused is measured before
  anyone is asked to sign (U58). The model is built and replayed in DSW-S2, runs in Shadow unsigned, and is
  signed by the safety office before anything that rests on it is shown (Q-DSW26); it plans at the truck route's own time, never shortened, until the dispatch manager gives the trucks'
  governed speed (U52).
- **D-DSW68. A truck can be held by a person, with a reason and an end.** A verbal promise, a driver going
  home, a truck saved for a customer's freight: the dispatcher marks the truck held until a time. RES-7 reads
  it as a commitment, SIG-1 does not fire, and it expires by itself and shows at shift change. This is what a
  dispatcher uses instead of hoping the system notices; the engine's hold-out list is the admin's and is not
  it. A dismissal with a reason acts too: "driver refused" and "broker no good" keep the same load, and that
  broker's postings, off that truck for a time (§17).
- **D-DSW69. Loads are ordered by rate per mile, all miles counted** (rate per mile is the owner's word, 2026-12-10, in place of revenue per day; counting the empty
  miles and the guard below were put to him and are in what he said yes to). LOG-5 divides the rate by the empty miles to the pickup plus the loaded miles. **One guard:** each
  load is compared with our own loads of about the same length on that same basis, and the order is by how far it
  stands above or below them — because a bare rate per mile would favour the shortest loads
  (M41). Where a length has too few loads to compare with, it borrows from the next longer length (D-DSW118). Our own open loads still come
  first (D-DSW66). The comparison only orders: it is not shown as a benchmark, which has D-DSW72's cuts to meet,
  and a figure resting on our own paid rates is shown as Q-DSW16 says. Days of truck time are shown beside each
  load and order nothing. Three things the order must not do. Reward a lure: a rate far above the lane's band is a
  warning to verify, and lifts a load no higher than the top of the band (D-DSW48). Guess a missing rate: such a
  load is ordered after the rated ones by fit and empty miles and says "no rate posted". Treat the posted rate as
  agreed: the share of postings with no rate, and posted against signed rate for the same load, are measured in
  Shadow (U56).
- **D-DSW70. "Cleared for dispatch" is one fact, and its reason is not dispatch's to see.** The gate that
  exists is `returnToDutyBlocked` (`apps/api/src/modules/loads/dispatchToDriver.ts:134`; rule in
  `packages/shared/src/returnToDuty.ts`), and LOG-3 uses it as it stands: a yes or a no, the reason hidden from
  the dispatcher and never given to a model (D-UI9, D-DSW58). What else the safety office holds a driver for —
  a Clearinghouse result, an English-proficiency finding, a licence downgrade — and where that is recorded is
  Q-DSW26. Licence restrictions cannot be checked: none is on file (M21).
- **D-DSW71. A general rule with no data is a named gap, not a silent pass.** D-DSW14 fails closed where a
  load asks for something special. Weight, trailer length and licence restrictions apply to every load, and
  their data is empty for every unit (M20, M21): failing closed would show nothing at all. Until they are
  recorded, the trailer's length and the heaviest load we accept per trailer type are company rules a person
  types once (§16.2), the proposal says which rules were not checked, and DSW-S5 does not open while a rule of
  this kind has neither data nor a company rule behind it. **Licence restrictions are general in Shadow only:**
  nothing is shown while a licence restriction is not checked (MAIN's ruling on RULES Q6, 2026-12-11).
- **D-DSW72. Benchmarks compare like with like, or are not shown.** A band used against a posting is built
  from our loads that are not repeated-amount freight (M13) and says how few that is; it is dated by pickup,
  not delivery; it is per trailer type, so none reaches LOG-5 until DSW-P0b says what each trailer is (M20);
  and it is per length of haul, because a rate per mile falls with distance. DSW-M0 counts what is left on each
  rung after those cuts, and also on a rung of three-digit postal areas, which `load_stops` can give without
  any licence. **Both finer rungs were tried and failed** (M42, 2026-12-11).
  - Under 1% of our loads sit in a postal area with 13 loads in a week.
  - A pair of states has 13 for none in a week, and for 8.6% over four weeks, where it is no steadier than a
    state over one week.

  Neither is a rung in Build 1, and neither is to be tried again without new freight to stand on. If too little is left the screen says "no benchmark". Known dates — produce seasons, the
  inspection week, holidays — are entered by the dispatch manager as dated overrides, not written here from
  memory.

**Running it — capacity, speed, failure and cost.**

- **D-DSW73. Dispatch work has a lane and a container of its own.** The research job, the rate-confirmation
  reads and the market jobs run in a new lane, `dispatch`, in its own service with its own memory limit and a
  claim loop measured in seconds. Nothing of this plan is ever started inline from a request (E25), and nothing
  waits on the two-minute drain (E26). Every job carries the flow's id as its de-duplication key; the lane caps
  how many run at once. It is added under the rules of `docs/WORKER-DEPLOYMENT.md` (one holder fleet-wide) as
  DSW-R0, and it is why a document read — about 1.2 GB (E32) — cannot crash the worker that holds every other
  scheduler.
- **D-DSW74. An approved order does not queue behind ranking conversations** (E27). The approval request
  records the approval and hands the write to the dispatch lane; the lane's worker — the only process that
  opens the McLeod key (D-DSW62) — sends it. Whether an engine run carries the write or the lane's own job does is Q-DSW17's, decided on the thin path's
  measured delay; either way the key is opened in this lane only. The screen shows
  sending, created, created but not assigned, or lapsed. How soon the write must start and when an unsent
  approval lapses are targets the owner sets (Q-DSW31); they are numbers on the screen.
- **D-DSW75. The flow record is three tables, and none holds a posting twice.** (1) Unit runs: the unit, its
  version, the hash of its input, the ids of the rows it read, its verdict and its time — metadata only,
  partitioned by month from the first day, kept. (2) Unit payloads: stored once per flow and referred to by
  hash, kept days. (3) Postings: one row per posting per read, referred to by id everywhere, kept the source's
  days. Stored by value, one flow would hold its posting set many times over — in RES-8 and LOG-2, and again
  for every pass of LOG-18, LOG-4, LOG-17 and LOG-3 — in a database of 4.8 GB (E29). How many postings a search
  returns is not known (U60), so each table's rows a day is declared first from what Build 1 measures —
  documents a day, our own open loads, unit runs per flow — and again from the first week of outside postings
  in Shadow, before any outside source is switched on. Before DSW-F1: partition creation that
  works for any declared table, a purge that keeps up with these tables (E28), and a health check that the
  oldest posting is not older than its retention — because a purge that falls behind is a breach of the
  source's terms, not only bloat.
- **D-DSW76. McLeod is asked, and the two systems are compared every night.** The duplicate look-up before a
  create reads McLeod itself at that moment, never the mirror, which lags a minute or more while dispatchers
  still key by hand: no read, no create. Every order 360 creates carries the draft's id and version in a field
  the API can search (which field: U47); the look-up and the read-back use it. A nightly reconcile (CHK-18)
  lists drafts marked created with no load in the mirror, writes sent or unknown for too long, orders created
  and not assigned, and McLeod orders entered by our integration user that no draft explains. After a database
  restore — which can lose a day of approvals while McLeod keeps the orders (E29) — McLeod's write switches
  stay off until that reconcile is clean; the runbook says so. Whether to buy point-in-time recovery before
  the first real write is Q-DSW32.
- **D-DSW77. Off means nothing goes out.** Beyond D-DSW64: each market job has its own switch, off by default;
  and for each kind of unit there is a test that an off switch makes no outside call. A conversation already
  running is not interrupted; it ends within its 120 seconds.
- **D-DSW78. Everything that spends has its own ceiling, and nothing is estimated here.** The model budget is
  one pool (E32), so without a share of its own this plan's turns could push idling, tires, repairs and broker
  mail onto their code rules for the rest of a day: a share per playbook is EF4. The posting reader, the offer reader and each of flow A's
  judges has a cap
  of calls per company per day in code. The rate-confirmation profile sets document reading's monthly token
  budget, which that module already enforces (`document-reading/read/executeRead.ts:273`, `:304`). Routing is
  asked only for the top few loads by our own estimate, with a daily cap. What all of it costs is measured per
  day in the Shadow of the build that first spends it — document reads and routing calls in Build 1; reader
  calls and searches with the first outside source; a judge's turns and tokens while it runs unused (U20, U45,
  U60) — and the monthly ceiling for these flows is the owner's (Q-DSW33), because the platform's
  whole target is $250 a month (E29) and this could pass it alone.
- **D-DSW79. Every outside call has a time limit, the job has a deadline, and a person who asked always sees a
  state.** Two calls have no limit today (E31). Each source, routing, FMCSA, a reader and McLeod get one, set
  in the step that builds the call from the vendor's documentation and from Shadow's measured times (§17). The
  research job has a deadline: at it, the flow goes on with what it has and records what it dropped. A search
  a dispatcher asked for answers at once with a flow id, and the drawer shows searching, reading, ranking,
  checked — or "nothing found", with the unit and the reason. A judge's run, where one is used, is marked due by the job itself, not found by a detector's next tick. The targets — asked to shown, arrived to drafted, approved to sent — are
  Q-DSW31.
- **D-DSW80. One contract for every source adapter.** A time limit; a small number of retries with backoff; a
  "retry after" obeyed; a pace per source and the daily count in one database function that reserves before
  the call, so two searches at the edge of the budget cannot both pass — the pattern of the Samsara governor
  and its budget table (`modules/samsara/lib/samsaraGovernor.ts`, 0708); a breaker that opens after repeated
  failures and shows on the source's card as "last answered at". Checking a posting again when a drawer opens
  (D-DSW33) is such a call, under the same limit and the same budget. Every source, and McLeod, is asked
  whether a key is bound to an address: we have two (E34).
- **D-DSW81. One outage does not blank everything.** The truck's and the driver's checks, CHK-4 and CHK-6, gate the assignment
  (ACT-6), not the order: creating the order needs the document's checks, the approval and a reachable McLeod.
  A broker's authority is kept with the time it was read, and that value is used, with its date, while FMCSA
  does not answer (how old it may be: §17). A flow whose reader could not run ends "reader unavailable", never
  "no load passed". SIG-1 holds while the mirror or the hours feed is stale, so an outage's end does not start
  a search for every truck at once; new flows start a few a minute, the truck that is free soonest first. A
  flow has a deadline and a sweeper that closes it with a reason; a job cut off by a restart resumes from the
  unit outputs already stored; a search is reserved in the counter before the call and its result stored before
  anything else is done with it. The pipeline holds its own flows on a stale mirror (CHK-6) or a source whose breaker is open (D-DSW80); the engine's
  breaker, which knows only Samsara's feeds (E30), is not relied on.
- **D-DSW82. A document that breaks the reader is set aside.** At most two reads run at once — the queue's own
  cap for a document read (`apps/api/src/worker.ts:74-76`). An attempt is counted before each read; after two
  failed attempts the document is quarantined and handed to a person by name; a passing failure is retried with
  backoff. Page and size limits are checked before anything is drawn (D-DSW60). After a mail outage the backlog
  is read at that same pace, not all at once.
- **D-DSW83. Somebody is told when it breaks, before Shadow starts** (DSW-R1). One metric line per flow and per
  unit run: unit, verdict, reason for an unknown, milliseconds. Alarms: a source failing or its breaker open;
  a search budget or a spending ceiling at four fifths; the research queue ageing; a flow open too long; a
  write unknown or created-not-assigned, at once; an approval unsent; a check failing far above its usual
  rate; the mirror stale in office hours; the purge behind. A runbook, `docs/runbooks/dispatch-workers.md`:
  each switch, how fast it acts, and the restore procedure of D-DSW76. Who is told, in office hours and after,
  is Q-DSW34.
- **D-DSW84. There is a place to rehearse.** Staging runs no scheduled work and has no McLeod (E21;
  `MCLEOD-API-KIT-PLAN-V2.md:153-155`), and
  replay and Shadow prove decisions, not memory, timing, restarts, alarms or the path to McLeod. So a simulator
  source and a simulator McLeod endpoint, which refuse to run in production as the ads simulator does
  (`docs/WORKER-DEPLOYMENT.md:219-225`), with the dispatch lane switched on in staging against them (DSW-R2);
  and the drills are run there before the canary: a source down, the reader down, the worker killed mid-flow,
  two hundred documents at once, a switch turned off mid-run. Whether the second company in production may be
  the canary before our own trucks is Q-DSW35.
- **D-DSW85. Calendars.** A market job never "adds yesterday": charges arrive late (M10), and a worker that is
  down at the hour would skip the day. Each job recomputes a trailing window, keyed by company, rung and
  period, in one set-based function, so a second run changes nothing and a missed period is filled at the next
  tick. A period is the company's own calendar day or ISO week, through the shared helper
  (`packages/shared/src/calendarDay.ts:211`). "Office hours" for SIG-1 is `OFFICE_HOURS` or a dispatch setting,
  never `operating_hours` (E33); holidays are not modelled, and the plan does not pretend they are. Every
  appointment is kept as an instant with the stop's own time zone.
- **D-DSW86. Built inside the repository's gates.** Every step that adds a table is two merges on separate
  nights — (a) the migration, any widened constraint and the lifecycle declaration; (b) the code — because on
  staging a merge may be served before or after its migration (`docs/MIGRATION-DISCIPLINE.md`). A new value on
  an existing constraint — a profile, a page class, a follow-up source, a job kind, a permission —
  merges before the code that writes it; a playbook key is not one, its table takes any well-formed key (E36). The units' code lives under
  `apps/api/src/orchestration/playbooks/<flow>/` and `packages/shared/src/ops/playbooks/`: they read six
  modules, and a chain across modules belongs in orchestration (`lint:boundaries`); the tables are `loads`'
  (D-DSW95), which does not decide where the code sits. "Pure" is machine-checked for the hazmat packages only, so that rule is
  extended to the logic units' folder. A column that points at a driver is listed for `merge_driver`. Rolling
  back a table step is switching the worker off; rolling back a McLeod write step is the console's write
  switch off, then the reconcile, then the code.
- **D-DSW87. Three small limits that bite silently.** RES-14 asks routing for the summary only and keeps miles
  and minutes in its own small table by rounded origin and destination; the existing route cache writes a
  geometry row per route and would fill with rows that never repeat. JDG-2 is given no more candidates than
  fit the engine's 4 KB step record (E18), so every turn can be reviewed afterwards. Every read of many rows is
  paged with the shared helpers (`packages/shared/src/paging.ts:32`, `:110`): the API returns a thousand rows at
  most, and a long id list fails the request; a test with 1,001 postings and 400 ids proves it.

**Keeping it small enough to run.**

- **D-DSW88. What counts as a unit.** A unit has its own input, its own output and its own tests, and one fact
  has one unit that produces it. Three things that look like units are not. A rule is a row of LOG-3's table
  (§5.3): tested on its own, added without a new unit. The same rule or the same read run again at a later
  moment is the check that names it (CHK-4, CHK-6), not a second unit. A figure that only one unit reads is part
  of that unit. Two things are doubled on purpose, each a place where one method can be talked out of the truth:
  a posting's requirements are read by a model and by a list of terms, and the hard rules take both (RES-9,
  LOG-18); a rate confirmation is read twice and compared with its own text layer (RES-10, CHK-9). Nothing else
  is done twice. By this rule the plan holds 82 units — 59 in stage 1, 13 in stage 2, 10 in the market layer —
  and the first build needs about 30 of them (D-DSW91).
- **D-DSW89. Code ranks; a judge has to earn its place.** Every flow is complete without a model's judgement:
  loads are ordered by the code rule of D-DSW69, and a truck is chosen as the candidate with the fewest empty
  miles that leaves booked time off intact. The judges join their flow unused
  (D-DSW43): they answer in Shadow beside the code rule, and are switched to used only when their order was
  nearer to what the dispatchers booked than the code rule's, on the orchestrator's bar (D-DSW12). JDG-3 orders no loads and is switched on D-DSW21's number; JDG-4 when JDG-1's order is nearer with it than without (§5.8). JDG-1 starts
  beside the code rule in Build 1 (D-DSW110); being watched early does not lower the bar it must clear. When a judge
  is used and does not answer inside the job's deadline, or its answer fails CHK-2, the code rule's order is
  shown and the flow record says so. So no proposal waits for the runner, and a model outage lowers the quality
  of an order and stops nothing.
- **D-DSW90. The bar is "no silent error", and its size is arithmetic.** A wrong field that the draft marked for
  the dispatcher is the system knowing what it does not know. A wrong field it did not mark is the failure. For
  the fields an order cannot survive being wrong — the customer, each stop's place and date, the total, the
  broker's number, the carrier named — the bar before a draft is shown to anyone is no unmarked error across a
  run of consecutive real documents in Shadow, each against the order as keyed. How long that run must be
  follows from the rate the owner will accept: with no error in N documents the true rate is below about 3 in
  N, nineteen times in twenty — 300 documents for under 1 in 100, 3,000 for under 1 in 1,000 (Q-DSW19). At
  what the seven mailboxes carry today — about 120 documents a week that can be laid against a keyed order
  (M29) — 300 is two to three weeks and 3,000 is half a year; reading the other eleven dispatchers' mailboxes
  shortens both. The
  share of fields marked is how useful the draft is, and is reported beside it; it is not a bar. For a rule the
  bar is every planted violation refused (§5.8). For a flow that shows proposals there is a third bar, coverage
  (D-DSW92).
- **D-DSW91. Four builds; the rest is parked.** Each build is finished — its bar met and recorded — before the
  next is switched on, though code for a later one may be written while an earlier one runs in Shadow.
  **Build 1, nothing shown and nobody outside needed:** the thin path (DSW-F2); flow B in Shadow to the
  would-be draft; flow A in Shadow on our own open loads, ordered by code. About 30 units, one of them AI
  (RES-10). **Beside Build 1, in Shadow and not part of its bar** (D-DSW110): the market layer's first figures
  (DSW-M0, DSW-M1), the load ranker and the strategist watching unused (DSW-J1, DSW-J3), and load offers read from
  mail (DSW-S8). **Build 2, shown to the pilot's dispatchers:** drafts they can read and correct; our own open loads
  in the truck's drawer; a truck proposed on each draft by code. **Build 3, the outside parties:** the write to
  McLeod; the outside sources with their reader, the flexible times, the analyst and the broker checks.
  **Build 4, judgement:** the judges switched to used, each on its own record (D-DSW89), and the learning coach. **Parked** — designed here and
  not started until Build 3 has met its bar: stage 2 (§13) beyond its read-only counts, the rest of
  the market layer and its brief (§15), stages 3 and 4 (§14). The thin path comes first of all: before any unit is wired into a flow in its full form, each flow runs end to end against the simulators (D-DSW84) — in containers on a build machine, then on staging — with the simplest honest
  version of every unit — a document in, a draft, an approval, a simulated order, the read-back, the reconcile,
  an alarm — so that the joins between units are proven before the units are.
- **D-DSW92. Coverage is measured before anything is shown.** A rule that fails closed on a missing fact is
  safe and, with the records as they are, silent for most of the fleet: at one working moment 177 of 219
  active trucks had a fresh position and fresh hours, and 44 had those and a trailer whose type 360 knows
  (M26). So each flow counts, per day, the free trucks for which every hard rule had its fact, and names the
  trucks left out under the fact that was missing — a list the office works from, not a report. A flow is not
  shown to dispatchers below the coverage the owner sets with the first week's figure in hand (Q-DSW36). The
  facts are filled where they belong — a trailer's type by DSW-P0b, a company rule per trailer type where a
  general rule has no data (D-DSW71) — and never by a default the code assumes.
- **D-DSW93. The server is measured before the lane is added, and staging grew first.** Production is one
  server with 8 GB, and its containers' limits already add up to more than that (E35). Over the eight days to
  2026-12-08 it used 48 – 49% on average and between 55% and 75% at each day's peak: about 2 GB free at the
  worst hour, where a process that reads documents holds about 1.2 GB (E32). Staging was half that size, with
  about 1 GB free at its worst hour, so a document read did not fit there at all; on the owner's ruling of
  2026-12-09 it is now production's size (E50, Q-DSW33). DSW-R0 measures the reader's real peak first in a
  container on a build machine — it is a property of the code, not of the server — and sets the lane's limit
  from it. Production goes up one size only if the measured peak does not fit its 2 GB, and that is put to the
  owner with the measurement (Q-DSW33 (2)).
- **D-DSW94. Shadow needs no dispatcher; "on" is one dispatcher at a time.** Build 1 proves itself against what
  dispatchers key in McLeod, with nobody opening 360. A flow is switched on for a dispatcher — that dispatcher's
  trucks on the pilot list for flows A and C (E7, `tms_fleets`), the approval permission for flow B (Q-DSW20) —
  only when their McLeod code is linked to a 360 login and the login is used: nine of eighteen are linked and four
  of those signed in within fourteen days (M7). The pilot's two come first (Q-DSW7); linking the rest is
  DSW-P0d, from the dispatch manager's list. Each week the record shows who opened a proposal or a draft and
  who approved one, and a flow nobody opens goes back to Shadow instead of running unread. What tells 360 that
  a load was booked is the rate confirmation arriving (SIG-3), not a click, so learning of a booking does not
  depend on anybody's habits; confirming the truck does (D-DSW29), which is why drafts go to the pilot first.

**Starting Build 1.**

- **D-DSW95. The dispatch tables belong to `loads`.** The flow record, the proposals, the drafts and the
  postings are tables of the existing `loads` module, under which dispatch is already carved (E40). No new
  module is made, so the owner's freeze does not apply, and no exception is asked for. Each table declares its
  lifecycle in the manifest from its first migration — what makes it grow, how long it is kept, and its rows a day as a bound worked out in DSW-F1 from counts
  already measured (§17) — and the unit runs are partitioned by month from that day, the condition the `ops` tables were held to.
  The flow record is a working record of the kind repair bills, tires, idle texts and broker mail each keep;
  a run stays the one state of a judge's conversation. The coordinator of the orchestrator plan is told
  (X-11); nothing in Build 1 waits for an answer.
- **D-DSW96. In Build 1 a flow cannot leave Shadow, and that is built in, not promised.** The three keys are
  declared and not put on the runner's list. The pipeline reads their switches as the repairs detector reads
  its own (E37). Nothing can save a mode for a key that is not listed (E36), so every flow reads Shadow; the
  global switch turns it off with every other worker; and each flow has the lane's own setting, off until it
  is set, as bill reading has (`apps/api/src/envRepairWorkers.ts:13`). Build 1 changes nothing in the engine and adds no dispatch flow to its list.
  Build 2 needs two things Build 1 does not: a switch a person can turn, and something to carry an act. Two
  ways exist, and the facts for each are known. (a) List each flow as a worker with the code rule alone, one
  run for each act: no change to the engine; the outbox, its send-once key and the approval proven at the
  moment of the write come with it, as FleetPal's work order has them (E38); the run's place in the runner's
  one queue is its cost (E27). (b) A key that has a switch and no runs: the pipeline keeps its acts, builds an
  outbox of its own, and the settings routes change a rule they were given on purpose (E36). The thin path
  measures (a) without listing a dispatch flow: one probe worker, the code rule alone, whose single action is
  the simulated McLeod write, listed only where the simulator runs — the list is a function of its
  environment (`orchestration/opsRegistry.ts:32`) and the simulator refuses production (D-DSW84). It records
  the time from an approval to the simulated write while the runner is busy. That needs a runner where it is
  measured, and staging has none today (E21): it is measured in the containers of the thin path's first run,
  and again on staging if DSW-R2 turns a runner on there. Q-DSW17 is ruled on that number and Q-DSW31's
  target, before DSW-B4.
- **D-DSW97. Rate confirmations are read from the mailboxes 360 already reads, under a purpose of their own.**
  There is no other door (E43), and a door that needs a dispatcher to do something would end Shadow's first
  property, that it needs nobody (D-DSW94). The design reuses the mail reader's own mechanisms and widens one of
  its rulings, which is why it is the owner's to rule (X-13). A third purpose word, `rate_confirmations`, on the one list (E42). The database names a
  message for an attachment fetch only after its own tests passed — the mailbox carries the purpose, the
  sender is outside the company, and the subject says confirmation, or the message matched a load by the broker's number or, from Build 2, a
  booking a person marked — and the reader refuses an attachment request for any message the database did not name:
  the mechanism D-BMW6 ruled for the lumper case, built once for both (O10). Only PDFs inside the size limit
  are taken. The bytes travel the path a repair bill's already does: the attachment inbox, then a mover in the
  dispatch lane that starts the read and deletes the row. A file that is not a rate confirmation is dropped at
  once, its hash and class kept (D-DSW56). The owner ruled both on 2026-12-09 (Q-DSW2): the purpose itself on the seven
  approved mailboxes, and that it starts now, in Shadow, under the present sign-in — limited by our code and
  his list, not yet by Microsoft (E42) — without waiting for IT's mailbox scope. No sample of documents is asked
  of anyone: the first weeks' documents are the corpus, each paired with its keyed order by the broker's number
  (D-DSW44; M29).
- **D-DSW98. In Shadow every rule answers yes, no or unknown, and the run is scored both ways.** A rule that
  lacks its fact says no when something is shown (D-DSW14). With the records as they are that would make
  Build 1's flow A nearly silent — the trailer a load needs is on none of our open loads (M27) and a
  trailer's type on one truck in five (M26) — and a silent Shadow proves nothing. So the flow record keeps
  each rule's answer as one of three, and Shadow reports two figures side by side: what would have been shown
  under the rule as it will run, and what the rules that had their facts would have passed. The second is a
  measurement and is never shown to a dispatcher; the distance between the two is the list of facts to fill
  (D-DSW92), in the order that would return the most trucks.
- **D-DSW99. Build 1 buys and calls no geocoder.** A load's stops come with McLeod's coordinates (E46). A
  driver's home is placed at the centre of its city, from the open city table 360 already holds; no address
  of a driver leaves 360 (D-DSW58). The city of an outside posting, or of an offer in mail, is placed the same way. No HERE
  geocode is stored by these units and none reaches a model (D-DSW10). Routing asks for distance and time
  only, which the request builder is taught in DSW-S2, with a time limit on the call (E31, E46).
- **D-DSW100. A current mirror is something 360 can see, not something it supposes.** Nothing tells a quiet
  McLeod from a stopped connector today (E47). CHK-6 counts the mirror current only on a positive sign: the
  connector posted something within a stated number of minutes. What that number must be is measured, not
  chosen: in Shadow the lane notes the time of the newest posting once a minute, and a week of it gives the
  longest quiet stretch in office hours and outside them (U46). The lasting fix is a checkpoint after every
  read, as the roster has; it is the mirror's (O11), and it is a gate on showing anything outside office
  hours, where a quiet stretch can be hours long.
- **D-DSW101. Build 1 waits for nobody.** Everything it waited for is answered above, ruled, or moved to the
  build where a person first relies on it: the architecture question (D-DSW95, D-DSW96); the product inventory
  (X-14); the hours model's signature, the sender's verdict from the mail headers (U50) and the company's
  authorities (U51) — each a gate on showing, not on running unseen; the error rate the owner accepts
  (Q-DSW19), which ends Build 1 and does not start it; who is told when a worker breaks (Q-DSW34) — a gate on
  the first write. Two things were the owner's, and he ruled both on 2026-12-09: 360 may fetch rate
  confirmations (Q-DSW2) and read them with the model (Q-DSW24), starting now, in Shadow only; and staging is
  one size larger (Q-DSW33 (1)), so it can hold a document read. Production's size is asked only if the
  measured peak does not fit (Q-DSW33 (2)). Every step of Build 1 can be built and run: the lane, the flow
  record, the thin path in containers and then on staging, the readers, the rules, the hours model with its
  replay, the rate-confirmation profile, the door for real rate confirmations, and both flows in Shadow (§9).

**Finding better loads** (owner, 2026-12-10; numbers 102 – 109 are left to the branches now building).

- **D-DSW110. Load finding is the centre of this plan, with seven units more.** The owner is right that the weight
  was on the truck: of the fifteen research units seven study the truck and its driver and five the load, and the
  ranker and the market figures came last. Checking the truck stays, because a load the truck cannot legally take
  is not a good load; it is done once per search and is not added to. Added: RES-29, RES-30, LOG-19, LOG-20,
  JDG-3, JDG-4, MKT-14 — four of them AI. Moved earlier: JDG-1 and the market layer's first figures. RES-9 also
  reads what a posting says about its times. Miles, rates, hours and every legal rule stay code (D-DSW6).
- **D-DSW111. A posted time is a starting point; the law is not.** For an outside posting or an offer, LOG-19
  gives one of three answers. **Fits** as posted. **Fits if moved**: LOG-17 passes at another pickup or delivery
  time inside the reach of §17, and LOG-19 names the stop, the direction and the smallest move that passes.
  **Cannot**: no time inside the reach passes. Only the times move: the hours, the rests and every other rule of
  LOG-3 are the same at the moved time, and the driver's hours are never stretched. A load that fits if moved is
  shown as that, with the question to ask (LOG-20), ordered after a load that fits as posted at the same rate. It
  is never presented as bookable, and it opens no door later: an assignment is checked against the times on the
  rate confirmation (CHK-4, before ACT-6). Where the posting says its times are firm, they do not move. For our own
  loads the appointment is already made and this does not apply. The dispatcher records the broker's answer with
  one tap — moved, to when, or firm — and RES-30 reads those answers back.
- **D-DSW112. Nine outside sources, one contract.** §5.11 lists them. A source with no connection offered to us is
  not read by a robot signed in as a dispatcher (D-DSW9); its loads come through the mail. The same load from
  several sources is one load that names each place and rate it was posted at (LOG-2, D-DSW48's rule on conflicts
  unchanged).
- **D-DSW113. The strategist adds searches and takes none away.** JDG-3 is given LOG-1's search, the truck's
  facts as D-DSW58 allows them, the market layer's positions by area, and a list of further searches that code
  made possible — a wider circle, an earlier or later pickup, toward home, toward an area our trucks leave
  quickly. It returns the ids of those worth running, in order. Code runs them inside the source's own budget
  (D-DSW34) and stops when it ends. It is asked once. When it
  does not answer, LOG-1's search is the search.
- **D-DSW114. Load offers in dispatchers' mail are a source, and are read once.** The broker-mail plan reads a
  message and keeps the record (O3); flow A reads the record as one more source, so one message never meets two
  models. RES-29 names that reader here because flow A rests on it. It reads the seven mailboxes already read;
  D-DSW7 and D-DSW47's sender facts hold, and nothing answers an offer (D-DSW13). What is shown is kept as
  D-DSW56 (b). The other eleven mailboxes are added as the owner approves each address (that plan's BMW-11).
- **D-DSW115. Flow A's judges are single calls, not conversations.** JDG-1, JDG-3 and JDG-4 each make one forced
  tool call over a projection the job prepared, as the readers do, with a time limit; no engine run is opened and
  nothing waits for the runner. That is what lets them start in Build 1, where no dispatch key is listed
  (D-DSW96), and it needs neither EF4 nor EF10: their spending has its own cap (D-DSW78), and the only text they
  return is ids. Each has its own fixtures under the fixtures gate and its baseline in its PR (EF7). What a judge
  may read is D-DSW58's, the bar for "used" is D-DSW89's, and CHK-2 tests every answer. JDG-2 stays a
  conversation.

**The build coordinator's rulings, 2026-12-11.** The owner, on splitting Build 1 across parallel chats (words
unchanged): *"if you notice something is wrong or we have gaps, blockers or Assumptions in plan make decission
based on research, analysis and best enterprise grade practices."* The coordinator rules below on that authority.
Nothing that spends money, needs a signature the law asks for, or writes to McLeod is ruled this way; those stay
the owner's (Q-DSW19, Q-DSW26, Q-DSW33 (2), Q-DSW34). The owner may reverse any of these, and each says what
reversing it costs.

- **D-DSW116. No OCR in production in Build 1 (closes Q-DSW37 as its answer (b)).** DSW-R0 measured a read that
  runs OCR at well over the about 2 GB production has free (E35), and a read of a PDF's own text layer well
  inside it. Flow B in Build 1 reads born-digital rate confirmations from their text layer, and a document with
  no text layer is counted (U66) and left for the dispatcher, as today. The server is not resized (the build's
  standing limit). Reversed by Shadow's count: if U66 shows scans are a share worth reading, the owner is asked
  for production one size larger (about $49 a month, Q-DSW33 (2)), and nothing built here changes.
- **D-DSW117. A unit's payload is kept 30 days (closes Q-DSW38 as its answer (a)).** The run row stays for ever
  (D-DSW102); its input and output are what a replay of a disputed proposal needs, and a dispute about a load
  is raised within its billing cycle. 30 days also bounds the largest of the new tables (§17's rows a day).
  Reversed by a longer number in the purge's table, with no migration.
- **D-DSW118. A length band with too few loads borrows from its neighbour, never from the bare figure.**
  D-DSW69 said such a load is ordered by its bare rate per mile. That puts two different measures in one list —
  a ratio to a band for some loads, dollars a mile for others — and a list sorted on two measures has no
  meaning. So a band with fewer loads than the rung's minimum (§17, "Loads a rung needs") is merged with the
  next longer band, then the next, until it has enough; the longest band, having no longer neighbour, borrows
  from the next shorter (RULES, 2026-12-11); the merge is recorded on the load. Only when our whole
  history of that basis is too thin does the search fall back to the bare figure, and then for every load in it.
- **D-DSW119. The reach of a moved time is chosen from data, not before it (Q-DSW40 stays open, and blocks
  nothing).** LOG-19 already names the smallest move that passes. In Shadow it computes that move up to 24 hours
  either way and records it, so every reach the owner might choose can be counted on the same week without
  running anything again. Q-DSW40 is answered at DSW-S5's gate from that count, M40 and U71. One calendar day was
  a guess: M40's middle window is 8 hours, and a reach three times that would mark most loads "fits if moved".
- **D-DSW120. A judge that is a single call carries three things in its first PR.** Its folder in the fixtures
  gate (EF7) with planted instructions; a calls-a-day cap in code, set at the number of truck turns a day the
  flow can start (M27) and no higher; and its own row in the spending record, so Q-DSW33 (2) can be put with a
  measured figure. DSW-J1 and DSW-J3 are gated on these as well as on their steps.
- **D-DSW121. Numbers are given out by the coordinator.** Migration numbers, and D-DSW, Q-DSW, U, M and E
  numbers, are allocated on the build board before a branch uses them, because two plans' chats race for the
  same next number (the gaps at D-DSW102 – D-DSW109 and Q-DSW37 – Q-DSW39 are such branches). A block of
  migration numbers is not reserved: the merge lane refuses a migration numbered below main's, so a block taken
  by one plan would push every other plan's open migration above it. A migration takes the next number free on
  main and on the other plans' boards when it is pushed, and one that waits for its merge is renumbered by the
  coordinator.

---

## 5. The units, layer by layer

Kinds. **code**: reads our own tables or an outside API, and has one right answer. **pure**: no reads, no clock,
no randomness. **AI reader**: one forced tool call over one piece of outside text, with a code check on what
comes back. **AI judge**: for flow A one forced tool call over a projection (D-DSW115); for flow C one conversation in one engine run (E1). **executor**: an action in the capability
registry. "Stands on" names what exists today; "new" means nothing does.

**What counts as a unit** (D-DSW88). Its own input, its own output, its own tests; and one fact has one unit
that produces it. A rule is a row of LOG-3's table, not a unit. A rule or a read run again later is the check
that names it, not a second unit. A figure only one unit reads is part of that unit. A number missing from a
table below is not a gap to fill: numbers are not reused.

### 5.1 Layer 1 — signals (code)

| Unit | Fires when | Starts | Stands on |
|---|---|---|---|
| SIG-1 `truck_coming_free` | a truck's free time is inside the search window and RES-7 says nothing is next | find a load | `readBoardRows`' `available`; its two known errors are the board plan's to correct before anything is shown (DSW-P0a) |
| SIG-2 `dispatcher_asked` | a dispatcher asks for loads on a truck | find a load, at once | new |
| SIG-3 `rate_confirmation_arrived` | a message the database named is fetched and its PDF filed for reading (D-DSW97) | book a load | the mail reader's third purpose (Q-DSW2) |
| SIG-4 `draft_needs_truck` | a draft is saved with no assignment | plan the truck | the draft's record (D-DSW20) |
| SIG-5 `load_at_risk` | an assigned truck's arrival falls after the appointment; the driver's booked time off begins before delivery; the unit comes due in the shop before delivery | plan the truck again | the board's free time after P0a; `driver_time_off`; `readUnitMaintenance` |
| SIG-6 `no_longer_needed` | the truck got a next load: in McLeod, or on a draft or a proposal a person confirmed (D-DSW29). A posting that has gone from its source is caught when the drawer is opened (CHK-5, D-DSW33), not by this signal | withdraws what is shown and closes the flow | RES-7 |
| SIG-7 `load_uncovered` | a McLeod load nears its pickup with no truck on it | plan the truck | the mirror, which shows such loads (M27) |

### 5.2 Layer 2 — research

Every output is a value or `{ unknownWhy }` (D-DSW18). Units of one flow run at the same time (E4).

| Unit | Kind | Answers | Unknown when | Stands on |
|---|---|---|---|---|
| RES-1 `truck_state` | code | position, free place and time, current load, miles left | no position; the free time is a stale estimate | `readBoardRows`, `vehicle_positions` |
| RES-2 `trailer_state` | code | the trailer on the truck, its type and length | McLeod's trailer code has no single meaning (§2.3) | McLeod's planned trailer; DSW-P0b |
| RES-3 `driver_hours` | code | drive, shift, cycle and break time left, for each driver on the truck separately (D-DSW67); each driver's duty periods of the last eight days; and Samsara's own figure for tomorrow once it is stored (O12) | the clock is older than 15 minutes; the driver has no clock at all; no duty periods in the last eight days | `driver_hos_clocks`; `hos_duty_segments` through `readDutySegments` |
| RES-4 `driver_file` | code | CDL and medical-card expiry; endorsements; TWIC; licence restrictions; whether the driver is cleared for dispatch — the answer only, never the reason (D-DSW70), for the whole fleet from the pieces that exist (E48) | no row on file — every endorsement (M9) and every restriction (M21) today | `certifications`, `getComplianceOverview` |
| RES-5 `driver_home` | code | home place; booked time off and when it begins | no time off booked is an answer; no home city on file — a home is placed at its city's centre (D-DSW99) | `driver_time_off`, `readLiveHomeTimes` |
| RES-6 `unit_shop` | code | PM due, open work orders, annual inspection, out of service | the unit is not matched in FleetPal | `readUnitMaintenance` |
| RES-7 `booked_state` | code | the truck's next commitment: a load in McLeod, a draft or proposal a person confirmed, or a hold a person placed (D-DSW68) | the mirror itself is stale (U46). Otherwise never: "nothing next" is an answer, and M4/M5 say how often McLeod alone gives it wrongly | the mirror, and drafts and proposals a person confirmed (D-DSW29) |
| RES-8 `source_<name>` | code, one unit per source | the postings that answer a search plan, each with the time it was read. The first source is our own: McLeod's open loads with no truck (`source_own`, D-DSW66) | that source failed or refused; the other sources carry on | for `source_own`, a reader in `loads` that lists what the board only counts, by the board's own rule (E49); new for the rest (research doc §3.2) |
| RES-9 `posting_reader` | AI reader | a posting's free text as typed requirements (tarps, team, TWIC, "no reefers") and what it says of its times (firm, flexible, first come first served, open around the clock), each with the words it was read from | the read failed, and the posting is then dropped (D-DSW36). "States none" is an answer, not an unknown; a requirement whose words are not in the posting is dropped by code | new; the ads Researcher's pattern (E10) |
| RES-10 `rate_confirmation_reader` | AI reader, two independent reads | the document's fields, each with its place on the page: the carrier named; broker, its number and its own load number; each stop's place, appointment or window, pickup and delivery numbers; commodity, weight, pieces, temperature; equipment; rate and each accessorial; free time, detention and what the paper says about them; tracking required or not; truck, driver and trailer if named | the two reads disagree on that field | document reading; a new profile (DSW-B1) |
| RES-11 `mcleod_lookup` | code | customer codes, location codes, orders that already carry a reference; whether a stop's place is new for that customer; and the booking a person marked that the document matches, or none (D-DSW29, D-DSW47) | no match, or more than one | the mirror; 360's own proposals, drafts and holds; later the API's own reads |
| RES-12 `lane_history` | code | for one load: our own loads on this lane, for this customer, and of about the same length on all miles counted, and what they paid (the length is what D-DSW69's order compares with); and, once the market layer exists, what it holds for this lane and this delivery area — the band, the trend, how our trucks get out of that area, an outside figure where one is licensed (§15). It reads them; it computes none of them (D-DSW41) | the lane has too few of our loads in the window (M12) | the mirror; `load_charges` (M10); the market memory |
| RES-13 `broker_file` | code | broker authority, its age and bond; the broker's contact of record; our own history with the broker, and whether we have hauled for it before — the only sign of being set up with a broker that 360 holds (M23, U52) | the FMCSA lookup is not set up (U18); the broker cannot be identified (U23) | new |
| RES-14 `route` | code | routed miles and drive time for one leg | routing failed | HERE; never given to a model (D-DSW10) |
| RES-28 `sender_identity` | code | for a mailed document, or an offer in mail: whether this customer has written from this sender's domain before — its own row per customer and domain, since envelopes are kept 14 days (E42) — and, once the reader may ask for a message's headers, the mail's authentication verdict and From against Reply-To (D-DSW47) | the headers are not read yet (U50): the verdict is unknown and the draft unverified | new; the broker-mail door's envelopes |
| RES-29 `offer_reader` | AI reader, built once, in the broker-mail plan (O3) | a load offer in a dispatcher's mail as one or more loads, which this plan puts in the one contract: the fields, what it says of its times, and the requirement terms found (D-DSW114) | the read failed, or the message states no load | the broker-mail plan's offer records, not built |
| RES-30 `time_flexibility` | code | for this broker, and for this location: how often a time was moved when a dispatcher asked, in which direction and how far | nobody has asked this broker or at this place yet — which is every broker on the first day | new; the dispatchers' recorded answers (D-DSW111) |

### 5.3 Layer 3 — logic (pure)

| Unit | Computes | From |
|---|---|---|
| LOG-1 `search_plan` | where, when and how far to search: the pickup area and window from the free place, the free time and the hours; the trailer type; a pull toward home when booked time off is near (D-DSW21); and the list of further searches the strategist may choose from, with their areas' market positions (D-DSW113) | RES-1, 2, 3, 5; the market memory |
| LOG-2 `normalise_dedupe` | one `ExternalLoad` per real load across the sources | RES-8, 29 |
| LOG-3 `eligibility` | for one truck and one load — a pair — and each rule of the table below: pass, fail or unknown, with the fact it used or lacked (D-DSW98). Flow A gives it one truck and many loads; flow C gives it one load and every free truck, and the trucks that pass are that load's candidates. A rule is a row of that table with its own tests, not a unit of its own (D-DSW88) | RES-2, 3, 4, 6, 7, 9, 13, 29; LOG-4, 17, 18, 19 |
| LOG-4 `trip_math` | empty miles, loaded miles and drive time for each leg — first on 360's own estimate, then on routed figures for the loads still standing. When the truck arrives, and what hours are left, is LOG-17's: an arrival on a trip longer than a shift cannot be computed without the rests | RES-1, 14 |
| LOG-5 `economics` | the rate per mile over empty and loaded miles together, set against our own loads of about the same length, which is what orders (D-DSW69); days of truck time, shown only; placed in the lane's band where the market layer has one (§15.3). In stage 2 it also takes off what the trip costs — fuel, tolls, driver pay — each part marked counted or not counted | LOG-4, LOG-17; RES-12; in stage 2 RES-23 – RES-25 |
| LOG-6 `home_fit` | where and when the load leaves the driver, against home and booked time off | RES-5; LOG-4, LOG-17 |
| LOG-7 `order_match` | the broker as one McLeod customer; each stop as one McLeod location; or "not matched" | RES-10, 11 |
| LOG-17 `hos_trip_plan` | the trip's timeline by the written model of §5.10 (D-DSW67): when each driver reaches each stop with the rests the rules require, whether that is inside each appointment window, and the hours left after delivery; the facts it could not use are named. Time at a stop is measured (M31), and replaced by the facility's own wait once RES-17 exists | RES-3; LOG-4. The safety office's signature before anything is shown |
| LOG-18 `requirement_terms` | a fixed list of terms and patterns over a posting's whole text and fields — hazmat and its short forms, a UN number, placard, tanker, TWIC, port, team, tarp. The hard rules take what this finds **and** what RES-9 found, so a reader that was talked out of a requirement cannot lose it. For an offer in mail it runs where the text is, as the offer is read (O3) | RES-8, 29 |
| LOG-19 `time_match` | for an outside load: fits as posted, fits if moved — which stop, which way, the smallest move — or cannot (D-DSW111) | LOG-17, run at the posted times and at the moved ones; RES-9, RES-29 |
| LOG-20 `call_guide` | what to ask the broker, from a fixed set of sentences with slots: the time to ask for, the rate where none is posted, a requirement the posting leaves unclear | LOG-19; RES-9, 13, 30 |

**LOG-3's rules.** Hard removes the pair; nothing here ranks. A rule whose fact is not held answers no
(D-DSW14), and the pair is counted under that fact (D-DSW92). A new rule is a new row with its own table
test, and CHK-4 runs it again without being told.

| Rule | Reads | What 360 holds today |
|---|---|---|
| The hours reach every stop; for an outside load, at a posted time or one moved inside the reach (D-DSW111) | LOG-17, LOG-19 | fresh clocks on 186 of 219 active trucks at one working moment (M26); the model runs in Shadow unsigned and is signed before anything is shown (Q-DSW26) |
| The trailer's type fits the load | RES-2 | known for the trailer on 47 of 179 trucks that have one in 360 (M26), DSW-P0b; the type a load needs is U65 |
| Trailer length; weight | RES-2; the load | empty for every unit (M20): a company rule per trailer type, or a named gap (D-DSW71) |
| Endorsement for a hazmat, tanker or TWIC load | RES-4; LOG-18 with RES-9 | none on file (M9): such loads are left out (D-DSW14) |
| Licence restrictions | RES-4 | none on file (M21); U59 |
| CDL and medical card valid through delivery | RES-4 | held |
| Cleared for dispatch | RES-4, from `returnToDutyBlocked` (D-DSW70; X-15) | held |
| No shop or out-of-service date before delivery | RES-6 | held where the unit is matched in FleetPal |
| The truck holds no other load, confirmed draft or hold in the window | RES-7 (D-DSW38, D-DSW68) | held; McLeod learns of a booking late (M4, M5) |
| The broker's authority is active and its bond on file | RES-13 | U18 |
| The company's block list, spare-hours rule and typed rules | the dispatch settings (§16) | typed once (D-DSW71) |
| Stage 2: committed freight is covered first | RES-20 | Q-DSW12 |
| Stage 2: the papers for the state or the border | RES-21 | Q-DSW13; California is 13% of our freight (M16) |
| Stage 2: what a driver will not or may not run | RES-19 | Q-DSW11 |

### 5.4 Layer 4 — judgement (AI)

| Unit | Flow | Chooses | May not | The code rule the flow runs on, with or without the judge (D-DSW89) |
|---|---|---|---|---|
| JDG-1 `load_ranker` | `load_search` | the top few of the loads LOG-3 passed (how many is set with the design reference, §17), in order, each with the ids of the facts behind it; or "none worth showing" | name a load outside that set; write a figure, a place or a rate (those reach the screen through slots filled by code, D-DSW6); see licensed map content, or any string that came from outside (D-DSW58) | our own open loads first (D-DSW66), then the passed loads by rate per mile against loads of the same length; by fit and empty miles where no rate is posted (D-DSW69) |
| JDG-2 `truck_planner` | `truck_planning` | one truck, driver and trailer among the trucks LOG-3 passed for the load, with the reason; or a hand-off | name a truck outside the candidates | the candidate with the fewest empty miles that leaves booked time off intact |
| JDG-3 `search_strategist` | `load_search` | which further searches to run, from a list code made, in order (D-DSW113) | invent a search; pass the source's budget; remove LOG-1's search | LOG-1's search alone |
| JDG-4 `load_analyst` | `load_search` | for each of the top few loads, which of its facts speak for it and which against, by id; the words are assembled by code (D-DSW39) | remove a load; name a fact that is not the load's; write a figure | the facts listed with no view on them |

`load_booking` has no judge: its flow is a reader, a match, the checks and a draft. The other two flows are
complete on the last column's rule, and a judge is used only after it has done better than that rule in Shadow
(D-DSW89).

### 5.5 Layer 5 — checking

§6.

### 5.6 Layer 6 — actions (executors)

Each is an action contract with its risk class and its approval kind; an irreversible action needs an
approval whatever the switch says (E7), and the job applies that rule by the shared function the runner uses (E37).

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
screen to our own append-only record. It is not a unit; it is what the code rule, and later JDG-1, are judged against after launch.

### 5.7 The three flows

The order is fixed here and nowhere else (D-DSW16). A dot joins units that run at the same time.

**A — find a load** (`load_search`)

```
SIG-1 | SIG-2
  → RES-1 · RES-2 · RES-3 · RES-4 · RES-5 · RES-6 · RES-7
  → LOG-1 → JDG-3 once it is switched to used, then CHK-2   the base search, and any added to it (D-DSW113)
  → RES-8, once per source · RES-29         our own open loads are the first source (D-DSW66); offers in mail
                                            are read as they arrive, not per truck
  → LOG-2
  → LOG-18 → LOG-4 on our own estimate → LOG-17 → LOG-19 → LOG-3 on the posting's own fields
  → RES-9 → LOG-19 again → LOG-3 on what the reader found        (outside loads still standing)
  → RES-14 → LOG-4 on routed figures → LOG-17 → LOG-19 → LOG-3 again   (only the loads still standing)
    → RES-12 · RES-13 · RES-28 for an offer · RES-30 → LOG-3's broker rules → LOG-5 · LOG-6
  → the order: the code rule (D-DSW69); JDG-4 and then JDG-1, each once it is switched to used, then CHK-2 (D-DSW89)
  → LOG-20
  → CHK-1 · CHK-4 · CHK-5 · CHK-6 · CHK-16
  → ACT-1                                   later: SIG-6 → ACT-2
```

Cheap rules run before the AI reader, and research runs before the logic that reads it (D-DSW35). For our
own open loads LOG-18, LOG-19, RES-9, RES-13, RES-30, the broker rule and CHK-16 do not run, and CHK-5 reads the load again
from the mirror: the load is ours and its fields are McLeod's.

Where something is shown, it stops when RES-1, RES-2 or RES-3 is unknown; in Shadow an unknown RES-2 is
recorded as unknown and the flow runs on, so that both figures of D-DSW98 exist. It stops in either case when
RES-7 finds a next load, when every
source failed, or when no load passed. Each of those is written to the flow record with the unit and the reason
(D-DSW19); none is a row on a dispatcher's desk, because "nothing to show" is not a task. A dispatcher who asked (SIG-2)
is shown the reason in the drawer; a truck nobody asked about is shown nothing (D-DSW79). A truck that is shown
nothing for the same reason day after day is counted in §11.

**B — book a load** (`load_booking`)

```
SIG-3
  → the page classifier: is this a rate confirmation?      (no → the flow ends; nothing is shown)
  → RES-10 (two reads) → RES-11
    → LOG-7
  → RES-28 → CHK-9 · CHK-10 · CHK-11 · CHK-15
  → ACT-3                                   the draft exists, verified or unverified
  → SIG-4 → flow C → ACT-4                  a proposal; it books nothing (D-DSW29)
  → the dispatcher corrects, sets or confirms the truck, approves or rejects
        each correction is a new version; LOG-7 and CHK-9, CHK-10, CHK-11 and CHK-15 run again on it
  → CHK-9 · CHK-10 · CHK-11 · CHK-13 · CHK-15 → ACT-5 → CHK-14
  → CHK-4 · CHK-6 → ACT-6 → CHK-14          a truck that fails here leaves the order unassigned (Q-DSW15)
                                             nightly: CHK-18
```

A field the two reads disagree on, or a broker or stop that did not match, does not stop the flow: the field is
marked on the draft for the dispatcher. It stops with ACT-7 when a write's outcome is unknown
(never re-sent, D-MK10) or when the order was created and its assignment was not (D-DSW31). A document that is
not a rate confirmation ends the flow with nothing shown, and an order that already exists in McLeod closes the
draft with a link to that order (D-DSW32); neither is a desk row, because in Shadow every order already exists. In Build 1
the flow stops before ACT-3 and 360 compares each would-be draft with the order the dispatcher keyed; in Build 2
it ends at the draft a dispatcher sees; ACT-5 and ACT-6 wait for Build 3. The comparison stays throughout: that measures RES-10 and LOG-7 on every real load with no write.
In Shadow the job stops before any action, so the would-be draft is in the flow record and on no screen
(D-DSW28).

**C — plan the truck** (`truck_planning`)

```
SIG-4 | SIG-5 | SIG-7
  → RES-1 … RES-7 for the fleet (the board is one read)
  → LOG-4 on our own estimate → LOG-17 → LOG-3 → RES-14 → LOG-4 on routed figures → LOG-17 → LOG-3 again
    → LOG-6                                   the trucks that passed are the load's candidates
  → the choice: the code rule; JDG-2 once it is switched to used, then CHK-2 (D-DSW89)
  → CHK-1 · CHK-4 · CHK-6
  → SIG-4: ACT-4      SIG-5, SIG-7: ACT-7, naming the load and the trucks      no truck passes: ACT-7
```

It writes nothing to McLeod of its own: an assignment is written only as part of an approved draft (D-DSW3).
Re-assigning an order that already exists in McLeod is not in this plan (X-3); for SIG-5 and SIG-7 the result
is a Follow-ups row naming the load and the trucks that could take it.

**Where each layer runs** (D-DSW1, D-DSW20, D-DSW27):

| Layer | Runs as |
|---|---|
| 1 | a detector in the dispatch lane (D-DSW73): it opens the flow record and queues the job |
| 2, 3, 5 and 6 | the job: code, at the same time where the drawing joins units with a dot, each unit's output written to the flow record. A unit runs again only when its stored output is older than its freshness window, so a re-check does not search a load source twice. A check runs twice (D-DSW40): at the end of the job, and again in the action before it acts |
| RES-9, RES-10, RES-29; JDG-1, JDG-3, JDG-4 | single forced tool calls made by code inside the job, the judges' only where used or watched (D-DSW115); RES-10 through document reading's own reader |
| JDG-2 | where it is used (D-DSW89): one engine run, one conversation. Its read tools are projections of the flow record (E2), and its answer comes back to the job. CHK-2 is this plan's own check on that answer (D-DSW39), not the engine's `validateFinal` (E17) |
| An action | a capability in the registry, so permission, approval and audit are the registry's; called by the job, and never in Shadow, where the job stops before any action (§5.7). What carries a real act — the engine's outbox, which belongs to a run, or one of the lane's own (E38) — is settled before the first act (Q-DSW17) |

### 5.8 How each kind of unit is proven before it touches a real load

| Kind | Proof | Answer key |
|---|---|---|
| code (research) | tests on recorded source rows; every "unknown" branch has its own test | the source rows |
| pure (logic) | a table test per rule with each boundary; and replay over the mirror: a load a truck really hauled should pass LOG-3 for that truck, so each failure is a rule that is wrong or a fact we do not hold, and is listed | McLeod's record of what was hauled, for the rules whose inputs we keep history of (U28) |
| AI reader | the single-question kit (E10): real answers and planted wrong ones, a baseline | RES-10: the order as keyed; RES-9 and RES-29: postings and offers we wrote, labelled by hand (D-DSW44) |
| the code rule's order | replay: its order of loads against what the dispatcher booked next for that truck, and its truck against the truck the dispatcher assigned | McLeod's record — the same key each judge is later scored against |
| AI judge | flow A's: the single-question kit and a replay on the same key; JDG-2: the playbook replay (E10). Then the orchestrator's bar (D-DSW12), and a better score than the code rule on the same key (D-DSW89) | JDG-1: what the dispatcher booked next for that truck; JDG-2: the truck the dispatcher assigned; JDG-3: whether its searches would have held the load that was booked (D-DSW21); JDG-4: whether JDG-1's order is nearer with its answer than without |
| check | one planted violation per check, which must be refused, and one clean case, which must pass | the planted case |
| executor | recorder tests; for ACT-5 and ACT-6, the proving run on McLeod's test company | McLeod's read-back |

JDG-1's key has a limit: it measures whether the booked
lane was among the loads the flow would have shown. It cannot measure loads that were never searched.

### 5.9 Found while planning, and belongs to the orchestrator plan

Named, not fixed here. With the flows run as D-DSW1 states, a flow that ranks by code needs none of these from
the runner; they are needed where a model is called. None has a step in the orchestrator plan yet, and the three
flows are in neither that plan nor `docs/ARCHITECTURE.md`; putting them there is its coordinator's (O7).

| | Finding | Needed for |
|---|---|---|
| **EF1** | `lint:agent-fixtures` does not read whether a baseline cleared its bar (E10): a worker can pass CI with a recorded baseline that failed. | JDG-2. A reader's baseline, and that of a judge that is a single call (D-DSW115), is recorded in its own PR, and D-DSW90's run in Shadow is what admits it |
| **EF2** | The single-question test kit lives inside the ads module (`modules/ads/workers/evalKit.ts`). A module does not import another's internals, so it moves to a shared place first, unchanged (DSW-E1). | RES-9, RES-10, RES-29; JDG-1, JDG-3, JDG-4 |
| **EF4** | The $25 a day is one budget for every playbook's conversations (E5, E32), and only idling's worker spends against it today. A share per playbook, so one worker cannot spend another's (D-DSW78). What a judge's turn costs is not known (U20, U61). | JDG-2 |
| **EF5** | A worker's settings page has no standard place for the worker's own settings card (§16.4, D-DSW26). The dispatch cards are the first; the repair workers will want the same. | DSW-G2 |
| **EF7** | Model calls outside a turn have no fixtures gate in CI (E13): the three readers, flow A's judges, the weekly brief and the coach. Their spending caps are this plan's own (D-DSW78). The gate is one script in this repository, widened once already for the playbooks' replay corpora (`lint:agent-fixtures`); each reader adds its own folder to it in its own PR, so no step of another plan is waited for. | RES-10 in DSW-B1; RES-29 in the broker-mail plan; RES-9, JDG-1, JDG-3, JDG-4, MKT-9 and MKT-14 in theirs |
| **EF10** | For a run whose facts derive from outside text, the closing `summary` and `reason` are assembled by code or pass the same frame as a message (E23). | no unit today: JDG-1 was the one, and as a single call it returns ids only (D-DSW115) |

### 5.10 The hours model, written for signature (LOG-17)

The regulation is 49 CFR 395.3 and 395.1 as published, read 2026-12-09. The left column is the rule; the
middle is what LOG-17 plans; the right is where its number comes from. Where LOG-17 is stricter than the rule,
that is deliberate (D-DSW67), and the replay says what it costs (U58).

| The rule | What LOG-17 plans | Its number comes from |
|---|---|---|
| No driving without first taking 10 consecutive hours off duty — 395.3(a)(1) | every rest it plans is 10 consecutive hours; nothing shorter counts as a rest | — |
| No driving after the 14th consecutive hour after coming on duty — 395.3(a)(2) | the window runs through every wait and every dock; only a planned 10-hour rest ends it | Samsara's shift clock, under 15 minutes old |
| 11 hours of driving inside that window — 395.3(a)(3)(i) | at most 11 hours of driving between two rests | Samsara's drive clock |
| No driving once 8 hours of driving have passed without 30 consecutive minutes not driving; on-duty time at a dock counts — 395.3(a)(3)(ii) | a stop of 30 minutes or more is the interruption, as the rule allows; where none falls in time, 30 minutes are added | Samsara's break clock |
| Not driving after 70 hours on duty in any 8 consecutive days — 395.3(b)(2); the fleet runs this rule (D-FP2) | today's hours left from Samsara; at each midnight of the driver's log, the on-duty time of the day leaving the eight comes back | Samsara's cycle clock; the stored duty periods (M28); checked against Samsara's own figure for tomorrow (E48) |
| An 8-day period may end with 34 or more consecutive hours off — 395.3(c)(2) | counted when the log or booked time off already holds it; never planned in order to make a load fit | the duty periods; RES-5 |
| Two rest periods may stand for the ten — 395.1(g)(1)(ii) | not used | — |
| Two more hours in adverse conditions — 395.1(b)(1) | not used | — |
| Personal conveyance; yard moves | never planned; past ones count as the log recorded them | the duty periods |
| The short-haul exception — 395.1(e)(1) | not used; whether any driver runs under it is U59 | — |
| A team | two drivers, each with all the rules above on their own clocks; the truck moves while either may drive; the other's rest counts only as 10 consecutive hours in the berth — 395.1(g)(1)(i) | both drivers' clocks and periods |
| Time at a stop | by kind of stop, the time three stops in four were finished within, from the drivers' logs — 122 minutes at a pickup and 121 at a delivery on 2026-12-09 (M31) — read again each month; the replay is also run at the median and at nine in ten | M31 |
| Driving time on a leg | the truck route's own time, never shortened; a governed speed once the dispatch manager gives it (U52) | LOG-4 |
| A fact it does not have | a clock older than 15 minutes, a driver with no duty periods in the last eight days, a log day it cannot place (U63), or two figures that disagree: the answer is unknown, and the hours rule says no | — |

What the safety office is given to sign: this table; the replay's count of loads really hauled that the model
would have refused, with the rule that refused each (U58); and the weekly figure, from Shadow, of how often
360's hours for tomorrow matched Samsara's.

### 5.11 The outside sources

The owner's list of 2026-12-10. What each offers is from public documentation read on 2026-12-01
(`docs/plans/dispatch-loads/LOAD-SOURCES-RESEARCH-2026-12-01.md`); **none has been tried with our own account.**
Each connected board is one more RES-8 under D-DSW80's contract, and the order is the order of work.

| | Source | A connection for carriers | What it waits for |
|---|---|---|---|
| 1 | Load offers in dispatchers' mail | ours: seven of eighteen mailboxes are read | RES-29 (DSW-S8); U70 |
| 2 | C.H. Robinson, Navisphere Carrier | yes, documented, no charge | credentials from the carrier rep (U15) |
| 3 | DAT360 | yes, licensed | API access on our plan, the limit on searches, terms for an AI (U14) |
| 4 | Internet Truckstop | yes, licensed, in an older form (SOAP) | API access and an Integration ID (U16) |
| 5 | EchoDrive | by request, no public documents | a key from the Echo rep (U17) |
| 6 | Parade | a partner interface, not a carrier's | acceptance as a partner (U17) |
| 7 | Arrive | none found | the rep's answer (U17); its offers by mail until then |
| 8 | J.B. Hunt | none found | the API team's answer (U17); its offers by mail until then |
| 9 | ArcBest | none found | the rep's answer (U17); its offers by mail until then |

---

## 6. The checker — what "100% safe" means here, and what it cannot mean

Layer 5. One module, run by code, in front of every proposal, every draft and every write. It holds no model.

| # | Check | Flow |
|---|---|---|
| CHK-1 | Every figure shown was computed by code from a stored row, and names that row. | A, C |
| CHK-2 | The judge's answer, where a judge is used or watched (D-DSW89): its list is a subset, by id, of what LOG-3 passed — or, for JDG-3, of the searches code listed — nothing added, no field changed — and every fact id it names for a load is a fact of that load in the flow record. The reason a person reads is assembled by code from those facts (D-DSW39), because nothing can test that a fact supports a sentence a model wrote (E9). | A, C |
| CHK-4 | Every rule of LOG-3, run again for the pair being shown, drafted or assigned, on facts read at check time and on routed miles and time — and, once a load is assigned, at the rate confirmation's own times, never a moved one (D-DSW111): the hours, the equipment, the driver's file, the shop, the broker's authority and bond, the company's rules. 360 keeps no hold list of brokers today (§2.2); when it does, it is a rule of LOG-3 and so is run again here. | A, B, C |
| CHK-5 | Each posting was read again from its source inside the freshness window — when the list is first shown, and when a dispatcher opens the drawer, never on a timer (D-DSW33); the time of that read is shown. For an offer in mail, which cannot be read again, its message arrived inside the window, and that time is shown. | A |
| CHK-6 | Our own inputs are fresh: hours clocks under 15 minutes old, a position, a free time that is not a stale estimate, a McLeod mirror with a posting inside its measured limit (D-DSW100), and the truck's next commitment read again at that moment (RES-7). A stale input removes the proposal; it is never shown with a warning instead. | A, B, C |
| CHK-9 | The document: line haul plus accessorials equals the total, by the profile's own arithmetic (§2.1); the two reads agree; and a digital PDF's text layer agrees with them (the text-layer evidence every profile gets, §2.1). A field that fails is marked, not dropped. | B |
| CHK-10 | The broker is exactly one McLeod customer and each stop exactly one location, or the field is marked for the dispatcher. | B |
| CHK-11 | No order with this customer and reference exists in McLeod or as another draft. It runs when the draft is made, on the mirror, where a match closes the draft with a link (D-DSW32); and at approval, on McLeod itself (D-DSW76). | B |
| CHK-13 | The approval is on the draft's own record: a person allowed to give it, for this version of the draft. | B |
| CHK-14 | After each write the order is read back from McLeod and compared with the approved draft. A difference is a hand-off, never a second write. | B |
| CHK-15 | Where the document came from and whom it is for: the sender's verdict; the booking it matches or "no booking on record"; and the carrier it names, which must be our legal name and DOT number (D-DSW49). A failed or first-seen sender, a delivery place new for that customer, no booking, or another carrier's name makes the draft unverified (D-DSW47). | B |
| CHK-16 | The posting's phone and e-mail domain agree with the broker's contact of record or with our own past loads for it; if not, the proposal says so and shows the number of record (D-DSW48). | A |
| CHK-18 | Every night: 360's drafts and writes against McLeod's orders — created with no load in the mirror, sent or unknown too long, created and not assigned, an order of our integration user with no draft (D-DSW76). | B, nightly |

**How a check is independent** (D-DSW22). It reads the facts again and runs the rules again; it does not take
layer 3's word. That catches a stale input, a posting that changed, and a judge that altered the list. It does
not catch a mistake inside a rule, because it is the same rule: the rule's own tests and the replay against
what was really hauled (§5.8) are what catch that.

**What this guarantees:** no proposal that breaks a rule we wrote down; no figure the model invented; no order
written to McLeod that a dispatcher did not approve; no order written twice by 360 without a person deciding.

**What it cannot guarantee, and the plan does not claim:** that a posted load is still available when the
dispatcher calls; that the posted rate is the rate the broker will sign; that a broker with active authority is
honest; that a rule nobody wrote down was not broken. The first three are shown as what they are — the time of the last check; "posted rate, not agreed"; authority
status, and "contact not on file" where it is not (D-DSW48). Those words are also where our responsibility is
drawn: 360 proposes, and the carrier is still the carrier of record for anything a person books.

**Against fraud it does three things and no more** (D-DSW47 – D-DSW49): it says who really sent a document, it
says when a contact is not the broker's own, and it refuses one-step approval of anything it could not tie to a
booking a person made. It does not detect a forgery that comes from the broker's real mailbox with a real
booking behind it.

A second model reading the same document is used in one place only: the rate confirmation, as BOLs are read
twice today. A model checking a model's ranking is not a check and is not used.

---

## 7. Facts we do not have

Nothing in §9 is built on the expected answer to any of these.

| # | Fact | Who answers, and how | Blocks |
|---|---|---|---|
| U1 | Is McLeod's API (`/ws`) enabled on our 22.1, and do `PUT /orders/create` and `POST /dispatch/assign/{movementId}` exist there? Both are known only from another customer's public documentation, of unknown version (`MCLEOD-API-SURFACE-2026-11-19.md:5-9`). | McLeod; then MK0 discovery on our own `/ws/docs` (API Kit plan T-6) | every write |
| U2 | The fields an order needs: required fields, how stops, appointments, the rate, accessorials, reference numbers, commodity and equipment go in the body; whether `GET /orders/new` exists. No document of ours holds them. | our own `/ws/docs`; a create on a test company | DSW-B5 |
| U3 | Customers and locations through the API: search, create, what a create does when the broker or the stop is new to McLeod, and how a credit hold shows. Not in any document of ours. | our own `/ws/docs`; McLeod | DSW-B5. DSW-B2 matches customers and places in the mirror (RES-11) and does not wait |
| U4 | Does creating an order create its movement, and what ids come back? One order can be several movements (`LOADS-GO-LIVE-PLAN.md:674`). | test company | DSW-B5 |
| U5 | Does McLeod refuse or accept a second order with the same customer and reference? How do we search for one? In the mirror the broker's own number is `loads.broker_ref` (0749); how the API searches by it is not known. | test company | DSW-B5 |
| U6 | A write-capable test company. Asked for in the unsent draft; none exists (`MCLEOD-API-KIT-PLAN-V2.md:133`). | McLeod or Alex Tzakov | every switch above `off` |
| U7 | Alex Lockwood's written OK, now including order creation and assignment, and his conditions. His September terms were SELECT-only. | Alex Lockwood | every write |
| U8 | Price and limits: the quoted ~$750 a month was verbal; call limits are unknown; whether the "Order Creation" interface in McLeod's Innovation Hub catalogue (`MCLEOD-API-SURFACE-2026-11-19.md:100`) is available on 22.1, at what price, and whether using it needs a certified partner. | McLeod | Q-DSW6 |
| U9 | Does LoadMaster user security apply to `/ws` calls (API Kit Q-7)? | McLeod | the integration user's profile |
| U10 | What an API-created order sets off in McLeod: billing status, EDI replies, service-failure or audit records, who it shows as "entered by". | Alex Tzakov on the test company | the canary |
| U11 | McLeod's own entry time of an order against its pickup (confirms or corrects M4, M5). `orders.ordered_date` is already readable by the connector's lumper query. | one read-only query from the office network | nothing; orders §9 only |
| U12 | How a rate confirmation reaches us, by broker, and the share of loads McLeod creates from an EDI tender with no keying. **Measured for mail, 2026-12-09 (M29, M30):** 200 first-time messages a week in the seven mailboxes read, five senders 80% of them; 18% of new loads had one. The EDI share is still not known. | one read-only count on `edi_order`, from the office network or the API's own reads | how much of the freight flow B can ever draft |
| U13 | How well a reader reads our brokers' rate confirmations. There is no corpus: the copies are in dispatcher mailboxes (open to a worker since the 2026-12-09 re-ruling; Q-DSW2 still decides for this flow) and in McLeod Imaging (grant not run). | DSW-B0 | DSW-B3 |
| U14 | DAT: whether our plan includes API access, the Connexion service, a certification step, the search limit that applies to API use (its product schedule states 500 searches per user per month for DAT One, read 2026-12-08), and written terms for an AI reading the results. | DAT developer support and our rep, in writing | DAT adapter |
| U15 | C.H. Robinson: credentials, limits, sandbox. | CHR carrier rep | CHR adapter |
| U16 | Truckstop: API on our subscription, an Integration ID. | Truckstop | Truckstop adapter |
| U17 | Echo, Arrive, J.B. Hunt, ArcBest, Parade: whether a carrier API or partner access is offered to us. | each rep | those adapters |
| U18 | FMCSA's authority and bond lookup: the exact service, its key, its limits, its freshness; whether it gives the kind of authority, its age, the contact of record and when that contact last changed. | FMCSA's developer page | LOG-3's broker rule; CHK-4 |
| U19 | Who books and who keys, per dispatcher; how a dispatcher knows today that a truck is verbally booked; who covers weekends (M2). | the dispatch manager | §5 screens; Q-DSW5 |
| U20 | The cost of a judge's turn at our volume. Measured while the judge runs unused; not estimated here. | DSW-J1 | switching a judge to used |
| U21 | Whether the load-rates history backfill can run, and how far back it reaches. **Answered 2026-12-09 (M10):** it ran; the history reaches 2026-03. | — | — |
| U22 | How many active drivers hold each endorsement and a TWIC in `certifications`. **Answered 2026-12-08: none (M9).** What remains unknown is where the endorsements are recorded at all (the paper DQ file, McLeod, nowhere). | the safety office | lifting D-DSW14 |
| U23 | McLeod broker identity: whether McLeod's `customer` holds an MC or DOT number, and under which column. Our grant shows five columns. | Alex Tzakov | the broker rule, for brokers we already haul for |
| U24 | How our servers can reach McLeod's API without the office machine: whether the Cloud-Hosted form is available to a self-hosted LoadMaster 22.1 customer, what it costs, whether it carries order creation and assignment, and how it reaches our McLeod data; failing that, whether Direct-Hosted `/ws` may be opened to one outside address. | McLeod (first), then IT for the firewall only if the answer is Direct-Hosted | D-DSW15; every McLeod write and read through the API |
| U25 | How long each unit and each flow takes. One part is measured: a document read today takes 22 seconds at the median and 86 at nine in ten (M32). The known bound for a conversation is the engine's 120 seconds (E5). | the flow record, in Shadow (D-DSW19) | what a dispatcher sees after SIG-2; the search window of SIG-1 |
| U26 | Whether the mirror shows a McLeod load before it has a truck, and how many a day. **Partly answered 2026-12-09 (M18):** it does. How many a day is not measured. | one read of the mirror | SIG-7 |
| U27 | For each research unit, the share of trucks and drivers it answers "unknown" for today. A rule answers no on an unknown (D-DSW14), so this is the number of trucks flow A would show nothing for. Known so far: the trailer type is empty on 189 of 244 trailers (M20), 44 of 219 trucks have every fact at once (M26), and none of our open loads says which trailer it needs (M27). | DSW-S2a, read-only on production | which data is fixed first; whether flow A is useful before those fixes |
| U28 | Which rule inputs we keep history of. **Answered 2026-12-09 (M28, E48):** hours at any past moment can be rebuilt from the duty periods, kept 400 days; the trailer and drivers on a past load are on the load; positions are not kept (Samsara serves the trail on request); a trailer's past pairings and the equipment facts are not kept at all. So the replay proves the hours, time-window and commitment rules, and not the trailer rules. | — | — |
| U29 | Outside market data: whether any load source we license includes going rates and load-to-truck figures per lane, at what price, and on what terms beside an AI. | each source's rep, in the same message as U14 – U17 | MKT-4 |
| U30 | Whether our HERE plan returns toll costs for a truck route. Our request does not ask for them today. | HERE's documentation and our account | RES-25 |
| U31 | How many active drivers have a pay type and rate on file in 360 (typed in the roster only), and whether McLeod's pay tables can be read. **Answered for 360, 2026-12-09 (M14): none of 206.** McLeod's side is U47. | one read-only count; McLeod | RES-24; LOG-5's cost part |
| U32 | How many locations have enough measured stops — arrival and departure both present, neither equal to the appointment — for a usual wait to mean anything. **Answered 2026-12-09 (M15): 63 locations have ten or more — but most of those times are typed (M24, U57).** | one read on production (DSW-A0) | RES-17; LOG-17's dock time |
| U33 | The share of our loads in the last 30 days that touch California, Canada or Mexico. **Answered 2026-12-09 (M16): California 13%; Canada and Mexico none.** | one read on production (DSW-A0) | how much freight LOG-3's region rule would remove while the papers are not on file |
| U34 | Broker payment dates. McLeod's receivables are not readable by the connector's login; whether the API gives them is not known. | McLeod | RES-22 |
| U35 | How much each stage-2 angle is worth. Nobody has measured it. | DSW-S4's flow record (§13.3) | the order of §13's steps |
| U36 | How many loads a lane needs in a week before its figure is worth reading: the smallest count at which last week's figure was close to this week's. **Answered 2026-12-11 (M42):** 13 loads, on every rung. The pair of states (in a week or over four) and the three-digit postal area seldom reach it, and are dropped for Build 1, so the ladder is state, then fleet. Measured on loaded miles; measured again on all miles in the DSW-S0 replay | DSW-M0, read-only on production | every rung of §15's ladder |
| U37 | Each load source's written terms on three things: an AI reading its results, keeping figures derived from its postings, and using its postings as test fixtures. U14 asks DAT only. | each source's rep, in the same one message (DSW-0b) | DSW-S1, S3a, S3c's fixtures; MKT-2 |
| U38 | Inputs LOG-3 needs that no unit produces: a truck's and trailer's weight capacity, the trailer's length, which trucks run as teams. **Answered for 360, 2026-12-09 (M20, M25):** the columns exist and are empty; a team is the second driver on the truck or the load. Whether McLeod holds the weights and lengths is U55. | — | — |
| U39 | The basis on which a posted rate, a rate confirmation's rate and our own `load_charges` figure can be compared: all-in or line haul, fuel surcharge, which miles. D-RATE5 defines ours as total charge over billed miles. | the first source's real postings; DSW-B3 | LOG-5; MKT-10's band |
| U40 | The share of rate confirmations that name the truck or the driver. | the DSW-B0 corpus | D-DSW29 |
| U41 | The time from a rate confirmation arriving to its order appearing in the mirror. **Answered 2026-12-09 (M29):** the order came after the message on 251 of 304; half within 188 minutes, a quarter later than 15 hours. | — | — |
| U42 | Where a driver's return-to-duty status is held today and which reader Dispatch uses for the gate that "moved to Dispatch". **Answered 2026-12-09:** `returnToDutyBlocked` (D-DSW70). | — | — |
| U43 | Whether endorsements, TWIC or a passport are recorded outside `certifications`. **Answered 2026-12-09 (E51):** only as an applicant's declaration and a hazmat paper slot; neither is a certification, and D-DSW14 stands as written. | — | — |
| U44 | The hours-of-service model for a trip longer than a shift: which existing function plans resets and breaks, or none. **Answered 2026-12-09: none fits (§2.3); it is new, LOG-17.** | — | — |
| U45 | Routing and FMCSA calls per search, and their cost. | Shadow | the search budget (D-DSW34) |
| U46 | How long the connector can go without posting while McLeod is simply quiet, in office hours and outside them. Nothing records a read that changed nothing (E47). | the lane's own note of the newest posting, once a minute, for a week of Shadow (D-DSW100) | CHK-6's limit; RES-7 |
| U47 | McLeod: which field of an order can carry our draft's id and be searched by it (D-DSW76); whether `movement_assign` is safe to repeat; whether an API-created order can be voided through the API; which movement is assigned when an order has several; whether payment dates and pay tables are readable. | McLeod, in the one message (§8) | D-DSW31; ACT-5's risk class; RES-22, RES-24 |
| U48 | Whether dispatchers will mark a proposal called or booked. §11's "shown → called → booked" and D-DSW29 rest on it. | DSW-S5 | RES-27; MKT-12 |
| U49 | Which geocoder these units may use. **Answered 2026-12-09 (E46):** none is needed for Build 1 — McLeod's own stop coordinates and the open city table — and none is called (D-DSW99). | — | — |
| U50 | Whether the mail reader can read a message's authentication result. **Answered in part, 2026-12-09:** Microsoft's interface returns a message's headers when they are asked for by name, under the reading permission the gateway is designed to hold; asking is a tenth kind of request in a list that is closed by a test (E42). Not known: whether mail reaching this tenant carries the verdict line. | one real message, read when the request is added | CHK-15's verdict; a gate on DSW-B4, not on Shadow |
| U51 | Whether the company operates under more than one authority or McLeod company. | the owner | CHK-15's authority check, which answers unknown until then; a gate on DSW-B4, not on Shadow |
| U52 | How the office really works, asked once of the dispatch manager (§8): how a load is booked, by share — phone, a bid in a portal, book-now, a tender; who signs a rate confirmation and how; where "we are set up with this broker" is recorded; whether receivables are factored and who approves a new broker's credit; which brokers have blocked us; whether drivers accept tracking on a phone; how many owner-operators and leased drivers there are and whether they may refuse a load; the trucks' governed speed; relays and drop yards. | the dispatch manager | D-DSW55; RES-13; D-DSW67; JDG-2 |
| U53 | The share of loads with more than one rate confirmation before pickup, and how a cancellation arrives. | the DSW-B0 corpus | D-DSW54 |
| U54 | What drawing a PDF in a child process costs in memory and seconds. The library's settings are known (E45). | DSW-R0, in a container | D-DSW60; the lane's memory limit |
| U55 | Whether McLeod holds each trailer's length, capacity and empty weight, each truck's empty weight, and an owner-operator flag, and whether the connector may read them. | Alex Tzakov, or McLeod's API reads | D-DSW71 |
| U56 | Per source: the share of postings with no rate; and posted rate against the rate signed for the same load. | Shadow | D-DSW69; LOG-5 |
| U57 | Whether a real arrival and departure can be measured for a stop. **Answered in part, 2026-12-09 (M31, E48):** from the drivers' logs, for 84% of stops, to within the log's own periods; not from positions, which 360 does not keep. | Samsara's trail for a sample of stops, on request (DSW-A0) | RES-17; how good LOG-17's stop time is |
| U58 | How many loads really hauled LOG-17's model refuses, by rule, at each of the three stop times of §5.10. A refusal by the cycle rule is listed apart until U63 says that driver's log day is placed right. | replay in DSW-S2, on the duty periods since 2026-04 | what the safety office signs (Q-DSW26) |
| U59 | What the safety office holds: whether the carrier hauls placarded hazardous materials at all, and under which registration; which trucks and reefer units may run in California; whether any driver runs under the short-haul exception; which licence restrictions drivers hold. | the safety office, asked once (§8) | D-DSW14; Q-DSW29; LOG-3's region rule; D-DSW70 |
| U60 | How many postings a search returns, per source, and how many survive the cheap rules. It drives storage, reader cost, routing cost and waiting time, and nothing here assumes it. | the first week of outside postings in Shadow (DSW-S4, Build 3) | D-DSW75's row budgets; D-DSW78; Q-DSW31 |
| U61 | How long a judge's call or conversation takes and what it costs, for JDG-1 – JDG-4. | replay, before each is switched to used | the deadline a judge must answer inside (D-DSW89); EF4's share for JDG-2 |
| U62 | What the orchestrator asks of a key the runner does not run, and of a caller that is not the runner. **Answered 2026-12-09 (E36 – E39):** a listed key needs a full runtime and has settings; an unlisted key can be read and cannot be switched; the outbox belongs to a run. | — | — |
| U63 | Where each driver's log day begins — the home terminal's time zone and its starting hour — which decides the midnight at which cycle hours come back. | Shadow, once Samsara's figure is stored (O12): 360's figure for tomorrow against it, driver by driver, for a week (§5.10) | LOG-17's cycle rule; until it agrees for a driver, that driver's cycle answer is unknown |
| U64 | How late the newest stored duty period is, between two runs of the collector. **Measured 2026-12-10, read-only on production:** `sync_hos` ran at 02:12, 08:10 and 14:13 UTC, one run every six hours taking three to four minutes. At 17:31 the newest stored period had started at 14:11 and was written at 14:15, so it was 3 h 20 min late. Just before the next run it is about six hours late. No period was left open. | one read in DSW-S2a — **answered** | **today's part of the cycle comes from Samsara's clock** (`driver_hos_clocks`, every five minutes, and from 0761 its time tomorrow), and the stored periods only for the days before today. A period read from the store can be up to six hours behind the driver. |
| U65 | Which trailer a load needs when none is assigned yet. The mirror's field is the assigned trailer's (E49), McLeod's own field is filled on 5 orders, and the customer does not tell (M33). Candidates not yet read: the order's temperature and commodity fields in McLeod, and the equipment line of the rate confirmation flow B reads. **The mirror's half, measured 2026-12-10, read-only on production:**
- The mirror holds no temperature at all. Its movements' `trailer_type` is filled on 75 movements in 90 days; the assigned trailer's type is on `loads.equipment` (M33).
- Of 12,707 McLeod loads delivered in 90 days with that type, 3,379 (27%) carry a commodity: 65 different words.
- Only 715 of those 3,379 carry a word that ran on one trailer type at least 95% of the time, and 645 of the 715 are one generic word. The most common word ran on the leading type 59% of the time.
- 31 of the 39 loads uncovered at the time of the read carry a commodity.

So **the commodity does not tell the trailer**, any more than the customer does (M33). What is left is McLeod's own order temperature, which is not mirrored and is read only through the API, never by SQL (D-DSW15), and the rate confirmation's equipment line (DSW-B3). | DSW-S2a: what the mirror and McLeod's order carry on the open loads of M27 (**the mirror's half answered: no**); DSW-B3: the rate confirmation's equipment against the trailer that hauled | the trailer rule on our own loads; DSW-S5 |
| U70 | What the load-board mail holds: of the 1,401 messages counted in a week (the broker-mail plan's F6), how many state a load we could take and with which fields; the rest are counter-offers and lane notices. | the first week of DSW-S8 in Shadow | RES-29; how much freight mail can bring |
| U71 | How often a broker moves a time when asked, and how far. M40 cannot say. | the dispatchers' recorded answers, from DSW-S5 on outside loads | RES-30; the reach of §17 |
| U73 | How often LOG-18 passes over a requirement word inside an absence phrase ("non-hazmat", "no tarps") that RES-9 read as a requirement of the same posting — the talk-out route the phrases leave open (MAIN's ruling on RULES Q1, 2026-12-11). Either finding removes the pair, so nothing is shown wrongly; the count says whether the phrases are safe to keep | Shadow: LOG-18's `passedOver` against RES-9's requirements, per posting, from DSW-S3c on outside postings | LOG-18's absence phrases |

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
  and U23 as read-only questions answered in the same visit.
- **How D-DSW15 changes the three lists above** (2026-12-09). McLeod's message gains U24 as its first question,
  and asks McLeod, not us, to stand up the test company (U6) and to say what a created order sets off (U10).
  If U24 comes back (a), nothing in this plan is asked of Alex Tzakov: U12 and U23 are read through the API's
  own order and customer reads, U11 stays open, and the Imaging grant is not needed by this plan (D-DSW97).
  If it comes back (b), one item goes to IT and no other: admit one address to one port. Alex Lockwood's
  written OK (U7) is a separate matter from the network path and is Q-DSW10.
- **Microsoft 365 admin:** nothing new from this plan. The mailboxes D-DSW97 reads are already read; the
  mailbox scope IT owes is the mail reader plan's own ask (D-BMR16), and flow B does not wait for it (Q-DSW2).
- **Load sources:** the research doc's LS0 list, one message per company — CHR credentials; DAT service account,
  Connexion, certification, limits and AI terms in writing (U14); Truckstop Integration ID; the API question to
  Echo, Arrive, J.B. Hunt and ArcBest; the partner application to Parade. Each message
  also asks whether a key is bound to an address (D-DSW80), and U29 and U37 (market data; terms for an AI, for derived figures and for fixtures), so that no source
  is asked twice. The McLeod message, if it has not been sent, gains U47 and U34.
- **The dispatch manager**, once: U19 and U52; the heaviest load and the trailer length per trailer type
  (D-DSW71); the dates the market turns on every year (D-DSW72).
- **The safety office**, once, when the replay is done: U59; the hours model of §5.10 to read and sign, with
  what it would have refused, and what holds a driver from dispatch (Q-DSW26); how long dispatch records are kept (Q-DSW28).
- **McLeod, added to the one message:** an integration user limited to creating and assigning an order and the
  named reads; restricting the key to one address; the token's lifetime and how it is revoked (D-DSW62); whether a key is bound to an address (D-DSW80); which
  field of an order can carry our own reference and be searched (D-DSW76); what
  an order needs for a stop — a location code or an address (U3).
- **The owner:** nothing for Build 1 (D-DSW101); the rest
  of Q-DSW1 – Q-DSW40 as each build reaches it; the go-live contact (API Kit Q-9);
  dispatcher logins and their McLeod links (M7), since an approval needs a person.

---

## 9. Steps

`Gate` is what must be **true and recorded**, not expected. Lanes: **0** outside asks · **F** foundation ·
**B** booking · **T** McLeod transport (the API Kit plan's rows) · **S** search · **P** planning and data fixes · **J** the judges. **R** is running it: the lane, the alarms, the rehearsal and the reconcile.
Later sections add **A** (§13.3), **M** (§15.4) and **G** (§16.4). In a `Gate` cell a bare step name (F1, S2a)
is that DSW- step; an engine finding is always written EF.
`Units` names what the step builds, from §5 and §6; a unit is done when its proof in §5.8 is in the PR.
A step that adds a table is two merges on separate nights, the migration first (D-DSW86).

| Step | Lane | What | Units | Gate |
|---|---|---|---|---|
| **DSW-0a** | 0 | The McLeod message, rewritten; the message to IT on hold. **Done 2026-12-09**; the owner sends it | — | — |
| **DSW-0b** | 0 | Load-source access requests (LS0), one per company; owner sends | — | — |
| **DSW-0c** | 0 | Read-only answers we can get ourselves. **Done 2026-12-09** for U28, U41, U43, U49, U62 and the measurable halves of U12, U50, U54 and U57 (§1.8, §2.6); U26 and U31 – U33 the same day (§1.6). Left: U11 and U12's EDI count, only from the office network or the API, and not asked there while U24 is open (D-DSW15) | — | — |
| **DSW-F0** | F | Platform groundwork: partition creation for any declared table; a purge that keeps up with a days-retention table; the health check on the oldest posting (D-DSW75, E28) | — | — |
| **DSW-R0** | R | The `dispatch` lane and its container, with its claim loop; the reader's real peak and a child process's cost measured in a container first, and the lane's memory limit set from them inside the server's headroom (D-DSW60, D-DSW73, D-DSW93) | — | the rules of `docs/WORKER-DEPLOYMENT.md`; Q-DSW33 (2) only if production must grow |
| **DSW-R1** | R | Metric lines, alarms and the runbook (D-DSW83) | — | R0. Q-DSW34 before Build 3 |
| **DSW-R2** | R | The simulator source and the simulator McLeod endpoint; the lane on in staging; the failure drills (D-DSW84) | — | R0 |
| **DSW-R3** | R | The nightly reconcile and the restore procedure (D-DSW76) | CHK-18 | B2 |
| **DSW-F2** | F | The thin path: each flow end to end against the simulators — first in containers on a build machine, then on staging — with the simplest honest version of every unit, before any unit is wired into a flow in its full form (D-DSW91). Its draft, approval and simulated order live in the flow record; it adds no table | stub versions only — among them ACT-3, ACT-5, ACT-6, CHK-13, CHK-14 and CHK-18, each built in full in its own step | F1; R2. It also measures the delay Q-DSW17 is ruled on (D-DSW96) |
| **DSW-F1** | F | The unit contract (name, version, input, output or `unknownWhy`) and the flow record: three tables, row level security on, unit runs append-only (D-DSW16, 18, 19, 46, 75); the job that runs a flow (D-DSW27); the three flows' keys declared and read as D-DSW96 states; the tables in `loads` with their lifecycle (D-DSW95) | — | F0; R0 |
| **DSW-E1** | F | The single-question test kit moved out of the ads module to a shared place, unchanged (EF2) | — | — |
| **DSW-P0a** | P | The board's free time, put right: rest already taken is credited, and a team's two clocks are no longer added together (§2.3). Owned by the dispatch board plan (Q-DB4); this plan waits for it and does not build it (O4) | feeds RES-1, RES-3 | that plan's step |
| **DSW-P0b** | P | Trailer type: map McLeod's codes that have one meaning; list the rest for the office. Owned by the McLeod field-gap plan (D-FG12); this plan waits for it (O4) | feeds RES-2 | that plan's step; the office's answer on `V` |
| **DSW-P0c** | P | Load-rates history backfill. **Done** — it had already run (M10) | — | — |
| **DSW-S2a** | S | The truck and driver research as units over the existing readers; the reader that lists uncovered loads (E49); Samsara's two cycle fields asked of the collector (O12); then U27 measured on production, read-only; U64; U65 | RES-1 – RES-7 (RES-2 complete only after P0b; RES-7's draft half after B2) | nothing for the readers and U27; F1 before they write to the flow record |
| **DSW-S2** | S | The rules and the arithmetic as shared pure functions, used by flows A, B and C alike; LOG-17 built from §5.10 and replayed; the route request for distance and time only, with a time limit (D-DSW99) | LOG-3 – LOG-6, LOG-17, LOG-18; CHK-4, CHK-6 (the same rules and reads, run again); the code rule that orders loads and chooses a truck (D-DSW89) | S2a; U58 measured in this step. The hours model's signature (Q-DSW26) and P0a gate leaving Shadow, not this step |
| **DSW-S0** | S | Flow A on our own open loads with no truck, ordered by code and shown to nobody yet, each rule's answer kept as yes, no or unknown (D-DSW98): the detector, the search plan, source zero, routing, our own history on the lane, the would-be list (D-DSW66) | SIG-1, SIG-6, LOG-1, LOG-2 and the `ExternalLoad` contract, RES-8 `source_own`, RES-12, RES-14, CHK-1; the proposals table, kept as D-DSW56 (b) states | S2a, S2; F1. No licence, no credential, no outside answer |
| **DSW-B0** | B | The door for a rate confirmation: the third purpose, the database's naming of a message, the fetch and the mover (D-DSW97, O10); the corpus that builds itself from the first weeks' documents, held in private storage, never in this repository (D-DSW44), each paired with its keyed order; U40, U53 | SIG-3 | R0 |
| **DSW-B1** | B | Profile `rate_confirmation` in document reading and everything a profile is made of (E44): the page class, two readers, its own arithmetic (§2.1), its fixtures under the fixtures gate (§5.9). Built and baselined on planted documents; measured on real ones in B3 | RES-10, CHK-9; the careful opening of an outside PDF (D-DSW60) | E1; one profile shared with the lumper and broker-mail plans (O1) |
| **DSW-B2** | B | The draft: shared contract, `load_order_drafts` (new table, row level security on), customer and location matching from mirror data; the broker's-number match reused from the broker-mail door, not built again (O2); the hand-off action | RES-11, RES-28, LOG-7, ACT-3, ACT-7, CHK-10, CHK-11, CHK-15; versions and approvals append-only and hashed (D-DSW51), keyed by customer and broker's number (D-DSW54) | F1 |
| **DSW-B3** | B | Flow B in **Shadow**: the would-be draft, kept in the flow record and shown to nobody (D-DSW28), against the keyed order, field by field, daily | flow B to ACT-3 | B0, B1, B2; R1 |
| **DSW-B4** | B | The approval screen on an existing page, with the design check (desk and phone, in the PR); flow B switched on to the draft for the pilot — read and corrected, not yet sent | CHK-13; the approval permission in the catalogue (E16); the screen's minimum and the time-to-approve record (D-DSW53) | Q-DSW5; Q-DSW16; Q-DSW17; Q-DSW20; Q-DSW23; Q-DSW25; B2; B3's run with no unmarked error over the length Q-DSW19 sets (D-DSW90); U50 read on a real message; U51; Q-DSW31 |
| **DSW-T** | T | The McLeod write pipeline and its sender, for the route U24 settles (D-DSW15); the key's sealing, rotation and revocation written first (D-DSW62); the API Kit rows that do not depend on the route as that plan orders them | — | U1, U6, U24; Q-DSW10 |
| **DSW-B5** | B | Operations `order_create`, `movement_assign` in the write pipeline; look-up before create; read-back after | ACT-5, ACT-6, CHK-14 | the pipeline's switches merged; U2 – U5 and U47 answered on our own docs; Q-DSW3; Q-DSW15 |
| **DSW-B6** | B | Proving run on the test company; then §3's replacement texts appended | — | U6, U10; Q-DSW10; B5 |
| **DSW-B7** | B | Canary (named trucks, named customers) → live | flow B whole | B6; R2's drills run; R3; Q-DSW32; the bar of Q-DSW19 met on B3; Q-9 contact; flow B's pilot, by approver (Q-DSW20) |
| **DSW-S1** | S | The first outside source: per-company credentials, its adapter under the one contract (D-DSW80) | one outside RES-8; the search budget and the job's ceilings (D-DSW34, D-DSW64); the credential as D-DSW61 states it | the first source's credentials and its written terms in hand (U15 or another; U37); S0 |
| **DSW-S3a** | S | The posting reader with its fixtures and baseline | RES-9 | E1; S1 |
| **DSW-S3b** | S | The broker's file | RES-13 | U18 for its FMCSA half |
| **DSW-S3c** | S | `load_search` on outside postings, ordered by code: the checks an outside posting needs | CHK-5, CHK-16; LOG-18 and LOG-3's broker rule in the flow | S0, S1, S3a, S3b, S7's pure half; Q-DSW19 for what its replay is scored against |
| **DSW-S4** | S | Flow A in **Shadow** (nothing shown): would-have-shown against actually booked, scored both ways (D-DSW98); D-DSW21's number; the mirror's quiet stretches (D-DSW100). In Build 1 on our own open loads; again in Build 3 with outside postings | flow A | S0; R1. For outside postings: S3c, and EF7 before the reader runs on real postings. Not gated on flow B: in Shadow nothing is shown and no draft exists (D-DSW28) |
| **DSW-S5** | S | The drawer section with SIG-2's button and the truck hold (D-DSW68), with the design check; the screen's record | SIG-2, ACT-1, ACT-2 | S4 has met this plan's bars (D-DSW90, D-DSW92); the hours model signed (Q-DSW26); the trailer a load needs on record (U65); the loads feed's checkpoint before anything is shown outside office hours (D-DSW100); Q-DSW17; flow B on to the draft (DSW-B4), with trucks confirmed by people (D-DSW2, D-DSW29); P0a and P0b done (§2.3); U18 for the broker rule and CHK-16 (Q-DSW21); the coverage of D-DSW92 (Q-DSW36); Q-DSW7; Q-DSW16; every general rule has data or a company rule behind it (D-DSW71); Q-DSW29. For our own loads only (DSW-S0) the broker gates do not apply |
| **DSW-S6** | S | Further sources, each as its access arrives, in §5.11's order | more RES-8 | each source's written terms |
| **DSW-S7** | S | Flexible times: the three answers and the question to ask, pure and tested at each boundary; the broker's answer recorded on S5's screen and read back | LOG-19, LOG-20, RES-30 | S2 for the pure half (LOG-19, LOG-20). For RES-30: S5, whose screen records the answers; until then it answers unknown. Q-DSW40 before a moved time is shown |
| **DSW-S8** | S | Load offers from dispatchers' mail, read from the broker-mail plan's records as one more source, in Shadow | RES-29's records in flow A | S0; that plan's offer records on (O3, X-21). Shown only through S5, with an outside posting's gates |
| **DSW-P1** | P | `truck_planning`: a truck proposed on the draft by the code rule. First in Shadow (D-DSW12): on each of B3's would-be drafts, the truck the rule would choose against the truck the dispatcher assigned | SIG-4, ACT-4 | S2; B2; B3. Shown only once the hours model is signed (Q-DSW26) |
| **DSW-P0d** | P | The remaining dispatchers' McLeod codes linked to their 360 logins, from the dispatch manager's list (D-DSW94) | — | that list |
| **DSW-J1** | J | The load ranker: card, prompt, replay fixtures; one call, joined unused, beside the code rule (D-DSW89, D-DSW115) | JDG-1, CHK-2 | S0; E1; D-DSW120's three things. Switched to used on D-DSW89's bar, after S4 |
| **DSW-J2** | J | The truck planner, the same way | JDG-2 | P1; J1's CHK-2; EF1, EF4; Q-DSW22 |
| **DSW-J3** | J | The search strategist, joined unused (D-DSW113) | JDG-3 | S0; J1's CHK-2; M1 for the areas' positions; D-DSW120's three things. Switched to used on D-DSW21's number |
| **DSW-J4** | J | The load analyst, joined unused | JDG-4 | J1; S3c |
| **DSW-J5** | J | The learning coach | MKT-14 | S4; M1; S5's record for what was dismissed and why |
| **DSW-P2** | P | Re-plan rows on the Follow-ups desk | SIG-5, SIG-7 | P1; P0a measured again; the dispatch board plan's own step for an uncovered load, so it is built once (O4) |

**The four builds** (D-DSW91). A build's bar is met and recorded before the next is switched on.

| Build | What a person sees | Steps | Its bar |
|---|---|---|---|
| **1** | nothing | E1, F0, R0, F1, R1, R2, F2; S2a, S2, S0, and S4 on our own open loads; B1, B2, then B0 and B3. Beside it, in Shadow and off its bar: M0, M1, J1, J3, S7's pure half; S8 once the mail plan's offer records exist | the thin path runs in staging with its drills; no unmarked error on the fields of D-DSW90 over the run Q-DSW19 sets; every planted violation refused; coverage measured (D-DSW92) |
| **2** | the pilot's dispatchers see drafts they can correct, our own open loads in a truck's drawer, and a truck proposed on each draft | B4, S5 for our own loads, P1, P0d; G1 and G2 for the settings that exist by then | coverage at the owner's figure (Q-DSW36); drafts opened and corrected by the pilot (D-DSW94); the time-to-approve record in place (D-DSW53) |
| **3** | an approved draft becomes a McLeod order; loads from the first outside source | T, B5 – B7, R3; S1, S3a – S3c, S7, S4 again, S5 for outside postings and offers, S6; J4; P2 | the proving run on McLeod's test company; the reconcile clean; the reader's bar on planted postings (Q-DSW19); each source's written terms |
| **4** | the same screens, a better order | J1, J3 and J4 switched to used; J2; J5 | each judge's own bar (D-DSW89) |
| **Parked** | — | A1 – A6; M2 – M5; stages 3 and 4 | started only after Build 3 met its bar; the order inside stage 2 is taken from what Shadow shows (U35) |

**What can be built, and what each part waits for** (D-DSW101).

| | Steps | Waits for |
|---|---|---|
| Nobody | DSW-E1; DSW-F0; DSW-R0 and its measurement in a container; DSW-R1; DSW-R2 with its drills on staging; DSW-F1; DSW-F2, in containers and then on staging; DSW-S2a; DSW-S2 with the hours model and its replay; DSW-S0, then DSW-S4 on our own open loads; DSW-B1 on planted documents; DSW-B2; DSW-B0, then DSW-B3 on real rate confirmations (Q-DSW2 and Q-DSW24, ruled 2026-12-09); DSW-M0 and DSW-M1; DSW-J1 and DSW-J3, unused; DSW-S7's pure half | — |
| The owner, before anything is shown | DSW-B4 and DSW-S5 (Q-DSW5, Q-DSW7, Q-DSW16, Q-DSW19, Q-DSW20, Q-DSW23, Q-DSW25, Q-DSW29, Q-DSW31, Q-DSW36; U51; Q-DSW21 for an outside posting) | those questions |
| The safety office and the dispatch manager, before anything is shown | the hours model's signature with its replay in hand (Q-DSW26); the company rules of D-DSW71 | U52, U59 |
| The coordinator of the orchestrator plan | before Build 2: a flow's switch and what carries its acts (Q-DSW17). Later: flow C's judge (DSW-J2) and where the three flows are listed. Told: flow A's judges are single calls (D-DSW115) | Q-DSW17; EF1 and EF4 as steps there |
| Other plans | DSW-P0a, DSW-P0b; the loads feed's checkpoint; the write pipeline; the records of load offers in mail (DSW-S8) | O1, O2, O3, O4, O6, O11 |
| Outside parties | any outside search (a source's credentials and terms); any McLeod write (U1, U6, U24, U47); showing a load's broker (U18) | §8 |

**Named in this plan and not designed.** None of these may be built from its one-line description; each is
designed in its own step first.

- **LOG-11**, the load after next: it needs a search per candidate, which a pure unit cannot make, and a budget.
- **LOG-13**, the whole fleet at once: one flow job is one truck; this needs a pass over a company.
- **Market posture** (D-DSW42).
- **How the code rule weighs a soft fact** — a destination's trend, a facility's wait, a driver's record —
  against rate per mile. Until it is designed from Shadow's evidence, such facts are shown and not weighed.
- **Stages 3 and 4** (§14).
- **The hand-off between flows:** which record links flow B, flow C and flow B again, and which job owns the
  draft once flow C has answered. Written in DSW-F1.

**What two weeks cannot contain, whatever we build:** any McLeod write (U1, U6, U24 and a proving run), and
any search on a source that has not given us a credential. The owner's "couple of weeks" can hold the first row
of that table whole, the thin path on staging among it, and the start of
both Shadow runs. How long Shadow then runs is arithmetic on the error rate he accepts (D-DSW90): two to three
weeks for the looser bar at today's mail. It is not a date this plan can give for Build 2, and Build 3 waits
on parties who have not answered.

**The order inside Build 1, and why.** The lane with its measurement (R0), the groundwork (F0) and the flow
record (F1) first, then the simulators (R2), so that the thin path (F2) can run on staging as soon as the lane is there: the
joins are proven before any unit is deep. Beside them: S2a's readers with their measurement of U27, whose
number says which data gaps leave trucks with nothing shown; then S2's pure rules and the hours model, whose
replay against loads really hauled since April is the first proof that the rules agree with what the fleet
does — and is what the safety office reads before it signs. Then flow A in Shadow on our own open loads,
which needs nobody. Flow B's reader is built on planted documents meanwhile and meets real ones the day DSW-B0 is live.

**Where it is checked.** Staging has no McLeod feed (`MCLEOD-API-KIT-PLAN-V2.md:153-155`) and runs no scheduled
work, so it is given the dispatch lane and two simulators (DSW-R2): the thin path and the failure drills run
there. A rule's correctness is checked by replay in CI; a flow's, by Shadow in production.

---

## 10. Open questions for the owner

| # | Question | Recommendation |
|---|---|---|
| Q-DSW1 | If Alex Lockwood asks for it: your own sentence reversing "McLeod is where a load is created, dispatched and changed". | Give it when asked; the 2026-12-08 confirmation is on file meanwhile. |
| Q-DSW2 | May the mail reader fetch the PDF of a rate-confirmation message from the seven dispatcher mailboxes it already reads, under a purpose of its own and the tests of D-DSW97 — and does that start now, or when IT has applied the mailbox scope (about 2026-12-28 at the earliest)? Today the reader takes no attachment from a dispatcher's mailbox (X-13), and it signs in with a registration that Microsoft lets into every mailbox; your approved list and our code are the limit (E42). How long such a document is kept while nobody acts on it is set with the same answer (D-DSW56); whether the model may read it is Q-DSW24, asked with this. | **Ruled 2026-12-09: yes, starting now, in Shadow only** — the owner's words are at the top of this file. As recommended: the same list and the same code already limit what is read, the tests are run in the database before any fetch, and nothing read is shown to anyone. Kept for the length of the Shadow run. The other choice costs three weeks and changes nothing in the design. Reading the other eleven dispatchers' mailboxes is a separate, later ask (D-DSW90). |
| Q-DSW3 | May the order 360 creates carry the agreed rate and accessorials? D-MK5 forbids money writes; an order with no rate leaves billing to key it. | Yes, as a field of the order, read from the document and approved by the dispatcher; D-MK5 stays for everything else. |
| Q-DSW4 | Load rates are hidden from dispatchers in 360 today (`dispatch.load_rates` is admin-only, D-RATE6). May a dispatcher see the rate on the draft of a load they booked? | Seeing a draft's rate is part of the permission to approve it (Q-DSW20): a person cannot approve a rate they cannot see. "Their own drafts only" would be an exception beside the permission catalogue (X-10). Everything else about rates is Q-DSW16. |
| Q-DSW5 | Where does a draft wait for approval? | On the Loads page, as one more queue beside the existing ones, and on the truck's drawer; decided with the design reference, not here. |
| Q-DSW6 | Build the rate-confirmation reader ourselves, or buy McLeod's partner product? | Decide when U8 is answered. Build B0 – B3 meanwhile: they need no outside party, cost only model reads under their own cap (D-DSW78), and give the number that makes the comparison honest. |
| Q-DSW7 | Which trucks are the pilot? The pilot list is by truck; there is none by dispatcher (E7). | The trucks of two dispatchers who use 360 weekly (M7), named by the dispatch manager. |
| Q-DSW8 | After 360 creates and assigns an order, does it also Send it to the driver? | No: D-LMR5 stays, and one driver has the app (M8). Revisit when the driver app is in drivers' hands. |
| Q-DSW9 | No driver has an endorsement or TWIC on file in 360 (M9). Who records them, and from what paper? | The safety office enters them on the driver's file from the CDL copy already held; until then hazmat, tanker and TWIC loads are left to the dispatcher (D-DSW14). |
| Q-DSW10 | Two things D-DSW15 leaves open. (1) Is Alex Lockwood's written OK still required before 360 writes to McLeod through the API, or is that the owner's decision alone? He set the 2026-09-24 terms for the SQL login and the office machine; the API is a product the company bought from McLeod. (2) Do the API Kit plan's own writes (stop times, papers, hire, medical card) move to the same direct route? | (1) The owner decides, and IT is told in writing what 360 will write and through what, so nobody learns it from an audit log. (2) Yes, one route for every write; two routes is two things to keep working. Both wait for U24. |
| Q-DSW11 | Where does the office record what a driver will not or may not run (a region, a city, team only), and who keeps it? Nothing structured holds it today; notes are free text. | On the driver's file, as a short list a dispatch manager keeps. Until that list exists RES-19 is not built. Once it exists, an empty list is an answer and a listed restriction removes the load (D-DSW14). |
| Q-DSW12 | Which customers and lanes are commitments we cover before spot freight, and how many loads a week? 360 holds only the customer's name on each load. | The dispatch manager gives the list once; 360 shows beside it what history says we actually haul, so the list can be checked. |
| Q-DSW13 | Who records each truck's California emissions status and each driver's and truck's border papers, and from what document? None is on file. | The safety office, on the truck's and driver's file, from the certificates already held. Until then such loads are left to the dispatcher (D-DSW14); U33 says how much freight that is. |
| Q-DSW14 | Who may change the dispatch settings of §16 — the company rules, the market posture and the temporary overrides — where do their cards live, and what is the longest a temporary override may run? The workers' switches are the admin's alone today. | The switches stay the admin's. The dispatch manager sets the rest, under a permission in the role matrix, with every change audited. The Automations page is the admin's alone (X-12), so the cards live in their own section of the existing Settings page, opened by that permission. No length is recommended for an override: nobody has measured one. |
| Q-DSW15 | A load is already booked by phone, and 360's own check on the truck says no — no endorsement on file, a stale clock, a trailer code with no meaning. What may the dispatcher do? | (a) 360 creates the order without the assignment, and the dispatcher assigns in McLeod as today. Not (b) an override with a reason: 360 would then write an assignment it could not verify. Never (c) refuse the order: the load is booked. One exception to (a): when the rule that failed is hours, the medical card, the licence or the dispatch clearance, the case also goes to the safety office — a carrier may not permit a run it has computed to be a violation, and 360's record would show that it had (D-DSW56). |
| Q-DSW16 | May a dispatcher, and a model, see figures that come from our own paid rates — a lane's band, "what we were paid here before"? Load rates are withheld by the server from everyone without `dispatch.load_rates` (D-RATE6, D-RATE7). | A person without that permission sees the position only — below, inside or above the usual — and no figure. The model is given the position, never a dollar figure. Holders of the permission see the figures. Two things the owner should know before ruling: a person who sees posted rates and the position for each can work out the band's edges over a few postings, and on a busy lane that band is close to one customer's rate (M13); and the document reader necessarily reads the agreed rate on every rate confirmation. |
| Q-DSW17 | For the coordinator of the orchestrator plan, before Build 2: how does a flow get a switch a person can turn, and what carries its acts — (a) each flow listed as a worker with the code rule alone, one run for each act, or (b) a key with a switch and no runs (D-DSW96)? Build 1 needs neither. | (a), if the thin path's measured delay from an approval to its write meets Q-DSW31's target: it changes nothing in the engine and reuses its outbox and its proven approval. (b) otherwise, with its price named: a second outbox and a changed rule in the settings routes. |
| Q-DSW18 | `docs/SILVICOM-360.md` asks for a product decision before a plan for a feature it does not list. | **Recorded 2026-12-09 as D-S360-10**, in the owner's words of 2026-12-08; the owner strikes or rewords it there if it says more than he meant. |
| Q-DSW19 | The bars, for the coordinator of the orchestrator plan and the owner: what flow B must reach against the keyed order before a draft is shown, and before it may write (it has no judge, so the orchestrator's labelled set does not fit); how many hazmat, tanker and TWIC mentions the posting reader may miss on planted postings; how large the rate-confirmation corpus and the Shadow run must be, which follows from the error rate the owner will accept (D-DSW90); and what the outcome label is for a load search. | Not recommended here: these are numbers this plan must not invent. Each is set after its first measurement in Shadow is on the table, and none is needed to start Build 1 — only to end it. What each choice costs in weeks is in D-DSW90. |
| Q-DSW20 | The permission to approve an order draft: its name in the catalogue, which roles hold it at the start, and whether holding it is the pilot for flow B (the pilot list is of trucks, and a rate confirmation has none). | One new permission, off for every role but admin, switched on per role by the admin. Whether a role is fine enough for a two-dispatcher pilot is read from the catalogue before DSW-B4. |
| Q-DSW21 | A posting's broker cannot be checked — the FMCSA lookup is not set up, or the broker cannot be identified. Is the load left out, or shown marked "authority not checked"? | Left out, once the lookup exists; so the lookup (U18) is a gate on showing any outside posting (DSW-S5), not on Shadow. |
| Q-DSW22 | May a driver's safety and on-time record (RES-18) weigh in which truck is proposed for a load? | The owner's to rule; it touches how drivers are treated. Until ruled, RES-18 is shown to the dispatcher and not given to the judge. |
| Q-DSW23 | One approver, or two? The AI platform plan says an irreversible outside write needs a second approver, and money defaults to one (X-18). D-DSW3 asks for one. | One approver for a verified draft that matches its document. A second person when the rate, the customer or the delivery was changed by hand, or the draft is unverified (D-DSW47). |
| Q-DSW24 | May these be sent to the model? (1) A rate confirmation as a picture: it carries broker staff names and phones, often our driver's name and cell, a signature and the rate. (2) Mailbox attachments, to decide whether they are a rate confirmation. Standard processing was ruled for the carrier's own operating data (X-19). | **Ruled 2026-12-09 for (1), with Q-DSW2**, for rate confirmations from the seven mailboxes, in Shadow. As recommended: yes to (1), for documents that passed D-DSW59's tests, under the same processing terms. (2) only after those tests. Driver home, pay and file facts never go to a model (D-DSW58), so they need no ruling. On (2), the same answer reaches one case only: the PDF of a message the database named, which the page classifier must see in order to say it is not a rate confirmation, and which is then dropped at once (D-DSW56). No other attachment reaches a model. |
| Q-DSW25 | Is a draft from a sender 360 could not verify shown to the dispatcher at all? | Shown, marked unverified, and not approvable in one step (D-DSW47): hiding it would hide real bookings from new brokers (M23: about 37 new customers a month). |
| Q-DSW26 | For the safety office, with the owner, before anything that rests on hours is shown: the hours model of §5.10 to read and sign, with the replay's count of what it would have refused (U58); and what, beyond return-to-duty, holds a driver from dispatch and where that is recorded. | One "cleared for dispatch" fact that the safety office owns, its reason hidden from dispatch. |
| Q-DSW27 | May 360 create a location in McLeod for a stop it has not seen? 70% of loads have one (M22). | Wait for U3. If an order can carry an address, no. If it needs a location code, yes for locations only, each created from the document's address and shown on the approval screen — or flow B drafts only the 30% of loads it can match. |
| Q-DSW28 | How long are drafts, approvals and shown proposals kept? Six months is the minimum for a dispatch record (D-DSW56); what the company keeps for a dispute over payment or a claim is longer and is not this plan's to pick. | The owner, with the safety office and whoever advises on contracts. |
| Q-DSW29 | Two company rules to make with the safety office (U59). (1) If the carrier hauls no placarded hazardous materials, are such loads simply never shown? (2) California is 13% of our freight (M16) and stage 1 has no California rule, which is the opposite of failing closed. | (1) Yes, as a company rule; the endorsement branch then disappears. (2) Record which trucks and reefer units may run in California — a list of about 220 — before DSW-S5, and run that one rule in stage 1. |
| Q-DSW30 | This repository is public. The plan names the brokers we haul most for with their share of our freight (M6), our customer concentration (M13), rate movement (M11) and people by name. A forger learns which broker to imitate. | Keep the names of load sources, because the plan is about their APIs; replace shares and concentration with ranges; the owner rules on the people's names, which other plans in this repository also carry. |
| Q-DSW31 | How fast is "fast"? Three targets: from a dispatcher asking to proposals on screen; from a rate confirmation arriving to its draft; from approval to the write starting, and when an unsent approval lapses. Nothing is measured yet (U25, U60, U61). | Starting targets to be confirmed or changed by Shadow's first week, for nine times in ten: one minute; three minutes; ten seconds, lapsing at one minute. |
| Q-DSW32 | Point-in-time recovery for the database (+$100 a month) before the first real McLeod write? Without it a restore can lose a day of approvals while McLeod keeps the orders (D-DSW76). The owner's own trigger for buying it — evidence written in-app that no vendor can re-send — is met by approvals. | Yes, before DSW-B7. The nightly reconcile is built either way. |
| Q-DSW33 | Two things. (1) Now: staging one server size larger, so that the thin path and the drills can read a document there — about $25 a month more at Amazon's list price for the region, read 2026-12-09 (E50, D-DSW93). (2) Later: the monthly ceiling for what these flows spend — model calls, routing, load-board seats, and production one size larger, about $49 a month, only if the reader's measured peak does not fit. The platform's whole target is $250 a month (E29). | (1) **Ruled 2026-12-09: yes**, and done the same day (E50). (2) Set as each build's first week of Shadow puts its measured daily figures on the table (D-DSW78); until then each spender runs under its own cap. |
| Q-DSW34 | Who is told when a dispatch worker breaks, in office hours and after them? Alarms go to one e-mail address today and nobody is on call. | A named person in office hours for everything; after hours only a write whose outcome is unknown, which waits for the morning unless the owner says otherwise. Needed before the first write (Build 3); until then alarms go where they go today. |
| Q-DSW35 | May the second company in production be the canary for flow B before our own trucks? | The owner's; it depends on what that company is used for. |
| Q-DSW36 | What share of free trucks must a flow be able to serve before it is shown to dispatchers? Today the records serve about one truck in five (M26), almost all of the gap being the trailer's type. | Set with Shadow's first week in hand. Until the trailer type is fixed (DSW-P0b), nothing of flow A is shown: a board where four trucks in five say nothing teaches dispatchers not to look. |
| Q-DSW40 | How far may a posted time be moved before the load counts as "cannot" (D-DSW111)? | Answered at DSW-S5's gate, from Shadow's count of the smallest move each load needed (D-DSW119), M40 and U71. Until then nothing is shown and nothing waits for it. It is a choice, not a measurement. |

---

## 11. How we will know it works

Counted weekly, from records that already exist or that §5 creates. Reporting is not the goal (owner, 2026-12-06);
these are the numbers that say whether the workers took work away.

| Measure | Today | Source |
|---|---|---|
| Orders created in McLeod by 360; the share approved unchanged, not edited in McLeod afterwards and billed at the approved rate; the time from opening a draft to approving it (D-DSW53) | 0 | `mcleod_write_requests`, the draft's versions, the mirror |
| Drafts unverified, by reason; contacts not on file, by source | — | CHK-15, CHK-16 |
| Share of turns where the next load is known before the truck delivers | 34% (M5) | drafts + mirror |
| Loads first known at or after their pickup time | 49% (M4) | drafts + mirror |
| Median wait between loads; mean empty leg | 7.5 h; 113 mi (M3) | mirror |
| Proposals shown → called → booked | — | the screen's record (§5.6) |
| Loads shown as "fits if moved"; times asked, times moved (D-DSW111) | — | the screen's record |
| Booked loads that only the strategist's searches held; booked loads that were offered in mail | — | the flow record |
| Rate per mile over all miles of what was booked, against our own loads of that length (D-DSW69) | — | the mirror |
| Proposals removed by the checker, by check | — | §6 |
| Coverage: free trucks for which every hard rule had its fact, and the trucks left out, by the missing fact (D-DSW92) | 44 of 219 at one moment (M26) | the flow record |
| Flows stopped by an "unknown", by unit; trucks shown nothing for the same reason on consecutive days | — (U27) | the flow record |
| Unmarked errors on the fields of D-DSW90, and the share of fields marked, per day of Shadow | — | the would-be draft against the keyed order |
| Dispatchers who opened a proposal or a draft, and who approved one, per week (D-DSW94) | 4 of 18 signed in within 14 days (M7) | the screen's record |
| The code rule's order and each judge's order against what was booked (D-DSW89) | — | the flow record |
| Time per flow and per unit, median and 90th percentile; asked to shown, arrived to drafted, approved to sent, against Q-DSW31's targets; approvals that lapsed | — (U25) | the flow record |
| Spend per day by kind: turns, reader calls, document reads, routing calls, searches (D-DSW78) | — | the metric lines of DSW-R1 |
| The nightly reconcile's findings | — | CHK-18 |
| Wrong facts in Shadow; a judge's fallbacks; model cost per day | — | the flow record and DSW-R1's metric lines; the engine's own figures for a judge's turns |

---

## 12. What this plan does not do

- Call, e-mail or message a broker; make an offer; book through an API (D-DSW13).
- Track and trace. Broker update drafts are `docs/plans/dispatch-loads/BROKER-MAIL-READER-PLAN.md`.
- Edit, cancel or re-assign an order that already exists in McLeod.
- Send a load to a driver (D-LMR5).
- Post our trucks to a load board.
- Any money write beyond the rate on a created order, and that only if Q-DSW3 is ruled yes.
- Copy a load board, or keep its postings.
- Sign or return a rate confirmation (D-DSW55).
- Create a customer in McLeod (D-DSW50).
- Plan on a sleeper-berth split, the adverse-conditions extension or personal conveyance (D-DSW67).
- Detention, layover and cancelled-truck claims, tracking-link acceptance, proof of delivery and billing. The
  draft records what the rate confirmation says about them and does nothing with it.
- **A monthly report of how our freight mix changed.** It decides nothing a worker does; the weekly brief
  carries those figures if it is built (MKT-9), and anything more is the finance reports' (owner, 2026-12-06:
  reporting is not the goal).

---

## 13. Stage 2 — what a dispatcher weighs that stage 1 does not

Stage 1 (§5 – §9) covers what is legal, what is physical, and rate per mile. A dispatcher weighs more than
that. This section names each further angle as units, in the same layers and under the same rules (D-DSW16 –
D-DSW22), and says for each what 360 holds today.

**How this section was read.** Migrations and code on `origin/main`, 2026-12-09. Production was **not** queried
for it: every coverage figure below is quoted from a dated document, and every count still to be taken is a U
row. "Held" means a table and a reader exist; it does not mean the data is complete.

**Three rules for every unit below.**
- **No new AI.** Every unit here is code. The flows' AI count stays at seven (D-DSW17). The new facts are shown beside each
  load or truck, and reach JDG-1 in its projection and JDG-2 as more read tools, once those are used; how the code
  rule would weigh a soft fact is not designed (§9); a new hard rule joins LOG-3, and is therefore re-run by CHK-4.
- **A cost or a fact that is not held is shown as "not counted", never as zero** (D-DSW18). A margin with no toll
  figure says so beside the number.
- **A soft fact ranks; only a hard fact removes.** A facility that holds trucks for hours lowers a load in the
  ranking. A truck that may not enter a state removes the load. Which is which is written on the unit's row.

### 13.1 The units

| Unit | Angle | Answers | Held today | Not held, or unknown |
|---|---|---|---|---|
| RES-17 `facility_history` | shipper and receiver behaviour | per location, from our own past stops: the usual time from arrival to departure | `load_stops.actual_arrival_at`, `actual_departure_at`, `location_code` (0366) | no reader computes it today. 30% of McLeod's actual arrivals equal the appointment exactly and are typed placeholders (`DISPATCH-BOARD-PLAN.md:651-653`): they are excluded. A place from a posting that we have never been to answers unknown. Only 63 locations have ten or more measured stops in 180 days (M15) |
| RES-18 `driver_record` | driver reliability | per driver: on-time arrivals on our own past stops; Samsara's safety and efficiency scores | the same stop times; `driver_scores`, `driver_performance_weeks` | no on-time reader exists; the same placeholder caveat applies |
| RES-19 `driver_preferences` | what a driver will not or may not run | lanes, regions or cities a driver is not sent to; solo or team by choice | nothing structured. `unit_notes` is free text; no decline is recorded anywhere: the app refuses Accept and Decline on a McLeod load (DL014, 0661), and every load is McLeod's | where the office records it, and who (Q-DSW11). It is not read out of free text: a restriction is a hard fact and is entered by a person |
| RES-20 `customer_commitments` | freight we owe before spot freight | which customers and lanes are committed, how many loads a week, with what priority | the customer's code and name on each load, nothing else (§2.2). Derivable from history: how many loads a week we haul per customer and lane — a pattern, not a commitment | no contract, dedicated-lane, priority or credit flag; McLeod's EDI tenders are not read. The list itself is the office's to give (Q-DSW12) |
| RES-21 `region_papers` | region rules | whether this truck and driver may run a state or cross a border | `vehicles`: year, make, model, VIN, plate state, registration, IRP and IFTA accounts, engine make and model (0099); `certifications` kinds registration, IFTA, IRP, permit by state, operating authority | engine model year; any California emissions status; IRP jurisdictions; a driver's passport or FAST card; Canada or Mexico authority. How much of our freight touches California or a border is U33; who records the papers is Q-DSW13 |
| RES-22 `broker_payment` | does the broker pay | days from bill to payment per customer | `mcleod_billing`: bill date and charges per invoice | payment dates: "in McLeod's receivables tables, which the connector's login does not read" (0629:11). Whether the API gives them is U34 |
| RES-23 `fuel_cost_inputs` | real profit | the truck's miles per gallon; the diesel price along the route | `getFleetMpg`, narrowable to named trucks (`modules/fuel-spend/fleetMpg.ts:310`); posted and paid prices (`fuel_prices`, `fuel_prices_posted`, `fuel_price_days`); smart fueling's route planner | a single day's MPG is noisy (`fleetMpg.ts:305-308`); which truck-stop networks are priced in production today is not verified |
| RES-24 `driver_pay_terms` | real profit | what this driver is paid for this trip | `drivers.pay_type`, `pay_rate`, typed in the roster only (0098); `mcleod_settlements`: what each past movement paid | McLeod's pay tables are not read (U47). No active driver has a pay type or rate on file in 360 (M14), so this unit has only past settlements to read |
| RES-25 `route_tolls` | real profit | tolls on the routed trip | toll statements and tags, per truck, for tolls already paid (0622 – 0636); none were in production on 2026-11-18 (`TOLLS-PER-TRUCK-PLAN.md:69`) | no estimate for a route: our routing request does not ask for tolls (`packages/shared/src/smartFueling/hereRoute.ts:45`). Whether our HERE plan returns them is U30 |
| RES-26 `road_conditions` | will it arrive when the maths says | drive time with traffic at the hour of travel; weather on the way | hourly temperature only (`weather_cache`), used for idling | the routing request sends no departure time and stores no traffic; no forecast, wind or road data |
| RES-27 `proposal_outcomes` | learning from what happened | for loads like this one: how often a shown proposal was called, booked or dismissed, and why | nothing yet: it is the screen's record of §5.6, which exists only after DSW-S5 | — |
| LOG-11 `chain_plan` | two loads ahead | for each load that passed: the best follow-on out of its delivery area that still gets the driver home before booked time off | LOG-1 – LOG-6; MKT-7 | each chain costs a further search per candidate; the search limits of each source are not known in writing (U14) |
| LOG-13 `fleet_match` | the whole fleet at once | the best pairing of all free trucks with all open loads together, and no posting shown to two trucks as each one's best | LOG-3's candidates | — |

13 units. With stage 1's 59 that is 72, AI still in seven. Three angles add no unit: committed freight, the
papers for a state or a border, and what a driver will not run are rules of LOG-3 (§5.3); the facility's wait is
LOG-17's dock time; trip cost is LOG-5's second half; and the market where a load ends is the market layer's
(MKT-4, MKT-7), read through RES-12.

### 13.2 Where they join the flows

- **Flow A:** the research a hard rule needs runs before that rule — RES-19
  and RES-21 with RES-1 – RES-7, RES-17 and RES-20 for the loads still standing before the routed LOG-3 — and
  their rules run inside that LOG-3 pass, with RES-17's wait in LOG-17. The rest of RES-17 – RES-27 run with
  RES-12, and LOG-5's cost is read by the ranking. LOG-11 needs a further search for each candidate and LOG-13 needs every free
  truck's candidates at once, which one job for one truck cannot give: **neither is designed yet**, and each is
  designed in its own step (DSW-A6, DSW-A2) before it is built.
- **Flow B:** RES-22 and RES-20 show on the draft, beside the broker and the customer. Nothing here changes a
  draft's fields.
- **Flow C:** RES-19 and RES-20 feed LOG-3 as hard rules; RES-18 is a soft fact, and whether the
  judge may read it is Q-DSW22.

### 13.3 What each one waits for

| Group | Units | Waits for |
|---|---|---|
| **A — from data we hold, no outside party** | RES-17, RES-18, RES-23, LOG-13; LOG-17's measured dock time; LOG-5's fuel part | DSW-F1 and DSW-S2a; DSW-S2 for LOG-13; U32 measured first for RES-17 |
| **B — someone in the office records it first** | RES-19, RES-20, RES-21, RES-24, and their three rules in LOG-3 | Q-DSW11 – Q-DSW13; a place to record each (existing files and screens, D-DSW11); U31, U33 |
| **C — an outside licence or access** | RES-22, RES-25, RES-26 | U34, U30; a routing request with a departure time |
| **D — stage 1's own record** | RES-27, LOG-11 | DSW-S5 for RES-27; DSW-S4 and U14 for LOG-11 |

**Which comes first is not known, and this plan does not guess it (U35).** No measurement says how much each
angle is worth. M3 argues for the angles that shorten the wait and the empty leg — MKT-7, LOG-11, LOG-13 — and
that is all the evidence there is. DSW-S4 supplies the rest: for every load a dispatcher booked that flow A
would not have shown, or would have ranked low, the flow record names the unit that decided it, and the angles
are built in the order that count gives.

**A unit that joins a worker already switched on** runs and records first with its result unused, then is
switched to used by an admin; a new read tool for a judge is a new prompt version and meets the orchestrator's
bar again (D-DSW43).

Every step below but DSW-A0 is parked: its gate also holds Build 3's bar (D-DSW91).

| Step | What | Units | Gate |
|---|---|---|---|
| **DSW-A0** | Read-only counts on production. U31 – U33 are read (M14 – M16); still to read: MKT-7's figures by delivery area; Samsara's trail for a sample of stops (U57) | — | — |
| **DSW-A1** | The research units over data we hold | RES-17, RES-18, RES-23 | F1; S2a; A0 |
| **DSW-A2** | Fleet-wide matching, proven by replay against the dispatchers' own assignments on total empty miles | LOG-13 | S2 |
| **DSW-A3** | The facility's wait in the hours model; trip cost with the parts we hold | LOG-17, LOG-5 | A1 |
| **DSW-A4** | The recorded facts and their rules, each after its question is answered | RES-19 – RES-21, RES-24; three rules of LOG-3 | Q-DSW11 – Q-DSW13, and the records they name filled in: the region rule fails closed and would remove 13% of our freight (M16) if it ran first |
| **DSW-A5** | The outside facts, each as its access arrives | RES-22, RES-25, RES-26 | U30, U34 |
| **DSW-A6** | Chains, and the record of outcomes as a ranking fact | LOG-11, RES-27 | S4; S5; U14 |

---

## 14. The path to an autonomous dispatcher

The owner's words (2026-12-08): *"In future we will maybe add dispatcher worker that will be able to do this
calls by itself, but not now."* Four stages. Only the first is designed in this plan and only the second is
named unit by unit. The third and fourth are written down so that nothing built in the first two has to be
rebuilt for them, and so that it is clear which rulings stand in their way.

| Stage | 360 does | A person does | Where |
|---|---|---|---|
| **1 — sees and proposes** | finds loads a truck can take; drafts the order from the rate confirmation; proposes the truck | calls and books; approves every order; everything else | §5 – §9, in four builds (D-DSW91) |
| **2 — thinks ahead** | weighs the market where the load ends, the next load after it, the whole fleet, the real cost, the facility, the driver, what we owe customers; follows the market's rates and regions week by week | the same as stage 1 | §13, §15 |
| **3 — acts within limits** | approves by itself a named, narrow class of orders; sends the load to the driver | books; handles every order outside the class; reviews what 360 did | not designed |
| **4 — talks** | writes to a broker; books where a source's own API allows it; later, calls | handles exceptions and relationships | not designed |

**What stage 1 and 2 already build for the later stages.**
- **The approval is a record, not a button** (D-DSW3, `record_approval`). Stage 3 changes who may give it for
  one class of order; the write path, the checks and the read-back stay as they are.
- **The flow record is the evidence** (D-DSW19). Whether a class of order is safe to approve without a person
  is read from it: drafts in that class approved unchanged, not edited in McLeod afterwards and billed at
  the approved rate (D-DSW53), and read-backs that matched.
- **The units are the same units.** A stage-4 worker that answers a broker needs the same facts, rules and
  checks; it adds an action, not a second system.

**What must be true, and recorded, before each stage begins.**

| Before | Evidence | Rulings the owner would have to change | Missing today |
|---|---|---|---|
| Stage 2 | Build 3's bar met (D-DSW91); flow A in Shadow (DSW-S4) for group D; for groups A – C their own gates | none | §13.3 |
| Stage 3 | flow B live (DSW-B7); for the class proposed: the count of drafts approved unchanged, not edited in McLeod afterwards and billed at the approved rate (D-DSW53), and of read-backs that matched, over a period and to a bar the owner names then | D-DSW3 for that class only; D-LMR5 for sending to a driver; the orchestrator plan's "no action in the `approve` class runs without a person, ever" and the engine's ceiling on irreversible actions; D-AIN7's ladder | a pilot list by dispatcher or by class; drivers on the app — 1 of 195 today (M8) |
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
picture of the market that every flow reads. They are scheduled jobs in the dispatch lane (D-DSW73), added under
the rules of `docs/WORKER-DEPLOYMENT.md` (one holder fleet-wide), each with its own switch, off by default
(D-DSW77). They are not playbooks.

**Four rules.**
- **Trend following first; forecasting only after it has been proven.** These units say what moved and by how
  much. A unit that predicts next week is admitted only after MKT-12 has shown, on our own past weeks, that its
  calls were right more often than "next week is like this week".
- **Every figure says where it came from and how much stands behind it.** Areas are a ladder — the pair
  of states, the origin or delivery state, the whole fleet (D-DSW41) — and a figure is taken from the finest rung
  that has enough loads in the window, and names the rung and the count. M12 says why: a lane-level weekly figure
  exists for under half our freight. How many loads are "enough" is measured, not chosen (M17, confirmed per rung
  in DSW-M0).
- **Our own freight is one witness; the market is another; they are kept apart.** What we were paid is not what
  the market pays: it is the mix of customers we have. A benchmark says which witness it rests on.
- **No absolute rate is written in this repository.** It is public. Movements are written as percentages.

### 15.2 The units

| Unit | When | Does | Held today | Not held, or unknown |
|---|---|---|---|---|
| MKT-1 `own_rate_ledger` | daily | recomputes a trailing window of our loads into a ledger of paid rate per mile, by lane and pickup day (D-DSW72, D-DSW85) | `load_charges`: line haul and billed miles on 13,036 loads delivered since 2026-03 (M10) | a split order carries its whole total on every leg (D-RATE4), so such legs are left out. Freight at a repeated amount is kept apart from the rest (M13, D-DSW41); the figure follows D-RATE5's definition |
| MKT-2 `posting_pulse` | daily | from the searches flow A ran that day, per pickup area and trailer type: how many postings were seen, the middle posted rate per mile — as counts and middles, never the postings. How quickly postings disappear is not measured: it would need timed re-reads (D-DSW33) | nothing: no source is connected | whether each source's terms let us keep figures derived from its postings (U37). D-DSW9 keeps the postings themselves for days only, whatever the answer |
| MKT-4 `outside_market` | daily | going rate and load-to-truck figure per lane and market, from a licensed source | nothing | U29. Read 2026-12-09: DAT's rate product gives lane rates over windows from 7 days to a year and a load-to-truck ratio per market, and DAT says the ratio tends to move before rates do; a carrier-facing API for it is not documented publicly. Truckstop documents a Rate Insights API that returns today's estimated market rate for an origin, a destination and a trailer type; which subscription includes it is unclear from public pages |
| MKT-5 `fuel_price` | daily; the public series weekly | the diesel price we paid and the posted price, by area; beside them the public on-highway price by region, as the outside reference | `fuel_price_days`, `fuel_prices`, `fuel_prices_posted` | which truck-stop networks are priced in production today is not verified. The public series is published every Monday by the U.S. Energy Information Administration, which offers a free API (read 2026-12-09); the exact series are confirmed when it is built |
| MKT-6 `lane_trend` | weekly | per lane or the rung above it: this week against the last 4 and the last 13 — rate and volume — marked rising, flat or falling, with the count behind it | MKT-1 | — |
| MKT-7 `destination_trend` | weekly | per delivery area: how long our trucks waited for the next load and how far they ran empty to it, and whether that is getting better or worse | the mirror; 44 of 48 delivery states had 13 or more deliveries in 90 days (M12) | the wait includes home time and resets (M3's caveat) |
| MKT-9 `market_brief` | weekly | **AI.** Reads the week's trend facts and says in words what moved, where our trucks waited, which lanes pay more or less than a month ago, and which temporary overrides (§16) are still running. Figures reach the text through slots (D-DSW6). It builds its own fact sheet for the week — where our trucks come free over the next three days, month against month by lane, how the freight mix changed — which nothing else reads, so those are not units of their own (D-DSW88) | — | off by default, as every briefing is; it sits outside every flow, so it lengthens no chain (D-DSW17). Our own data cannot show a season before 2027-03 |
| MKT-10 `benchmarks` | daily | turns the ledger and the trends into what the flows read: for each lane, this week's band — low, typical, high — and for each delivery area, how well trucks get out of it; each with its rung, its count, its witness and its date | MKT-1, 6, 7 from our own data; MKT-2 and MKT-4 when they exist | — |
| MKT-12 `scorecard` | monthly | checks the layer against what happened: were last month's rising and falling marks right the week after; did loads booked inside the band wait less than loads booked below it; what did the dispatchers book that the benchmarks would have ranked low | the flow record (D-DSW19); the mirror | needs flow A in Shadow |
| MKT-14 `learning_coach` | weekly | **AI.** Sets what flow A picked beside what dispatchers booked, dismissed and were told by brokers, and proposes changes a person may make — a search area, a company rule, a broker's habit. It changes nothing itself, and names the loads each proposal rests on by id | — | needs flow A in Shadow, and the screen's record for the reasons. Off by default; outside every flow (D-DSW17) |

10 units. With stage 1's 59 and §13's 13 that is 82, AI in nine.

**Who writes and who reads** (D-DSW41). The MKT units write the market memory. RES-12 and RES-23 are its readers for one load, and LOG-1 for the areas of a search — they do not build the same figures a
second time. **The ladder in Build 1 is the origin or delivery state over a week, then the fleet over a week**
(M42, ruled 2026-12-11). Both finer rungs were tried in DSW-M0 and failed:
- The pair of states reaches 13 loads in a week for none of our freight, and over four weeks for 8.6%. Where it
  does, it is no steadier than a state over one week, and a four-week window lags the weekly trend.
- The three-digit postal area reaches 13 for under 1%.

A lane's own history stays a fact RES-12 shows beside a load, never a benchmark. A market area of an outside
source's own comes only with that source. Trailer type is not a dimension until DSW-P0b says what each trailer is.

### 15.3 How the flows use it

- **LOG-5** (§5.3: rate per mile over all miles, beside our own history) gains one more output once DSW-M1 exists: it
  places the posted rate in the lane's band for this week — below, inside, above — and says which witness and
  how many loads the band rests on. It stays pure: the band is read by RES-12 and handed to it (D-DSW41). The
  two rates are compared only on a basis that is the same for both, which is not established yet (U39). Where no rung has
  enough loads, it says "no benchmark" and the load is ranked on its other facts.
- **The order.** In stage 1 the code rule orders by rate per mile over all miles, against loads of the same length (D-DSW69), and shows the lane's trend
  and the destination's trend beside each load without weighing them; JDG-1, once it is used, reads them as facts: a load into an area our trucks have
  been leaving slowly for three weeks is a different load from the same rate into an area they leave the same day.
- **LOG-11** plans the load after next on MKT-7 and MKT-10, not on a guess.
- **Regions are scored, never listed.** No area is switched off by a setting, and a temporary override (§16.2)
  moves an area's score, never removes it (D-DSW42). An area the market has turned against falls in the ranking
  by itself, and rises again by itself.
- **MKT-12 is what makes this intelligence rather than arithmetic:** each month the layer's own marks are
  scored against what happened, and a benchmark that was wrong is shown as wrong.

### 15.4 What it waits for

DSW-M0 is read-only and DSW-M1 runs beside Build 1 (D-DSW110); DSW-M2 – DSW-M5 are parked, and their gates also hold
Build 3's bar (D-DSW91).

| Step | What | Units | Gate |
|---|---|---|---|
| **DSW-M0** | Read-only on production: per rung, the count at which last week's figure is close to this week's (M17 measured it for the origin state; U36); the share of loads on split orders | — | — |
| **DSW-M1** | The ledger, the trends and the benchmarks from our own freight | MKT-1, 5, 6, 7, 10 | F1; M0; Q-DSW16 before any figure is shown. Its jobs run in staging's dispatch lane (DSW-R2) before production |
| **DSW-M2** | The public diesel series | MKT-5's public half | an API key from the Energy Information Administration; the series read from its documentation |
| **DSW-M3** | The outside market and the pulse of postings | MKT-2, MKT-4 | U29; U14; U37; a source connected (DSW-S1) |
| **DSW-M4** | The scorecard | MKT-12 | M1; S4 |
| **DSW-M5** | The weekly brief | MKT-9 | M1; its own fixtures and baseline |

DSW-M1 needs nothing from outside, so it is built beside Build 1 (D-DSW91): the strategist reads its areas. The
lengths of D-DSW69 do not wait for it. An outside posting is compared with its band from Build 3. It is also what turns RES-12 and LOG-5 from a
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
raising a switch asks for a fresh sign-in; every change is audited. The three dispatch flows read those switches and are
stopped by them (D-DSW1); their job reads the switch itself before every step (D-DSW64, E24). In Build 1 they
have no card on that page and cannot be switched on (D-DSW96); how they get one is Q-DSW17.

**What does not exist:** any place for a worker's own parameters. The engine's settings hold the switch, the
trucks and the limits, and nothing else.

### 16.2 Three kinds of setting, and only two are typed by a person

| Kind | What | Who decides | Where it lives |
|---|---|---|---|
| **Controls** | switch, trucks covered, daily limits, the company cap | the admin | exists (§16.1) |
| **Company rules** | things that are ours and not the market's: spare hours required above the legal minimum; brokers we do not work with, each with its reason (home-time thresholds are not here: they are already the carrier's settings in `home_time_settings`, D-HT12, and home fit ranks and never removes — D-DSW45); how fresh a posting must be to be shown; the trailer length and the heaviest load we accept, per trailer type, until the units' own figures are on file (D-DSW71). Which load sources are connected, and their credentials, are the admin's alone (D-DSW61) | the dispatch manager (Q-DSW14) | new: a dispatch settings record, shown as cards in Settings (where: Q-DSW14) |
| **Market posture** | how selective the search is **against this week's band**: strict (inside or above the band), normal, or open (also below it when the truck has waited or the destination is strong). One dial, relative, never a rate | the dispatch manager; MKT-12's scorecard says each month what each position would have meant | the same record. **Not designed:** what each position does, its default, and what it does on a lane with no benchmark — most lanes (M12) — are not defined, and a position that hides loads would contradict "only a hard fact removes". It is designed after MKT-12's first month and built only then (D-DSW42) |

**Nothing about money or regions is a permanent parameter.** There is no minimum rate and no list of regions.
Rates are judged against MKT-10's band; regions are scored by MKT-7.

**Temporary overrides are how a person steers the market layer, and each one ends.** An override moves a score;
it never removes a load (D-DSW42). "Rank this area lower this week", "favour loads toward that area until Friday", "treat this lane as strong": each has an area or
a lane, a direction, the person, a reason and an end date. The longest an override may run is the owner's to set (Q-DSW14). It expires by itself;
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
  hours, and an expired override must not live with it — D-DSW45). One reader returns the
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
- **Credentials** for a load source are the admin's, sealed, written once and never shown again (D-DSW61).

| Step | What | Gate |
|---|---|---|
| **DSW-G1** | The dispatch settings record, its contract with bounds and defaults, its reader, its audit; stamped on the flow record | F1 |
| **DSW-G2** | The cards, where Q-DSW14 puts them, with the design check (desk and phone, in the PR) | G1; Q-DSW14 |
| **DSW-G3** | Temporary overrides: record, expiry, their use by LOG-1 and LOG-5, and by JDG-1 once it is used | G1; DSW-M1 |
| **DSW-G4** | The preview | G1; S4 |

---

## 17. Every number this plan uses, and where it comes from

A number with no source is an assumption. Every number here has a source, or is marked **not set** and names
the step that sets it. A number that appears in this plan and not in this table is a defect of the plan.

| Number | Where used | Source |
|---|---|---|
| Hours clock older than 15 minutes is missing | RES-3, CHK-6 | existing board code (§2.1) |
| How many loads are shown | ACT-1 | **not set**; decided with the design reference in DSW-S5, not by the worker |
| How long before a truck is free the search starts | SIG-1 | **not set**; Shadow runs several windows side by side and records each (DSW-S4) |
| How far from the free place to search | LOG-1 | first value from what dispatchers really ran: M3's 90th-percentile empty leg; then D-DSW21's number |
| A posting's freshness window; how many days a posting is kept | CHK-5, D-DSW9 | each source's written terms (U14, U37) |
| Searches a day | D-DSW34 | each source's written terms |
| Loads a rung needs | §15 | **13 loads**, the same on every rung (M42, DSW-M0, 2026-12-11; M17 for the origin state). The ladder is the origin or delivery state over a week, then the fleet over a week. The pair of states and the three-digit postal area were tried and dropped for Build 1 (M42: 8.6% and under 1% of loads reach 13, and the pair is no steadier there than a state). Measured on loaded miles only; measured again on all miles once LOG-4's empty legs exist (the DSW-S0 replay) |
| The lengths a load is compared within | D-DSW69 | M41's five to begin with, so DSW-S0 waits for nothing; DSW-M0 may reset them |
| How far a posted time may move | D-DSW111 | the owner (Q-DSW40) at DSW-S5, from Shadow's count of each load's smallest move up to 24 hours (D-DSW119), then U71 |
| Further searches a strategist may add | D-DSW113 | **not set**; each source's budget (D-DSW34) is the ceiling |
| Loads the analyst reads per search | JDG-4 | the number shown (ACT-1) |
| Rising, flat, falling | MKT-6 | must exceed M17's noise for that rung; set in DSW-M0 |
| This week against the last 4 and the last 13 | MKT-6 | **not set**; a choice made in DSW-M1, scored by MKT-12 |
| The band's low, typical, high | MKT-10 | **not set**; decided in DSW-M1 and written there |
| Capacity "over the next three days" | MKT-9's fact sheet | **not set**; built only with the brief (D-DSW88) |
| The longest an override may run | §16.2 | the owner (Q-DSW14) |
| The bars: flow B against the keyed order, the reader's miss bar, the corpus size | D-DSW12 | the coordinator and the owner (Q-DSW19) |
| The orchestrator's own bar before `on` | D-DSW12 | that plan, never restated |
| Actions a day per driver and per company | the switches' limits (§16.1) | declared in DSW-S5 from M3's count of turns |
| Home-time thresholds | LOG-6 | `home_time_settings` |
| Time at a stop, by kind | LOG-17 | measured from the drivers' logs: the time three stops in four were finished within — 122 minutes at a pickup, 121 at a delivery on 2026-12-09 (M31) — read again each month; replaced per facility once RES-17 exists |
| The speed a trip is planned at | LOG-4, LOG-17 | the truck route's own time, never shortened; the trucks' governed speed once the dispatch manager gives it (U52) |
| How far above the band is "unusually high" | D-DSW48 | **not set**; from the first month of postings in Shadow |
| Postings per search that go on to the reader and to routing | D-DSW64 | **not set**; from U45's cost and the source's terms |
| A reader's calls per company per day and per sender | D-DSW64 | **not set**; from Shadow's first weeks, under D-DSW78's cap |
| The time-to-approve floor that triggers a review | D-DSW53 | **not set**; from the first month's distribution, then the owner |
| How long a dismissal keeps a load or a broker off a truck | D-DSW68 | **not set**; the dispatch manager |
| Days an unacted rate confirmation is kept | D-DSW56 | in Build 1, the length of the Shadow run, as put to the owner with Q-DSW2 on 2026-12-09 (D-DSW56); after Build 1 **not set** |
| Minutes without a posting before the mirror counts as stale | CHK-6, D-DSW100 | **not set**; from a week of the lane's own samples (U46) |
| How long a "booked" mark holds without its document | D-DSW29 | **not set**; from Build 2's own marks |
| How long evidence is kept | D-DSW56 | at least six months (49 CFR 395.8(k)); the full period is Q-DSW28 |
| The heaviest load and the trailer length, per trailer type | D-DSW71 | the dispatch manager, as a company rule |
| The time limit of each outside call; the research job's deadline | D-DSW79 | **not set**; from each vendor's documentation and Shadow's measured times, written in the step that builds the call |
| Speed targets: asked to shown, arrived to drafted, approved to sent, lapse | D-DSW74, D-DSW79 | the owner (Q-DSW31) |
| Document reads at once | D-DSW82 | 2, the queue's existing cap (`apps/api/src/worker.ts:74-76`) |
| Failed attempts before a document is quarantined | D-DSW82 | 2, by this plan; a choice, not a measurement |
| New flows a minute after an outage; jobs at once in the lane | D-DSW73, D-DSW81 | **not set**; from the source's pace limit and the lane's memory |
| How old a cached broker authority may be | D-DSW81 | **not set**; from how often FMCSA's data changes (U18), then the owner |
| How long before the reconcile calls a write stuck | D-DSW76 | **not set**; the mirror reads McLeod every 60 seconds (E47); from the time between a write and its row in the mirror, measured in Build 3's proving run |
| Rows a day of each new table | D-DSW75 | **not set**; a bound worked out in DSW-F1 from measured counts — trucks coming free, open loads (M27), documents a day (M29), units a flow — and corrected from each build's first week of Shadow (D-DSW75, D-DSW95) |
| The monthly spending ceiling | D-DSW78 | the owner (Q-DSW33) |
| Candidates given to JDG-2 | D-DSW87 | what fits 4,096 bytes (E18), computed when the fact's shape is written |
| The length of the Shadow run before a draft is shown | D-DSW90 | about 3 divided by the error rate the owner accepts (Q-DSW19) |
| The coverage below which a flow is not shown | D-DSW92 | the owner (Q-DSW36), with Shadow's first week in hand |
| The dispatch lane's memory limit | D-DSW93 | **not set**; the reader's peak measured in a container (DSW-R0), inside about 2 GB of measured headroom (E35) |

Also undefined until its step, and named so nobody builds on a guess: what one real load is across two sources
(LOG-2), how a broker and a stop are matched and how close is close enough (LOG-7), what makes two reads
independent (RES-10), which time zone a posting's times are in.
Each is written into its contract in the step that builds it, from the first real data of that step.
