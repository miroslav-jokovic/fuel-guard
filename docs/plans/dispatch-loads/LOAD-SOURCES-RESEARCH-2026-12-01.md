# Load sources — integration research (2026-12-01)

Research only, nothing built. Question from the owner: we book freight from nine sources today —
how can each one feed the dashboard, and how must the collectors be shaped so a later "harness" can
suggest the best load for each truck that is coming free?

Vendor facts below come from public documentation, vendor help pages and third-party API profiles,
read on 2026-12-01. **None has been tried with our own accounts yet.** Anything marked *rep* can only
be confirmed by asking that company's carrier rep. Sources are listed at the end.

## 1. The nine sources

| # | Source | What it is | Carrier load-search API? | How we get in | Verdict |
|---|---|---|---|---|---|
| 1 | **C.H. Robinson — Navisphere Carrier** | Broker, own board | **Yes, public and free.** `POST /v2/shipments/available/searches`, offers `/v1/shipments/{load}/offers`, book when `availableLoadCost` is set, plus tracking updates, document upload and payment status. Sandbox + production on `api.navisphere.com` | Credentials come through CHR (developer.chrobinson.com/support or our carrier rep). OpenAPI + Postman collection are public | **Tier A — build first** |
| 2 | **DAT One / DAT360** | Public marketplace (largest) | **Yes, licensed.** REST load search (and truck posting, RateView) through developer.dat.com, a two-step token (organisation → user) | Needs a DAT One load board subscription, a **service account**, and a **Connexion seat** for each searching user. RateView needs Combo Pro/Premium. Developer access via developersupport@dat.com. Third-party TMS partners must be certified | **Tier A — paid, contract terms matter (§4)** |
| 3 | **Truckstop (Internet Truckstop)** | Public marketplace | **Yes, but SOAP only** (`/v13/Searching/LoadSearch.svc`, load detail, truck posting). REST covers only Rate Insights (booked and posted rates) and the broker-side posting API | Truckstop subscription with API access (third parties say Pro plus the API bundle) and a 6-digit **Integration ID** requested from tsi@truckstop.com | **Tier A** |
| 4 | **Parade** | Not a board: software that runs the private boards of *many* brokers | **No carrier API.** Carriers use one Parade login (identity.parade.ai) across every Parade broker that has approved them. A **partner API** exists (`api.capacity.parade.ai`: Search, Quotes, Bookings, Available Trucks), and DAT, SmartHop and project44 use it to send trucks in | Apply as a **Parade platform partner** (Silvicom 360 is a platform). Otherwise read Parade's "load opportunity" emails | **Tier B — partner application; high payoff** |
| 5 | **Echo — EchoDrive** | Broker, own board | **Yes, but rep-gated.** EchoSync carrier API (available loads, bid, book). No public docs | Get approved on EchoDrive with our MC, then ask our Echo rep for an API key | **Tier B — ask rep** |
| 6 | **J.B. Hunt — Carrier 360** | Broker, own board | **No public carrier API found.** The public portal (developer.jbhunt.com) is for shippers: quote, track, documents | Ask API.Management@jbhunt.com; otherwise the app only | **Tier C — ask** |
| 7 | **Arrive — ARRIVEnow Carrier** | Broker, own board | **No public carrier API found.** Shipper API only | Ask our Arrive rep. Arrive's own VP says carriers want boards tied into their TMS, which may be a lever | **Tier C — ask** |
| 8 | **ArcBest / MoLo** | Broker, own board | **No.** The official ArcBest API covers LTL rating and tracking, by invitation | Ask the carrier team; otherwise the portal only | **Tier C — ask** |
| 9 | Echo's and the others' **emails** | Daily suggested-load and load-offer mail | — | Already within reach of the broker mail reader (`BROKER-MAIL-READER-PLAN.md`) | **Tier D — the fallback that covers everyone** |

**What this means:** three sources work with a credential we can buy or request this week (CHR, DAT,
Truckstop), and they carry most of the public spot market. Parade is the biggest lever after that,
because one partner approval reaches every Parade broker that approved us. The other four are a
conversation with a rep. Email reaches all of them and needs no vendor's permission.

## 2. What we must NOT do: scrape or drive the portals

Some vendors (e.g. Cargofy) log into ARRIVEnow, MoLo and EchoDrive as the carrier and read the page.
**Recommendation: no.**
- DAT's terms (current version) ban any "bot, AI agent, spider, browser extension or plug-in, or web
  crawler" collecting its data without written approval. Its Connexion licence bans moving the data
  into any other load-matching service.
