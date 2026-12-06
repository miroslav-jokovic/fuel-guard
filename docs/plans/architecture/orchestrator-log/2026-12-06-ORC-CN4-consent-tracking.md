# 2026-12-06 — ORC-CN4: tracking who has signed, on the Drivers list, for Dispatch and Safety

**Owner, 2026-12-06:** "We will send forms to drivers with emails to sign; dispatchers and Safety will follow up on
who didn't finish signing and call them. On the Drivers page mark who finished and who didn't, and sort the table by
it so we can track it."

## Measured before building (production, read-only, 2026-12-06)

- 204 active drivers, 190 with an email. `driver_contact_consents`: **0 rows**. `driver_consent_links`: **0 rows** —
  nobody has pressed Send yet, and the front desk's phone yeses were never recorded in 360.
- Every consent route asked `dispatch` alone. A safety manager holds `dispatch: none`, so Safety could not see consent
  anywhere — not the driver page's panel, not a send.
- Status existed only per driver (the driver page's panel); nothing answered "who has not signed" across the fleet.

## What landed

- **Who:** `DRIVER_CONSENT_SECTIONS = ["dispatch", "safety"]` (shared) — viewing either section reads consent,
  managing either sends the form and records a spoken yes. The API's `consentGate` and the web's `useConsentAccess`
  both read that one list; the section matrix still decides who holds which section. So: admin, fleet manager,
  dispatcher, safety manager act; an auditor reads; a recruiter or accountant sees nothing. The route index
  (`docs/api/ROUTES.generated.md`) shows the eight routes moving from `section(dispatch/…)` to
  `anySection(dispatch/… | safety/…)`.
- **One rule for where a driver stands** (`driverConsentProgress`, shared, pure): a grant on either channel = agreed
  (signed form OR a yes recorded by phone); nothing granted and a channel withdrawn = said no; everybody else = the
  form's own status (opened, emailed, email failed, link expired, link made, not sent). Read from the two places it
  already lives — grants (0713) and the newest link + its email (0718, ledger) — through their existing readers.
  Nothing new stored, no migration.
- **`GET /api/driver-consent/roster`** — every driver of the carrier, org-scoped at each read.
- **Drivers list:**
  - a **Consent** column (sortable: least done first, then said no, agreed last). Each badge has one line under it:
    "Texts · Calls · signed 12/05", "by phone", "Opened 12/04" or "Emailed 12/03".
  - a **Consent** filter (under Filters/More) — Agreed · **Not finished** · Opened, not signed · Emailed, not
    opened · Not sent yet · Email failed or link expired · Said no — each with its count, the other filters as set
    (D-DQ18).
  - `?consent=unfinished&sort=consent` is the follow-up list, and can be saved as a view.
- The driver page's consent panel and the list's Send consent forms now show for Safety too.

## Decisions taken inside the step

- **A spoken yes counts as finished.** The owner's "who finished it": a driver who agreed by phone needs no call.
  "Not finished" excludes "Said no" too — a driver who refused is not chased.
- **Phone cards keep Consent behind the card's disclosure** (`card: "detail"`). The card's figures stay the three
  expiry dates; the filter and sort work on a phone as at a desk. Promote it if the office follows up from phones.

## Design check (owner's standing rule, 12-05)

Built dist, Chromium, 1440 and 390 px, stubbed API (`e2e-apply/consentFormBulkSend.spec.ts`):
`screenshots/cn4-desk-all.png`, `cn4-desk-unfinished.png`, `cn4-phone-unfinished.png`. Badges are `BADGE_BASE` +
`toneClass` with the tone beside the label in shared (`DRIVER_CONSENT_PROGRESS_TONES`); the filter is a
`FilterSelect` in FilterBar's More with its chip (contract §5.5 rule 6), as Home time and Email are.

## Proven by

- shared `driverConsentRoster.test.ts`: "a grant on either channel is agreed, whatever the form says — a yes by phone
  counts as finished", "Not finished is the follow-up list: every progress but agreed and said no; a driver not yet
  read matches no word", "consent is Dispatch's and Safety's: a dispatcher and a safety manager each hold one, a
  recruiter neither".
- api `routes/driverConsentRoster.test.ts`: "answers every driver: agreed by form or by phone, said no, opened,
  emailed, not sent — each read scoped to the carrier", "a safety manager reads it too — Safety follows up beside
  Dispatch — and a recruiter is refused".
- web `rosterRows.test.ts`: "Not finished leaves the drivers to call, and each count is the rows its word would
  leave, the other filters as set", "sorts least done first and agreed last, either way round";
  `DriversPage.test.ts`: "offers the consent send to a safety manager too, and to nobody who only views Dispatch and
  Safety".
- browser `consentFormBulkSend.spec.ts`: "a safety manager sees who has not finished the consent form, least done
  first" (desk and phone).

## Still open (not this step)

- **Texts under a signed form need the third toll-free number (D-ORC93)** — bought and filed (CN2). Until then a
  signed form allows automated calls, and a phone yes recorded with the filed script allows texts.
- The 14 active drivers with no email get a call: read the script and press **Record verbal consent**.
