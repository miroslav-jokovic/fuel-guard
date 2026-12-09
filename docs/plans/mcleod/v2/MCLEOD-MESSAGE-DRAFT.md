# DRAFT — not sent. Message to McLeod Software, via Ron (McLeod API Kit v2)

**Status:** draft rewritten 2026-12-09 for the owner to send. Claude does not send it. It is the ONE message to McLeod
for the whole API Kit and for the dispatch workers (`architecture/DISPATCH-WORKERS-PLAN.md`): every question is here,
so no second message is needed.

**What changed on 2026-12-09, and why.** The 2026-11-27 draft asked McLeod to enable the Direct-Hosted API for a
machine in our office to call. The owner's direction of 2026-12-09 (D-DSW15) is that Silvicom 360 calls McLeod's API
straight from its own hosting on AWS and the office connector stays as it is, so item 1 now asks how that is done, and
everything after it is written to hold for either answer. The owner's ruling of 2026-12-08 adds order creation and
truck assignment (items 7 and 9 – 12), and "order entry" leaves the list of things the integration user is denied
(item 6). Nothing the first draft asked was dropped.

**Not decided here: who is in Cc.** The first draft copied our IT, because McLeod would enable the API on a server IT
runs. Whether that is still so depends on the answer to item 1, which asks McLeod what it needs done on our server
and by whom. The owner chooses the Cc line when sending.

**Before sending, the owner fills in** (this repository is public, so the real values are never written here):
- `<company name>` — Silvicom's legal name as McLeod has it on the order;
- `<order reference>` — the API Kit order or quote number from the 2026-11-19 purchase, if there is one;
- `<integration user>` — the LoadMaster web user name we propose (for example the company name plus "360").

---

**Subject:** API Kit for our self-hosted LoadMaster 22.1 — how our hosted application reaches it, enablement, and
technical questions (`<company name>`)

Hi Ron,

Thank you for the API Kit (`<order reference>`). Please pass this to whoever handles API enablement. We build the
integration ourselves: Silvicom 360, our own operations application, hosted on AWS. Everything we need is in this one
message.

1. **How does an application hosted outside our office reach the API?** Silvicom 360 runs on AWS and sends every
   request from one fixed public address. We want it to call McLeod's API directly, not through a machine in our
   office. Our LoadMaster is self-hosted, version 22.1.
   - **Cloud-Hosted, through the Innovation Hub:** is it available to a self-hosted 22.1 customer? What does it need
     installed or opened on our LoadMaster server, and who does that work? What does it cost on top of the API Kit?
     Does it carry every operation in item 7, including `PUT /orders/create` and `POST /dispatch/assign/{movementId}`?
     Which headers and keys does it use, and what are its limits?
   - **If only Direct-Hosted `/ws` is possible for us:** is it supported to let one outside address reach `/ws` over
     HTTPS? What does McLeod recommend for that (which port, a reverse proxy, the certificate), and does anything in
     our licence forbid it?
   - Which of the two do you recommend for an application like ours, and why?

2. **Enable** the API, in the form item 1 settles, on our LoadMaster 22.1 production, and on a test company or a test
   server we may write to. Can McLeod set up that test company, and is there a charge? What does McLeod need done on
   our server to enable the API, and can your support do it through the access you already have? If 22.1 cannot,
   which version is needed? Does enabling need a restart or a downtime window?

3. **What the order covers, in writing:** the API on 22.1 in the form item 1 settles; any per-user, per-seat or
   per-call charge; the test company; a named technical contact for enablement. Our owners approved a fixed price of
   about $750 a month; any other charge (per call, per seat, a module, an upgrade) we need to know before we use the
   feature that causes it. Two uses are new since the order and we want them named as covered: **creating orders** and
   **assigning the driver, tractor and trailer**, both through the API. Separately: McLeod offers an AI order-creation
   interface through certified partners. Is it available on 22.1, at what price, and does our own use of
   `PUT /orders/create` need a certification or a partner? (One clause for a later plan: is Symphony licensed for us?)

4. **Address and certificate:** the base URL our application calls; for Direct-Hosted, its TLS certificate (PEM) and
   SHA-256 fingerprint, and whether the name on it is a DNS name. Please also confirm the values of
   `loadmaster.ws.useServerTimezone` and `loadmaster.api.maxresultsize` (we read them too).

5. **Company ids:** the `AnywhereCompanyID` for each of our companies and for the test company; is it `company.id` or the
   instance code? For Cloud-Hosted, the tenant value as well.

6. **The integration user:** the steps to create it, and who can — a LoadMaster administrator on our side, or your
   support during enablement? Type `Users` only. Does LoadMaster user security (menu and table permissions) apply to
   API calls? Can the user be denied billing, settlement, deduction, payroll, wire and every delete while keeping the
   operations in item 7?