- Trucker Path, Trucker Tools and TruckPaper carry the same ban (measured 2026-11-30, repair research).
- A broker that sees our login behaving like a robot can lock it, and that account is how our
  dispatchers book. The risk sits on the carrier relationship, not on a test environment.
- This is the "workaround" case in CLAUDE.md: if a source has no API, the honest answer is
  "ask the rep" or "read its email", not a login robot.

## 3. Collector design

### 3.1 Search on demand; never copy whole boards

A load board holds hundreds of thousands of postings and they go stale in minutes to hours. Copying
everything would hit rate limits, cost seats, and pile up data that DAT's terms forbid us to keep or
pass on. So the collector **searches only for our own trucks**:

```
dispatch board (we already have it)          collectors (one per source)          harness
truck → available city/state/lat-lng,  ──►   search(origin radius, date window,  ──►  score per truck
available time, miles left, HOS clocks,      equipment, optional home/dest)           → ranked list
equipment, driver home                       → normalised ExternalLoad rows           → "why" text
```

The demand already exists: the Dispatch board computes `available` (place + time) and `milesLeft`
for every truck (DBV1). `driver_hos_clocks` holds live HOS, and Samsara gives the GPS fix.

**Cadence:** each truck that comes free within the next ~24 h gets searched every 5–10 min per
source, plus an instant search when a dispatcher opens that truck. Trucks with no free time in view
are not searched. Each source gets its own rate-limit lane, the same pattern as the Samsara lanes.

### 3.2 One contract, many adapters

- `packages/shared/src/externalLoadContract.ts` (Zod): `source`, `sourceLoadId`, `broker {name,
  mc, contact}`, `origin/destination {city, state, lat, lng}`, `pickupWindow`, `deliveryWindow`,
  `equipment`, `weightLb`, `lengthFt`, `rateUsd | null`, `rateKind (all-in | per-mile | none)`,
  `postedMiles`, `bookNow`, `postedAt`, `expiresAt`, `raw` (kept briefly, for debugging).
- `apps/api/src/modules/loadsources/` with one adapter per source behind one interface:
  `search(query) → ExternalLoad[]`, plus optionally `detail(id)`, `offer(id, rate)` and `book(id)`.
  The DAT, CHR and Parade adapters are REST; the Truckstop adapter is SOAP (we already speak SOAP for EFS).
- A source with no API (tier C/D) simply has no adapter. Its loads can still come in through the
  mail reader as the same `ExternalLoad` shape, flagged `via: email`.

### 3.3 Data and tenancy: every company brings its own account

Silvicom 360 is sold to other carriers, so this is a hard rule, not a preference:
- **Credentials belong to each company** (one table per provider, service-role only: the same
  pattern as `efs_soap_credentials` 0091 / Samsara 0012), entered on a Settings → Load sources page.
- **Results stay inside that company.** We never share them across companies and never train a model
  shared between companies on them: DAT's terms forbid resale and use "to Compete", in perpetuity.
- **Short retention.** Postings are kept ~7 days (long enough to learn "what did we pass up").
  What a dispatcher chose (shown / opened / offered / booked / dismissed) goes in our own append-only
  table, which is our data and can be kept longer.

### 3.4 Where it runs

The collector runs in the worker as ONE scheduler (`docs/WORKER-DEPLOYMENT.md`), on AWS. DAT and CHR
sign their API access to our account, not to an IP address, so no whitelisting is expected; Truckstop
SOAP is the same. Confirm each one when the credential arrives.

## 4. The harness (after collectors land)

Score is a pure function in `packages/shared` (testable, the same everywhere). The LLM only explains
the score; it does not produce it.

| Factor | Our source |
|---|---|
| Empty miles to pickup | truck fix / available place → HERE routing (already integrated) |
| Can the driver legally make the pickup and the delivery? | `driver_hos_clocks` + routed time + appointment windows |
| Revenue per total mile (loaded + empty) | posted rate; when there is none, DAT RateView or Truckstop Rate Insights as the benchmark |
| Fuel cost | our own fleet MPG (`fleet-mpg`) and the Pilot/EFS prices on the lane |
| Next load out of the destination | our McLeod history of loads leaving that market, plus a destination search through the same collectors |
| Driver home time | driver home (roster) vs. where the load ends |
| Equipment, hazmat, weight fit | truck/trailer type, hazmat endorsement (DQ file) |
| Broker quality | our McLeod history with that customer: pay days, detention, cancellations |

