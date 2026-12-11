# Broker mail worker — the orchestrator answers broker mail, files revised RCs · 2026-12-09

Status: **APPROVED FOR BUILD 2026-12-09** (owner "go" after the audit in §10, on every recommendation in §8). BMW-1, BMW-2 and BMW-8 first. It replaces how the broker
mail page and the reader work after the gateway went live (BROKER-MAIL-READER-PLAN D-BMR16, 2026-12-09), and
it follows the orchestrator's rules (OPERATIONS-ORCHESTRATOR-PLAN v2: the AI chooses, the harness bounds it,
results show where the problem already lives; D-ORC57 no new pages).

Decisions `D-BMW*`, open questions `Q-BMW*`, steps `BMW-*`. Decisions made in other plans are cited by their
own IDs and changed here only in §3, each with the line that replaces it.

## 0. What we build, in one paragraph

A **`broker_mail` worker** on the orchestrator's harness reads every message the gateway stores. Per message:
1. Code sorts it into one of five kinds: a broker writing about our load, a load-board offer, a system
   notice, an auto-reply, or other.
2. Code finds the load by the broker's own load number.
3. The AI reads the email text, names what the broker asks for and how urgent it is, and, when code found
   no load, proposes references for code to verify.
4. Code gathers the load's live facts, and the AI writes the reply from those facts only.

The dispatcher sees **one row per load with a waiting broker**, on the Dispatch board, on the load page and
on the existing Broker mail page, which also shows the **email's text**. Two jobs are finished with no
person involved:
- noise never reaches a queue;
- a **revised rate confirmation** sent for a load with an open lumper case is filed on that case.

People see only what the worker could not finish.

## 1. Measured facts (production, 2026-12-09, after the first day live)

