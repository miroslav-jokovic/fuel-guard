# 2026-12-04 — ORC-CN1b: the signed consent form is sent, not only copied

The owner's gap on CN1: D-ORC80 ruled "send the link to ALL drivers to sign, like the applicant signing". CN1 shipped
a per-driver "Get form link" copy button. Nothing sent the link, and nothing reached every driver.

## What landed

- **Send form** on the driver's consent panel (`DriverContactConsent.vue`). It emails the driver a NEW link through
  the mailer every driver email already uses (`lib/mailer.ts`, as training's links do). The link they held stops
  working (0718's one-live-link rule). It reads "Send form again" once one went, and disappears once they signed.
  It is off, with the reason in its title, for a driver with no email.
- **Send consent forms** in the Drivers list's header (`DriverConsentBulkSend.vue`; a list action, no new page).
  The dialog counts first: who gets one; who is skipped for no email or no mobile number, by name; who is not sent
  again because they hold a live emailed link or have signed. It sends only on the press. The API re-reads the plan
  on send and never takes it from the client. Four sends at a time.
- **Per-driver status** — `not_sent · made · send_failed · sent · opened · signed · expired`
  (`driverConsentFormStatus`, shared, pure). It is read from the newest link's own stamps (0718) and the ledger row
  of the email that carried it; it is never stored twice. A replaced link is never the newest, so "replaced" is not
  a state a driver can be in.
- **Evidence of every send, append-only, no migration.**
  - Each send writes one communications-ledger row (0694), keyed to its link (`email:driver_consent_link:<linkId>`),
    with its `sent` or `failed` event, authored by the office member who pressed Send.
  - It also writes an audit row (`driver_consent.form_emailed` / `form_email_failed`) naming the link, beside
    CN1's `link_made`.
  - The token never reaches the ledger: `redactLinks` keeps the site and drops the path. A test pins this.

## Never by text

Email only, in both paths. The coordinator allowed SMS for a driver who already holds a texts grant; it is not
built. A driver who already said yes to texts is the one who needs the form least. And the line's filing (877)
names the spoken script, not a form invitation. A driver with no email is named in the dialog, so the office can add
the email on the roster or use Get form link and hand it over.

## ⚠ What a signed form permits (D-ORC93)

A form grant (`web_form`) lets nobody text the driver from +1 877 503 0525: that number's filing names the spoken
script only. Texts under a form grant go from the THIRD toll-free number, and only once its CN2 filing is
verified. Until then a signed form is recorded evidence and covers automated calls. For texts it does nothing — the
line's strict grant check (#3035) still requires the 877's own agreement row. Teaching the line which number a
consent came through is 0722 (#3048) plus its reader, the next merge after 0722 is on production.

## Proven by

- `driverConsentFormSend.test.ts` (api) — "emails a new link, replacing the open one, and records the send in the
  ledger keyed to that link and in the audit log", "a driver with no email is refused with the way round it, and
  keeps the link they hold — nothing is made or sent", "sends to nobody it skipped, and returns the skipped drivers
  by name".
- `driverConsentFormSend.test.ts` (shared) — "signed beats expiry, and an unsigned link past its date is expired
  however far it got".
- `e2e-apply/consentFormBulkSend.spec.ts` — "an admin emails the consent form to every driver who has not signed,
  after seeing the count and who is skipped".
