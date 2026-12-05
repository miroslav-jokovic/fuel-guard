# 2026-12-05 — ORC-CN1d: no consent form goes to an email that looks cut off; the send opens to Dispatch

Lane Orange's rule is on main (#3066, `packages/shared/src/driverEmail.ts`): ONE decision on when a driver's email
looks cut off. McLeod's `name_of_spouse` is char(28), so 7 active drivers' addresses fill it, and at least 4 end
".co". Each one passes an address check and bounces. CN1c held the bulk send to admins until this rule existed.

## What landed

- **All three sends ask Orange's rule and mail nobody it flags.**
  - Single send (`emailConsentForm`) refuses `email_cut_off` (422) before a link is made, with the rule's own
    sentence and where to fix it ("Contact & identifiers").
  - The plan behind "every unsigned" and "the ticked" names each such driver under **Email looks cut off — fix it
    on the driver's page**. Each name links to that driver's page, with the rule's sentence beside it.
  - Shared `driverEmailCutOff(email, source)` wraps the rule. Nothing restates the 28 or the domain list.
- **The driver's consent panel says so before anybody presses Send.** `form.emailCutOff` carries the sentence.
  Send form is off, its title says why, and a line reads "Not emailed: …".
- **The admin-only hold is lifted.** `canSendConsent` is `session.can("dispatch")`: the consent section's own gate,
  the one the API's `requireSection("dispatch")` and the panel's Send form already ask. No new list. By
  `SECTION_ACCESS` that is admin, fleet manager and dispatcher. A dispatcher now gets the row checkboxes for the
  consent send without the binder, which stays `roster: manage`.

## ⚠ `source` is null until 0723 is on production

The rule spares a 28-character address the office typed itself (`drivers.email_source = 'manual'`, 0723, #3064,
not merged). Until 0723 is on production and a reader lands, every call passes `null`. The rule reads that as "not
typed by the office", so a typed 28-character address is held back rather than bounced. The next merge after 0723
is on production reads `email_source` in `driverRow`/`scopeDrivers` and passes it.

## Design check (owner's standing rule, 12-05)

Compared with DESIGN-SYSTEM-CONTRACT's references in Chromium, on a built dist, at 1440 and 390 px. Screenshots are
in `docs/plans/architecture/screenshots/cn1d-*`. Two screens already merged did not meet the standard, and both are
fixed here:
- **The send dialog (CN1b/CN1c)** against §6.2:
  - The body was `space-y-3`, and the skip lists were tinted cards inside the dialog under unlabelled
    `p.font-medium` headings.
  - It is now `space-y-6`, with one `<section aria-labelledby>` and `h3.text-sm.font-semibold.text-ink` per part,
    and a description in the header.
- **The driver page's consent panel (CN1b)** at 390 px:
  - The words were squeezed into a third of the width beside a ragged column of four buttons.
  - It now stacks below `sm` and sits side by side from `sm`.

## Proven by

- `driverConsentFormSend.test.ts` (api):
  - "the single send refuses it with why and where to fix it — no link is made, nothing is mailed"
  - "every-unsigned and ticked sends both name the driver with the reason and mail nobody at that address"
- `driverConsentFormSend.test.ts` (shared): "a 28-character address the office typed itself is mailed: the rule's
  way out, once its source is read".
- `DriversPage.test.ts`: "offers the consent send to whoever manages Dispatch — a dispatcher ticks for it, and gets
  no binder".
- `e2e-apply/consentFormBulkSend.spec.ts`: "a dispatcher filters the list, ticks every driver it leaves, and emails
  the consent form to those only".