7. **Operations that user must reach.**
   - Reads: `GET /metadata`, `/movements/search`, `/movements/{id}`, `/stops/{id}`, `/auditTransactions/search`,
     `/orders/search`, `/orders/{id}`, `/drivers/new`, `/drivers/{id}`, `/drivers/search`, `/tractors/{id}`,
     `/trailers/{id}`, `/images/{rowType}/{rowId}`, `/images/{id}`, `/images/{rowType}/{rowId}/documentTypes`,
     `/serviceFailures`, the customer and location reads item 10 asks about, and TableRowService reads of `stop`,
     `callin`, `equipstatus` and the driver "reason for leaving" code table.
   - Writes: `PUT /orders/create`, `POST /dispatch/assign/{movementId}`, `POST /dispatch/clearStop/{id}`,
     `POST /images/{rowType}/{rowId}/{documentTypeId}`, `PUT /drivers/create`, `PUT /driver/update`,
     `PUT /tractors/update`, `PUT /trailers/update`, `PUT /stop/update`, `PUT /callins/create`,
     `PUT /equipstatus/create` (through TableRowService as `Users`, since EquipStatusService is a Drivers-role
     service); `POST /users/login` and `/users/logout`.
   - Do all of these exist on 22.1? We have read them only in another version's public documentation.

8. **Sign-in:** token or `/users/login`? Token lifetime? **If the user is disabled, does a token already issued stop
   working at once?** Does a login hold a concurrent licence seat, and what `X-com.mcleodsoftware.LicensingAgent` value
   should an integration send?

9. **Creating an order (`PUT /orders/create`).** Our dispatcher approves each order in Silvicom 360 before it is sent.
   - Which fields are required on our install? How do the stops, their appointments, the rate, accessorials,
     reference numbers, commodity and equipment type go in the body? Is there a `GET /orders/new` that returns an
     empty order with our defaults? What does `autorateOrder` do, and can we send the agreed rate ourselves instead?
   - Does creating an order create its movement? Which ids come back (order, movement, stops)? Can one create
     produce more than one movement?
   - If an order with the same customer and reference number already exists, is the second one refused or accepted?
     How do we search for it first?
   - What does a created order set off: billing status, an EDI reply (a 990, for a customer set up for EDI), a
     service-failure or audit record, a customer notification? Which user does it show as "entered by"?
   - Can an order created in error be voided or cancelled through the API? Which HTTP codes and refusal texts can
     the create return?

10. **Customers and locations.** Which calls search them and create them? When the broker or a stop's location is new
    to McLeod, does the order create refuse, or create the customer or location itself? How does a customer on credit
    hold show through the API, and is an order for it refused? Does the customer record hold the broker's MC or DOT
    number, and in which field?

11. **Assigning (`POST /dispatch/assign/{movementId}`).** Does it run the same logic as a dispatcher's assignment in
    LoadMaster: status, driver and equipment checks, driver pay, notifications, and the fuel-card prompts your EFS
    integration writes on dispatch? What do its override fields skip, and can the integration user be denied them?
    Is there a call to unassign? Which HTTP codes and refusal texts can it return (driver already assigned, equipment
    out of service, hours)?

12. **EDI tenders.** For a load a customer tenders by EDI, the order is created without keying. Can the API tell us
    that an order came from a tender, so that we never create a second one for the same load?

13. **Dates and times:** do API dates carry a UTC offset, or are they the server's local time without a zone? To what
    precision does `clearStop` keep a time — seconds or minutes?

14. **`clearStop`:** is departure-only accepted? Must the stop be the next uncleared one? What happens on a second call
    for a stop already cleared? For a late stop with no `delayCode`: refused, or a service-failure record created? Does
    it run the same logic as a dispatcher's clear (status, EDI 214, notifications, billing, pay)? Which HTTP codes and
    refusal texts can it return?

15. **Un-clear:** is there any API way to un-clear a stop? (We expect none.)

16. **Call-ins:** does `PUT /callins/create` with `new_eta` update the stop's ETA, and can it trigger an EDI 214 or a
    customer notification?

17. **TableRowService:** which fields of `stop`, `driver`, `tractor` and `trailer` accept updates? Is an update partial
    (only the fields sent) or does it replace the whole row? Does `PUT /stop/update` with `eta` run dispatch logic? Is
    there a concurrency check? Is ending a driver who holds a truck or a dispatched load refused?

18. **`drivers/create`:** which fields are required on our install? Is `social_security_no` required? (We will never send
    it; if it is required, we will not use the create.)

19. **Images — where they land.** On our install, does `POST /images/...` file into DocumentPower, the imaging that our
    billing reads? Does it need the DocumentPower third-party image module, and is it licensed for us? Is the file
    stored at once or staged for a batch, and how long until `GET /images/{rowType}/{rowId}` lists it? Does the POST
    answer return the stored image's id or a batch id? May we read our own API documentation pages for our tests (never
    redistributed)?

20. **Audit:** is the audit on for `movement`, `stop` and `orders`, and for how many days is it kept (`audit_log_tx`
    purge)?

21. **Rate and upgrades:** is there a call limit? Our plan: at most 2 calls a second, one at a time, about 1,000 calls a
    day. Do the calls stay the same across upgrades, 22.1 to 26.2 included?

Thank you,
Miki
