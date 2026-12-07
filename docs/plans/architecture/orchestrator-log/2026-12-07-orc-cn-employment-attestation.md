# 2026-12-07 — Company drivers' consent is already given; the owner records it (D-ORC121, Q-ORC55)

## What the owner said

1. "I think you forcing these approvals from drivers is not right. We are not sending them promotional and
   advertising messages and calls. These are messages for the job they are doing in our company. Also they are all
   company employees. They are already receiving and sending messages daily and calling and receiving calls daily.
   This is part of internal communication. Please research this better."
2. "We have oral consent from all drivers already, because this is how we are operating, and all load information
   they are already receiving in SMS."
3. "Only drivers that are driving for owner operators are 1099, so we can send these consent forms to them. We
   already have a record in our system for this." (That record is `drivers.driver_type`, `company` /
   `owner_operator`, with `organizations.default_driver_type` when blank — `resolveDriverType`.)

## What the research found (2026-12-07; law-firm summaries and FCC pages, not legal advice — Q-ORC55)

| Question | Answer | Source |
|---|---|---|
| Consent for job-related (non-marketing) automated texts/calls to an employee's mobile | Prior express consent, which may be oral; giving the number to the employer for the work is that consent for closely related calls. Written consent is for telemarketing only. | National Law Review / TCPAWorld employer guide; Littler on the Ninth Circuit; 47 CFR §64.1200(a)(2) |
| Are our texts "autodialer" calls at all? | Likely not: *Facebook v. Duguid* (2021) limits an ATDS to random/sequential number generation; texts to a stored roster are not that. | Hunton; Manatt |
| AI voice calls | An AI voice is an "artificial voice" (FCC 24-17), so the call needs prior express consent — the same kind, no separate written consent for a non-marketing call. | FCC 24-17 |
| Opting out | Any reasonable means, category-specific allowed; the revised rule in force 2026-11-25 (summaries; the order itself not read). Unchanged here: D-ORC73. | National Law Review; Nelson Mullins |
| Carrier (toll-free) rules | Not law, but enforced: every program needs a documented opt-in, employees included; employment paperwork and a verbal script are accepted evidence. | Sinch, Bandwidth, Telnyx verification guidance |

So the law did not require asking company drivers again. What 360 lacked was a RECORD: the send gates read
`driver_contact_consents` and `driver_text_numbers` only, and production had no row for any driver.

## What was built (this branch)

- `0730_driver_consent_attested.sql`: grant method `attested` (owner's word; `recorded_by` required).
- `@silvicom/shared` `driverConsentAttestation.ts`: the owner's words (`DRIVER_EMPLOYMENT_ATTESTATION`, under the
  line's 600-character `consent_text`), the pure planner, the request schema.
- API `POST /api/driver-consent/attest/plan` and `/attest`, admin-only (`drivers.consent-attestation`): attested
  grants per channel in one insert, then the line's agreement with the same words, then one audit row
  `driver_consent.employment_attested`. Never over a STOP or a revoked channel; a re-run finishes a cut-off run.
- The bulk form send skips anyone already agreed (`DriverConsentBulkPlan.agreed`), so it now reaches the 1099 drivers.
- Drivers list: "Record existing consent" (admin only) beside "Send consent forms"; the Consent cell reads
  "company driver, on file" for an attested grant.

## What the owner does, in order

1. Check the driver type of the drivers who drive for owner-operators on their driver pages (the dialog lists who it
   reads as owner-operator; anyone in the wrong group is fixed there first).
2. Drivers list → **Record existing consent** → read the names and the words → tick → Record.
3. **Send consent forms** → it now emails only the drivers who have not agreed — the owner-operators' drivers.

## Not done here, named

- `via_number` (0722) is still written by nobody; attested rows leave it null as verbal rows do. The step that
  teaches the line which number a consent came through covers them.
- The CN2 filing text for the third number gains the employment opt-in sentence in D-ORC121; it is not submitted.
- The heads-up text before AI calls start (recommended, not required) is V2's, not this step's.
