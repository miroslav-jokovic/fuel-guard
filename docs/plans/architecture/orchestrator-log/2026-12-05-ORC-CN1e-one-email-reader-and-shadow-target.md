# 2026-12-05 — ORC-CN1e: the consent panel reads the driver page's email; Shadow says where a text would have gone

## 1. Design check, consent panel and Drivers-list send (owner's standing rule, 12-05)

Checked in Chromium on a built dist at 1440 and 390 px. The references are the driver page's own redesign
(`docs/plans/roster/screenshots/dp5-*`, its "App and messages" card) for the panel, and TrailersPage plus
DESIGN-SYSTEM-CONTRACT §5 and §6.1–6.3 for the list and dialog. Screenshots: `screenshots/cn1e-*`; the list flow is
`cn1d-*`, taken in #3072 and unchanged since.

- **Fixed: at a desk, the four actions broke into two ragged rows** beside a long cut-off sentence. They now stay
  on one row from `lg` and the words wrap (`lg:shrink-0 lg:flex-nowrap`).
- **Fixed in #3072, re-checked here:**
  - the dialog's §6.2 anatomy (a `space-y-6` body, one labelled section for each part);
  - the panel stacking on a phone.
- **No difference left:** the Drivers list's selection bar is `BulkActionBar` with `size="sm"` actions and a
  `#note`, as §5 asks.

## 2. One reader for the driver's email (lane Orange's page, #3077)

The panel used to show the consent API's copy of `drivers.email` (`form.email`, `form.emailCutOff`). An Edit on the
Contact card did not refresh that copy, so the card and the panel could disagree until a reload.

Now:
- The panel reads the driver page's own driver row (`props.driver.email`, `email_source`), the row the Contact card
  shows and Edit refreshes.
- Its warning is the card's rule: `driverEmailCutOff`, moved into Orange's `driverEmail.ts`, so the Overview, the
  panel and every send call the one function.
- The panel names the address Send emails ("Send form emails …"). When that address looks cut off, the panel shows
  the card's sentence and Send is off.
- `email` and `emailCutOff` are gone from `DriverConsentFormState`. Nothing else read them.

The sends now read `drivers.email_source` (0723, merged in #3064 before this). A 28-character address the office
typed itself (`manual`) is mailed; McLeod's at-limit one is not. This lifts the conservative `null` that CN1d
passed.

## 3. D-ORC118 support for lane Purple: where Shadow's text would have gone

The Shadow `would_act` step for `messaging.notify_driver` now carries `detail.target`:

```
{ driverId, driverName, to, hosVehicle }
```

- `to` is the E.164 number the line would have texted: `normalisePhone(drivers.phone)`, the same value the send
  uses.
- `hosVehicle` is `drivers.current_hos_vehicle` at that moment.
- All four values come from the one read the text's own doors made (`textPreflight` → `textDriverShadow`). There is
  no second lookup.
- `to` is null when the doors stopped before the driver was read (no carrier name, opted out) or the driver has no
  usable number.

Plumbing:
- An executor's `precheck` may now return `{ wouldStop, target }` (`OpsShadowAnswer`, ops/runtime.ts) as well as
  the old string or null. The call executor is unchanged.
- `shadowStop` passes `target` through, and the runner stores it beside `wouldStop`.

No migration: `detail` is jsonb. Lane Purple's wrong-fact check reads `detail.target` and compares it with the
facts the step stored (`cf.stored`, the truck and the place) at the same moment.

## Proven by

- `textDriver.test.ts`:
  - "names the driver, the number the line would have texted and their truck, from the read the doors made — sending
    nothing"
  - "still names the driver when the doors stop it — the number is null when there is none to text"
- `runTurn.test.ts`: "Shadow records where the text would have gone when the executor says (D-ORC118), beside why it
  would have stopped".
- `DriverContactConsent.test.ts`:
  - "names the address Send emails, from the driver row the Contact card shows"
  - "a cut-off address turns Send off with the Contact card's sentence; the office's own typed 28 characters does
    not"
- `driverConsentFormSend.test.ts` (api): "a 28-character address the office typed itself (email_source 'manual',
  0723) is mailed — McLeod's at-limit one is not".
