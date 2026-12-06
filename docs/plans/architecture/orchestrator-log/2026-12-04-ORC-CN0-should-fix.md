# 2026-12-04 — ORC-CN0: the audit's three remaining SHOULD-FIX items (lane M)

**Audit:** PR #3016. **Blockers:** #3026 (0717). **This PR:** no migration; it follows #3026 (built on its branch,
pushed once #3026 is on main).

## 1. The script the office reads is the API's, and a record echoes its version

Before: the driver page assembled its own copy of the verbal script (a blank carrier, the browser's host) while the
grant stored the carrier's name and the configured site — the words on screen and the words recorded could differ.

- `GET /api/driver-consent/:driverId` now carries `script`: per channel, the words to `read`, the words the office
  `confirm`s by recording, and their `version`, built once by `verbalScript` for this carrier. The page shows only those.
- `POST …/verbal` must echo `versions` for every ticked channel (400 without). A version that is not the one the API
  would store now is refused whole — `409 script_changed`, nothing written: the words moved while the panel was open.
- The panel already showed the number being consented ("This is consent for …", #3026).

## 2. The driver line's send reads both records

`driverLineTexter.send` still needs the number's row (`driver_text_numbers`, 0666) and now ALSO a standing texts grant
in the driver's consent record (0713) for that number (`contactAllowed`). So a revocation said to the office, in the
app or on a call holds the text even when the line's row was never stopped, and a grant for an old phone does not
cover a new one.

- Both, never either: a form grant (CN1, `web_form`) writes no line row, so it cannot text from +1 877 503 0525,
  whose filing names the spoken script only (D-ORC93). The line learning which number a consent came through is the
  next PR.
- The driver is the caller's (a worker's or an idle text's `driverId`) or found by the number. A number that is no
  roster driver's — a training link to a phone-number recipient — has no consent record and keeps the line's own rule;
  so does a number several drivers share (attribution never guesses). The lookup is strict here: a read error throws,
  never falls back to the looser rule.
- **Production, read 2026-12-04 (read-only):** one agreed number on the line, a roster driver's, with no consent row
  (agreed through training before CN0). After this ships it is not texted until somebody records consent on that
  driver's page (Record verbal consent, or training's tick again). No backfill: a grant is written when a person says
  the words were read, not inferred afterwards.

## 3. Training's "they agreed to texts" writes the consent record

Training's Send box shows the same filed script; its tick was recorded on the line only, so the driver's record said
"not asked" for a driver the line would text. app.ts now hands training `trainingDriverLine(…)`: its `agree` writes the
driver's `verbal` texts grant — the button's words and version, `source_ref = training_send`, who ticked it — BEFORE
the line's agreement, once while a grant stands, never over the driver's STOP. A phone-number recipient gets the line's
row only, as before.

## For lane P (IDLE-TEXTS / idling worker)

The idle detector's "would text" check (D-IT4 check 9) still reads the number's row alone (`driverNumberState`). A
driver whose consent record says no is now refused by the line at send (`not_agreed`) and recorded `failed`, not
texted. Reading the same two records in the detector would make Watch's "would text" honest for them too — lane P's
file, not changed here.

## Tests

- API `driverLine.test.ts` (+2): a revocation to the office holds a roster driver's text; the driver is found by the
  number, and a failed read refuses (throws) instead of guessing.
- API `textDriver.test.ts` (+1): no grant, a grant revoked to the office, a grant for an old phone, and a form grant
  without a line row are all `not_agreed`, and Telnyx is never called.
- API `routes/driverConsent.test.ts` (+2, 1 extended): the GET's script and versions; what the page shows is exactly
  what a grant stores; a moved version is `script_changed` and a ticked step without one is 400, writing nothing.
- API `driverVerbalConsent.test.ts` (new, 3): training's tick writes the grant before the line's row, finds the driver
  by number, writes no second grant while one stands, nothing for a stopped number or a non-driver.
- Web `DriverContactConsent.test.ts`: shows the API's words, echoes their versions, and an answer without a script
  reads "could not read".
- Fixtures of every send test (`idleTexts`, `driverOptOuts`, `textDriver`, `driverLine`) now carry the standing grant.
