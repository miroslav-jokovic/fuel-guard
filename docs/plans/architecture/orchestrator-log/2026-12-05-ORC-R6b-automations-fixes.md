# 2026-12-05 — ORC-R6b: Settings › Automations, the two differences from Follow-up rules

The coordinator checked #3075 against Follow-up rules (the reference Settings page whose sections are tables) and
found two differences. Both are fixed here.

1. **"AI WORKERS" was an uppercase label.** The reference's section title is "Samsara warnings": `h2.text-lg
   font-semibold text-ink` with a `text-sm text-ink-muted` line under it. That reference markup was written by hand
   on Follow-up rules. Copying it onto Automations would have been a second copy, so `SettingsSection` now has
   `heading="title"`:
   - Automations' "AI workers" uses it.
   - **so does Follow-up rules itself**, so the two cannot drift.
   - The default (`label`, the small uppercase heading the McLeod fleets and connection pages use) is unchanged for
     the other 13 users. Every section now names itself (`aria-labelledby`).
2. **"Trucks: No trucks yet" for a worker in Shadow was wrong.** In `watch` the pilot list is never read
   (`effectiveMode`, shared `ops/modes.ts`), so Shadow watches every truck. `vehicleListWords` now reads the
   worker's effective mode:
   - Off (or the platform's `ops.disabled`) → "None (Off)";
   - Shadow → "All trucks (Shadow)";
   - On → the pilot list: "Every truck" (`pilotAll`), "N trucks", or "No trucks yet".

Design check: Chromium on a built dist, 1440 and 390 px. Screenshots are `screenshots/r6b-*`. On a phone, Trucks
stays in the card's details fold, as #3075 placed it.

**Waiting:** the wrong-fact count in the briefing email (D-ORC118) is to come from lane Purple's reader. It is not
on main yet. The next merge after it lands adds the count to the email's automations block, from that reader.

## Proven by

- `OperationsSettingsPage.test.ts`:
  - "names the pilot list only once a worker is On, and no trucks when it is Off"
  - "titles the table as a section, as Follow-up rules does — not an uppercase label"
- `e2e-apply/operations.settings.spec.ts`: "the Automations list shows each worker as a card of short values — switch
  badge, Shadow days, the week, AI today — on a phone".
