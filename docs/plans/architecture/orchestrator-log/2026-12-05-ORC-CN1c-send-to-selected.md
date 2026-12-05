# 2026-12-05 — ORC-CN1c: the consent form goes to the drivers the office ticks

The owner's gap on CN1b (12-05): the Drivers list only offered "Send consent forms" to ALL. The office wants to
filter the list, tick drivers, and send to those, with the same count and skip preview. "Every driver not signed"
stays one option. The single send stays on the driver's page.

## What landed

- **The ticks already on the Drivers list choose who gets it.** The list had row checkboxes for the audit binder
  (DQ-INTO-DRIVERS-PLAN DD2). They now serve both, instead of a second selection beside them. The bar under the
  filters (`DriverSelectionBar.vue`, was `DriverBinderBar.vue`) adds:
  - **Select all N matching**: every driver the filters and search leave, not only this page's 20. Filter first,
    then select. Clear is "none".
  - **Send consent form**: opens the dialog on the ticked drivers.
- **One dialog, two choices** (`DriverConsentBulkSend.vue`): "The N drivers you selected" or "Every active driver
  who has not signed".
  - Opened from the header, it is on the second. Opened from the bar, it is on the first.
  - Either way it counts first: who gets an email, and who is skipped with the reason, by name: not an active
    driver, no mobile number, no email.
  - It sends only on the press. The API re-reads who on the send; only the scope comes from the browser.
- **The binder's limit moved from the ticking to the binder.** A tick past 25 used to be refused with a toast.
  Now the selection stands, and past 25 "Build audit binder" and "Print scan cover sheets" are off, with the reason
  on the bar. Both APIs still refuse more than `DQ_EXPORT_MAX_DRIVERS`.
- **API**: `POST /api/driver-consent/forms/plan` and `POST /api/driver-consent/forms/send` take
  `driverConsentBulkScopeSchema`: `{ scope: "unsigned" }` or `{ scope: "selected", driverIds }`, at most
  `DRIVER_CONSENT_SELECT_MAX` (500). They replace CN1b's `GET /forms/plan` and `POST /forms/send-all`.
  - The plan is a POST because 500 ids never go in a URL (the 16 KB `.in()` URL, 12-03).
  - Ids are read in chunks of 100.

## Fixed on the way: archived drivers were "active"

CN1b's "every active driver" read `status = 'active'`. Archiving (0235) sets `archived_at` and leaves `status`
alone, so an archived driver whose status still read active would have been emailed. A driver is now current when
`status = 'active'` AND `archived_at is null`. The "every unsigned" scope reads only those; a ticked archived
driver is named under "Not an active driver".

## ⚠ Admin only, until lane Orange's rule lands

Per the coordinator, 12-05: lane Orange owns driver email, including a shared "email looks cut off" rule (7 McLeod
addresses are cut at 28 characters, `char(28)`). Both bulk sends must call that rule and skip those drivers with
the reason. The rule is on neither main nor Orange's branch yet. So:

- The header button and the bar's Send consent form are shown to an **admin with Dispatch** only
  (`canSendConsent` in `DriversPage.vue`, which says why). The API still asks Dispatch.
- **The next merge after Orange's rule is on main**:
  - The plan calls it.
  - It adds a named `emailCutOff` skip.
  - It drops `session.admin` from `canSendConsent`.

  Nothing here copies the 28-character test; a second copy of it is the workaround the rule exists to prevent.

## Proven by

- `driverConsentFormSend.test.ts` (api):
  - "emails only the ticked drivers who need it, and names a ticked driver who is archived or has no email"
  - "refuses an empty selection, or none at all, before reading anything"
- `driverConsentFormSend.test.ts` (shared):
  - "names a ticked driver who is not active, whatever their form, and sends them nothing"
- `DriverConsentBulkSend.test.ts`:
  - "opened from the selection, sends to the ticked drivers — and every unsigned driver stays one choice away"
- `DriverSelectionBar.test.ts`:
  - "offers every driver the filters leave, not only this page's"
  - "past one binder's limit turns the binder and the cover sheets off and says why — the ticks themselves stand"
- `DriversPage.test.ts`:
  - "offers the consent send to nobody but an admin while the cut-off-email rule is pending"
- `e2e-apply/consentFormBulkSend.spec.ts`:
  - "an admin filters the list, ticks every driver it leaves, and emails the consent form to those only"