| # | Fact | Number |
|---|---|---|
| F1 | Messages stored, 7 dispatcher mailboxes | 7,002 (received 12-02 → 12-09; first read is 7 days, `FIRST_READ_DAYS = 7`) |
| F2 | Linked to exactly one load | **9 (0.1 %)** |
| F3 | Never tried (no reference-shaped token in the subject) | 3,391 |
| F4 | Email text read | **0** — `body_reading` is off (Q-BMR9's measure week) |
| F5 | Not broker mail about a load | ≥ 2,700: samsara.com 798, fedexfreight.com 427, highway.com 419, chaineapp 86, `em.*` marketing senders, 25 auto-replies |
| F6 | Load-board traffic ("countered your offer", "opportunity", lanes) | 1,401 |
| F7 | Ask recognised by the word rules | 348; 3,263 are `other` |
| F8 | "Waiting" rows | 5,515 — a list nobody can work |
| F9 | Why matching fails | Brokers quote **their** load number ("C.H. Robinson Load# 576832035"). 360 matches it against `loads.ref` = **our** McLeod order (`0139449`), `pickup_number` (empty on all 13,184 recent loads), `consignee_ref` and stop PO |
| F10 | Where the broker's number is | McLeod `blnum`, mirrored in `mcleod_dispatch_movements.blnum`: on **13,089 of 13,134** movements of the last 30 days (`577366303` for C.H. Robinson). Never used for matching. Q-BMR8 ("ask Alex for McLeod's broker reference") is answered by data we already hold |
| F11 | Subjects alone matched against `blnum` | **1,750 messages (25 %)**, before reading any email text |
| F12 | Rate-confirmation subjects / "revised" subjects / revised RC | 944 / 32 / 12 |
| F13 | Lumper cases | 123, all open, **0 RC files** on any case; median age 22 days |
| F14 | Page | flat table, one row per email, oldest first; no load facts, no ranking; a pop-up panel, not the docked side column of the queue pattern (DESIGN-SYSTEM-CONTRACT §6.2a) |

## 2. Owner rulings, 2026-12-09

- **R1. Seven days, not further.** "Loads last 1–7 days; there is no need to track responses further back."
  The reader's first read and the page's window stay 7 days (they already are; this report's first draft
  said 30, which was wrong). Stored envelopes no longer need 90 days (Q-BMR6) — see D-BMW8.
- **R2. The one exception is the revised RC for the lumper feature.** A load with an open lumper case is
  watched for its revised rate confirmation for as long as the case is open.
- **R3. The email's text is shown on the page.** This changes D-BMR6, D-BMR7 and D-BMR11 (§3).
- **R4. Build it as workers on the orchestrator, like the other features**, and update the existing plans.

## 3. Rulings this plan changes (each appended to its plan, dated, not edited in place)

| # | Where | Said | Now (2026-12-09) |
|---|---|---|---|
| X-1 | BROKER-MAIL-READER-PLAN D-BMR6 | text opened only for a candidate, held in memory, dropped | text read for every **external** message that is not noise (D-BMW3), and stored for 7 days (D-BMW4) |
| X-2 | D-BMR7 | "No body, no attachment, no quoted text" | text stored in its own table for 7 days; attachments only under D-BMW6 |
| X-3 | D-BMR11 | "the broker's text never reaches the model" | the broker's text reaches the model to name the ask and propose references; the draft is still written from 360's facts, never copied from the email |
| X-4 | D-BMR4 (allowlist) | dispatcher mailboxes: no attachment call | attachment call allowed on a dispatcher's message only when D-BMW6's test passes first |
| X-5 | Q-BMR6 | envelopes 90 days | 14 days; text 7 days (D-BMW8) |
| X-6 | Q-BMR8 | ask Alex for the broker reference | answered: `blnum` (F10) |
| X-7 | DISPATCH-WORKERS-PLAN §3 "D-BMR4, D-BMR7, D-BMR11 unchanged" | | changed by X-1–X-4; Q-DSW2 (b) "read rate confirmations in the dispatcher's own mailbox" is no longer closed by them |
| X-8 | LUMPER-REVISED-RC-PLAN D-LRC3 / LRC6 ("a mailbox dispatchers forward to comes later") | | replaced by D-BMW6: no forwarding, the worker finds it in the dispatcher's own mail |

## 4. Decisions

**D-BMW1 — One worker, `broker_mail`, on the harness.** It uses the same playbook registry, settings
(off / shadow / on), run ledger, cost cap and fallback as idling and repairs (D-ORC46–61). When the AI is
down, the code steps still run (D-ORC54): kinds, matching and noise work, and asks stay `other`.

**D-BMW2 — Code decides kinds and matches; the AI reads.** Kinds come from rules in code: a domain list
for system senders, offer and auto-reply patterns, and our own domains. The AI is asked only about what code
could not place. A load match is accepted only when code finds it in `loads` / `mcleod_dispatch_movements`
for this org: the AI may propose a number, never a load. That is the harness's rule for every worker.

**D-BMW3 — Matching by the broker's number first.** Match order:
1. `blnum`;
2. `consignee_refno`;
3. our order `ref`;
4. stop PO.

Each match must also pass a customer check: the sender's domain belongs to the load's McLeod customer.
McLeod holds no e-mail domain for a customer, so the map is learned (audit A5):
- **Cold start:** a match on the broker's own number (`blnum`) counts alone.
- **Once a domain has 3 confirmed matches to a customer:** a match on that customer's load from a
  different domain is `several`, not `one`.
- **Kept per org.** Matching runs in the database door (D-BMR8 kept), with index lookups (0748's pattern, built-ins in
the index expression).

**D-BMW4 — Text storage.**
- **Table:** `broker_mail_texts` (org, message id, text ≤ 64 KB, quoted history cut, stored_at), RLS on,
  no client policy.
- **Who can read it:** through the API only, by the dispatcher whose mailbox it is and by holders of
  `dispatch.broker_mail_all`.
- **Purge:** after 7 days.
- **Stored only for the kind "broker about our load"** (audit A3): not for internal mail, noise, offers, or
  "other". "Other" can be a dispatcher's personal mail from outside.
- **Not evidence:** it is a working copy, not in `RETENTION_FORBIDDEN`.

**D-BMW5 — What the AI is given and returns.**
- **Given:** the text (quoted history cut), the subject, the sender's domain, and the candidate loads
  code found.
- **Returns, as a typed tool:**
  - `kind_if_unclear`;
  - `asks[]`, one or more of: ETA, location, tracking link, appointment, POD, delay reason, rate / revised
    RC, detention / layover, other;
  - `urgency`;
  - `references[]`, for code to verify.
- **Model:** the cheapest profile that passes the replay corpus (BMW-0). A per-org daily cost cap applies,
  as for the other workers (Q-ORC cap).
- **Cost (audit A6):** 4,898 external, non-noise messages in the first 7 days, about 700 a day. At about
  2k tokens each on the small profile, that is a few dollars a day. The cap is set at 3× the shadow week's
  measured cost.

**D-BMW6 — Revised RC: filed with no person (R2).** The test, in code:
1. the message matches a load whose order has an **open lumper case**;
2. the kind is broker-about-load;
3. the AI's asks include rate / revised RC, or the subject says so;
4. the message has a PDF attachment.

Then, and only then, the gateway fetches that one attachment (X-4). The door hands the gateway the
message's id for this fetch only after checks 1–4 passed in the database (audit A7); the gateway's
allowlist refuses an attachment URL for any message the door did not name. The AI reads the PDF and returns order or broker load
number, total, and lumper line. Code checks two things:
- the number is this load's;
- the amount covers the lumper paid.

If both checks pass, the file goes onto the lumper case as its revised RC (D-LRC3's "received"), with the
source message recorded. If either fails, the case gets a task: "RC found, check it", with the file
attached. The watch lasts as long as the case is open, which is the only reading past 7 days (R2). Case
files stay append-only (D-LRC12).

**D-BMW7 — Where people see it (D-ORC57: no new page).**
- **Dispatch board and load page:** a "Broker waiting · ETA asked · 35 min" badge on the load.
- **Broker mail page, rebuilt on the queue pattern:** a list beside a docked side column (§6.2a, as on
  Follow-ups). The list has one row per load, ranked:
  1. ETA, location or tracking asked while the load is moving;
  2. appointment or POD;
  3. time waited.

  The side column shows the **email text** (R3), the load's live facts (Samsara position, next stop,
  appointment, HOS), and a ready reply that the dispatcher puts in their own Outlook with one click
  (D-BMR11's draft path, kept).
- **Never on a queue:** noise and offers.

**D-BMW8 — Retention.** Envelopes 14 days (the week report and answered history). Text 7 days. Messages
tied to an open lumper case are kept until the case closes. Cycle and cursor tables are unchanged.

**D-BMW9 — Load-board offers are kept as a kind only.** They are not queued. Load Sources (LOAD-SOURCES
research) can read them later; nothing in this plan acts on an offer.

**D-BMW10 — Replies are never sent by 360 in this plan.** The worker drafts and the dispatcher sends. Sending
an ETA reply by itself is Q-BMW1, a later rung.

**D-BMW11 — The AI's read is a stage of its own, before the worker's turn (2026-12-09, BMW-4).** Each load email
with stored text is read once by the small model through a typed tool (`brokerMailReadSchema`): the AI's view of
the kind, the asks, the urgency, and up to five references. The read is stored in `broker_mail_reads` (0756) with
the model, the prompt version, the tokens and the cost. The database, not the API, checks the references against
this org's loads (`broker_mail_record_read` → 0750's `mailgw_match_loads`): a load is named only on exactly one
match (D-BMW2). Why a stage and not the harness's worker turn: a turn exists to choose an ACTION (D-ORC62), and
reading an email chooses none. The repair-bills worker has the same split: the document reader reads the bill, and
the playbook decides on the read. The `broker_mail` playbook (runs, modes, the reply draft as its action) arrives
with BMW-5, and reads these rows as its facts.
- **Switch:** `BROKER_MAIL_READING` (Parameter Store `/silvicom/<env>/api/BROKER_MAIL_READING`, `on`|`off`), off
  by default, as `REPAIR_BILL_READING` is. The gateway's `body_reading` must also be on: no text, nothing to read.
- **Bounds:**
  - only messages received in the last 24 hours;
  - at most 20 a minute per carrier;
  - a daily ceiling of $2 per carrier (`BROKER_MAIL_READ_DAILY_BUDGET_MICRO_USD`, about twenty times the
    estimate), reset to 3× the Shadow week's measured cost (D-BMW5);
  - tokens counted in the carrier's monthly AI limit (`org_usage_month`).
- **Shadow:** nothing shows a read to a person until BMW-7. The message's word-rule `ask_kinds` are unchanged.

**D-BMW12 — The replay corpus is kept outside the public repository (Q-BMW8 ruled (b), owner, 2026-12-10).**
- **Where:** `s3://silvicom-replay-corpora-891568748437/broker-mail/` (us-west-2; public access blocked, encrypted,
  versioned, TLS only; `infra/replay-corpora-bucket.sh`, owner-run), with a working copy in `.local/broker-mail/`
  (gitignored). The tool refuses any other directory inside the repository.
- **What the repository holds:** the corpus's shapes, the scorer and ten emails written by hand for CI
  (`apps/api/src/modules/broker-mail/replay/`). A test refuses any address but example.com and any phone outside
  the 555-01xx fiction range.
- **Labels:** a larger model (Opus 5.5) drafts each label, and a dispatcher confirms or corrects it on the review
  sheet (the D-ORC112 rule). Only a confirmed email is scored.
- **Sample:** 200 load emails, round robin across matched or unmatched × the first word-rule ask, so rare asks are
  in it. Drawn on or after 2026-12-16, from the ~2,000 texts still stored then.
- **Bars before a read is shown to a person (BMW-7):** kind 95 %, asks F1 85 %, urgency 80 %, the load's number
  among the references on 90 % of the emails that name one. An email the model would not finish counts as wrong.
  The cheapest model that passes them is production's (D-BMW5).
- **Retention, the one exception to D-BMW8's 7 days:** these 200 texts are kept as long as the corpus is the read's
  answer key. They are deleted when the corpus is replaced or the read is retired, and old versions after 30 days.
  The bucket is readable only with the account's own credentials.

## 5. How we will know it works (measured weekly, no new page)

- Share of broker-about-load messages linked to one load: from 0.1 % to ≥ 80 % on the replay corpus before
  `on`.
- Rows a dispatcher sees per day: from about 780 "waiting" emails to the loads that really wait.
- Revised RCs filed by the worker / lumper cases closed with an RC on file.
- Median minutes from a broker's ETA question to the reply.

## 6. Steps

| Step | What | Size | Needs |
|---|---|---|---|
| BMW-0 | Replay corpus. A labelled sample: 200 messages across kinds, asks, and matched or unmatched. Anonymised under the public-repo rule. It is the answer key for every later step | S | — |
| BMW-1 | Matching on `blnum` / `consignee_refno` plus the customer check (migration, door only). Ships alone first: the biggest gain, no visual change | S | — |
| BMW-2 | Kinds in code: system-sender list, offer and auto-reply patterns; noise leaves the queues | S | BMW-0 |
| BMW-3 | Text: `body_reading` on, `broker_mail_texts` table + purge, gateway stores the cut text | M | Q-BMW2 |
| BMW-4 | AI read of each load email (asks, urgency, references), code verifies, Shadow first (D-BMW11). The `broker_mail` playbook's runs come with BMW-5 | M | BMW-1..3 |
| BMW-5 | Reply facts + draft from live load facts (Samsara, stops, HOS) | M | BMW-4 |
| BMW-6 | Revised RC: attachment call (X-4), PDF read, lumper case filing or task | M | BMW-4, Q-BMW3 |
| BMW-7 | Page rebuild on the queue pattern + badge on the board and load page; design check desk + phone with screenshots before merge | M | BMW-4 |
| BMW-8 | Retention change (D-BMW8) | S | — |
| BMW-9 | **Lumper backlog (audit A1, Q-BMW6).** A one-time search of the approved mailboxes for each open case's broker load number (`blnum`, on all 123 cases), 60 days back. Uses one new Graph shape, a mailbox search, allowed only for numbers the door hands out. Results go through D-BMW6's checks | M | BMW-6 |
| BMW-10 | **Texts per waiting load (audit A4).** The P3 texts (D-BMR10) fire per load row, after the noise filter, never per e-mail. Stay off until this ships | S | BMW-2 |
| BMW-11 | **The other dispatchers (audit A2, Q-BMW7).** 7 of 18 roster addresses are read. Invite and link the rest, each address approved by the owner (D-BMR16's list) | S, operational | owner |

BMW-1, BMW-2 and BMW-8 can start now. Order of release: BMW-1 → BMW-2 → BMW-3 → BMW-4 (shadow) → BMW-5/7
together → BMW-6.

## 7. What this plan does not do

Send anything to a broker; book or answer an offer; read a mailbox outside the owner's approved list
(D-BMR16); store attachments other than a revised RC for an open lumper case.

## 8. Open questions (recommendation first; the build proceeds on it unless ruled otherwise)

| # | Question | Recommendation |
|---|---|---|
| Q-BMW1 | May the worker send an ETA reply by itself when the facts are fresh (position < 5 min old, no exception)? | **Not now.** Drafts only until the shadow weeks show the drafts go out unchanged |
| Q-BMW2 | Text kept 7 days, readable by the mailbox's dispatcher and "see all" holders? | **Yes** |
| Q-BMW3 | A revised RC that passes both checks is filed with no person? | **Yes**; a failed check becomes a task on the case |
| Q-BMW4 | Envelopes 14 days instead of 90? | **Yes** |
| Q-BMW5 | Daily AI cost cap for this worker | Same as the other workers' per-org cap; this worker's share measured in shadow |
| Q-BMW6 | One-time 60-day search for the open lumper cases' revised RCs? | **Yes** (BMW-9) |
| Q-BMW7 | Invite and link the dispatchers not read today? | **Yes**, each address on the owner's approved list |
| Q-BMW8 | **Ruled (b), 2026-12-10 → D-BMW12.** **Where the BMW-0 corpus lives, and who confirms its labels** (raised 2026-12-10, blocks BMW-0). The repo is public. Measured on production on 12-10: 291 load emails had their text stored in the first ~21 hours, and 169 of them carry an e-mail address and 162 a phone number, besides names, signatures and street addresses. ORC-I0's pattern pseudonymises *structured* fields; free text cannot be scrubbed with the same certainty, and a leak into a public repo cannot be taken back. (a) In the repo, scrubbed (names, phones, addresses, numbers replaced by keyed pseudonyms), with `lint:agent-fixtures` extended to free text; (b) **outside the repo**: the 200 labelled messages kept in a private store in the silvicom AWS account (S3, us-west-2, SSE), fetched by the scorer at run time; the repo holds only the scorer, the label schema and ten hand-written synthetic messages for CI; (c) labels derived from the AI's own reads in Shadow, no corpus | **(b)**: no broker's words ever enter the public repo, and the corpus can still be the answer key. Labels: Claude drafts kind, asks, urgency and the expected load for all 200; a dispatcher confirms them (the D-ORC112 rule for tires). Not (c): a read graded against itself proves nothing. The texts are purged after 7 days (D-BMW8), so the sample is drawn from one week of texts, ~12-16, when about 2,000 exist |

## 10. Audit, 2026-12-09 (before the build)

| # | Finding | Fix |
|---|---|---|
| A1 | 114 of the 123 open lumper cases had no movement in the last 7 days. Their revised RC most likely came before the reader started, so D-BMW6 alone never finds it | BMW-9 |
| A2 | Only 7 of 18 roster addresses are read, so brokers writing to the other 11 get nothing | BMW-11 |
| A3 | D-BMW4 kept text for "not noise", which includes a dispatcher's personal mail from outside | Text only for broker-about-load (D-BMW4) |
| A4 | P3 texts would fire per e-mail, noise included | BMW-10 |
| A5 | The customer check had no start: McLeod holds no customer domain | Cold-start rule (D-BMW3) |
| A6 | No AI cost estimate | Measured and capped (D-BMW5) |
| A7 | The attachment fetch's security test was not stated | The door names the message; the allowlist refuses any other (D-BMW6) |

Owner: "go" on every recommendation, Q-BMW1–7.

## 9. Progress log

- 2026-12-09 — Plan written from the owner's review of the live pages ("nothing useful, no intelligence,
  not our design") and rulings R1–R4. Measurements F1–F14 taken on production the same day.
- 2026-12-09 — Audited (§10, A1–A7) and approved. Steps BMW-9–11 and Q-BMW6–7 added.
- 2026-12-09 — BMW-1, BMW-2, BMW-3 and BMW-8 released. Gateway runs finish again: postgres.js pipelining through
  Supavisor stalled every run until `max_pipeline: 1`. `body_reading` was turned on by the owner at 18:38 UTC.
  In the first 15 minutes 8 of 9 load emails had their text stored, and no other kind did.
- 2026-12-09 — BMW-4 built: the read stage (D-BMW11), with `broker_mail_reads` (0756) and the `broker-mail-read`
  job in the `mail` lane. It is off until the operator sets `BROKER_MAIL_READING=on` after the release.
- 2026-12-10 — PR 3243 (BMW-4, 0756) merged to main as b9af203; it ships with the next release, and the reads stay off
  until `BROKER_MAIL_READING=on`. BMW-0 stopped on Q-BMW8: where a corpus of brokers' own words can live while the repo
  is public.
- 2026-12-10 — Q-BMW8 ruled (b) by the owner ("proceed as recommended"), recorded as D-BMW12. BMW-0's tools are built:
  `orc:broker-mail-corpus` (export, confirm, score, push, pull), the scorer with its bars, ten emails written by hand
  for CI, and `infra/replay-corpora-bucket.sh` for the owner to run. The sample is drawn on or after 12-16.