Output: the top 3–5 loads per free truck on the Dispatch board drawer, with a one-line reason each.
Booking stays in the broker's own portal for phase 1 (deep link). One-click offer/book through the
API comes in phase 3, and only after the open question of how a booked load gets into McLeod is
answered (Q-LS5).

## 5. Phases (proposed)

| Phase | What | Needs first |
|---|---|---|
| LS0 | Ask for access: CHR API credentials, DAT service account + Connexion pricing, Truckstop Integration ID, Echo API key, and the API question to JB Hunt, Arrive and ArcBest. One email per company, sent by the owner | owner |
| LS1 | Contract + CHR adapter + per-company credentials + on-demand search from the board drawer. **Measure-only**: log how many matching loads each free truck gets | CHR credentials |
| LS2 | DAT + Truckstop adapters; scheduled search for trucks coming free | subscriptions |
| LS3 | Harness score + "Suggested loads" on the board; dispatcher feedback is recorded | LS1–2 data |
| LS4 | Email-sourced loads (Parade / Echo / Arrive offer mails) through the mail reader | mail reader P1+ |
| LS5 | Offer/book through the API; post our free trucks to DAT/Truckstop/Parade so brokers call us | Q-LS5 |

## 6. Open questions for the owner

- **Q-LS1 — which DAT seat?** Owner, 2026-12-01: the company already pays for DAT with several
  seats, so we reuse that account and add no new subscription. DAT's REST API authenticates in two
  steps: an organisation token from a **service account** (DAT creates it on our existing account,
  at an email not tied to any user), then a **user token** for one existing seat. Every search runs as
  that seat. Three things to confirm with our DAT rep: (1) whether our plan tier includes API/TMS
  integration (third-party price lists put it in Office/Select, not Standard); (2) whether the seats
  carry the **Connexion** service the API needs, or it has to be added; (3) whether Silvicom 360 must
  first be **certified** as an integration (DAT: "what works depends on what your TMS provider has been
  certified for"). This means asking developersupport@dat.com for developer access as our own
  integrator. Recommend: searches a dispatcher starts run as that dispatcher's own seat (360 user →
  DAT login email); background searches run as one named seat. Never one seat standing in for everyone
  around the clock: DAT's terms forbid use "intended to avoid incurring fees or exceeding usage limits".
  RateView over the API needs Combo Pro/Premium; check whether our plan has it.
- **Q-LS2 — is Truckstop worth SOAP?** It works but the API is old. Recommend: yes, after CHR and DAT;
  it is a separate pool of postings.
- **Q-LS3 — apply as a Parade partner?** Recommend: yes. One approval reaches many brokers, and
  "Available Trucks" also sends our trucks to them.
- **Q-LS4 — does the McLeod LoadMaster DAT/Truckstop add-on already cover this?** McLeod sells
  DAT Connexion and Truckstop integrations for LoadMaster. If we already license them, dispatchers may
  search inside McLeod today. Ask Alex. It does not change the plan (the harness needs the data in
  360), but it could mean we already pay for a Connexion seat.
- **Q-LS5 — how does a booked load enter McLeod?** Today the agent only reads from McLeod. Options:
  (a) the dispatcher keys it in as today; (b) the broker's EDI 204 tender into McLeod (CHR offers
  "auto-create loads"); (c) we write to McLeod. Recommend (a) now and (b) per broker later; never (c)
  without Alex.

## Sources

- C.H. Robinson: developer.chrobinson.com/carrier · /api-reference · chrobinson.com/en-us/carriers/api-connectivity/
- DAT: one.support.dat.com "Service accounts and RESTful API FAQ" · dat.com/terms-and-conditions · DAT Connexion end-user licence (2017) · github.com/api-evangelist/dat-freight
- Truckstop: developer.truckstop.com/llms.txt · /reference/get-load-search-results-1 · ascendtms.kayako.com article 62 (Integration ID) · marketplace.truckstop.com/partners/loady
- Parade: help.parade.ai "Truck Postings" · parade.ai/for-carriers · apis.io/providers/parade
- Echo: echo.com/technology/integrations/echosync · cargofy.com/integrations/echo-global-logistics-echosync-carrier-api
- J.B. Hunt: developer.jbhunt.com/connect-360 · jbhunt.com/technology/carrier-360
- Arrive: arrivelogistics.com/carriers/carrier-portal · freightwaves.com "Arrive Logistics unveils technology platform"
- ArcBest/MoLo: arcb.com/technology/carriers · cargofy.com/integrations/molo-solutions-arcbest
- McLeod: mcleodsoftware.com/loadmaster-integrations-truckload-carriers/
