# Settings › Automations to the Settings standard (2026-12-05, GREEN / R)

Coordinator, owner 12-05: `/settings/operations` broke the design standards. Fixed from the written rules alone
(DESIGN-SYSTEM-CONTRACT §1, §4.3, §5, §9; reference pages Follow-up rules and McLeod fleets). No behaviour change; the
idling switch's stored mode was not touched.

## What changed

- **Structure:** both views are `SettingsSection`s under the `PageHeader`, as McLeod fleets is. The pre-refresh v1
  cards with their own `h2`s are gone. The reference pages disagree on section headings (Follow-up rules writes
  `text-lg` headings by hand, McLeod fleets uses `SettingsSection`); the brief named `SettingsSection`, so that is
  used.
- **The list** (`AutomationsTable.vue`, was `AutomationsCard.vue`): a plain `DataTable` with short cells and headers,
  in this order: Worker · Switch (a standard badge: Off neutral, Shadow info, On success) · Shadow days ("2 of 3") ·
  Trucks · Closed alone · Escalated · AI today. Moving the switch is in the row's menu (contract §5.6), as Turn on/off
  is on Follow-up rules, and the row opens the worker. On a phone each row is a card with the name and switch badge
  on top and three figures (Shadow days, Closed alone, AI today); Trucks and Escalated are behind the disclosure.
- **The worker's page:** the switch is `AppSegmentedControl` (the standard one-of-three control; the confirm dialog and
  the password step stay, now in the drawer Settings › Permissions uses). The Shadow days are the first fact beside
  it. A new **Last 7 days** section holds all six D-ORC58 figures plus today's spend and the shared budget, so nothing
  the list used to show as a sentence is lost.
- **Shadow days on the page:** the settings view gains `shadowDays {counted, since, needed}` from `readShadowDays`
  with the same declared release (`OPS_SHADOW_COUNTS_FROM`) the weekly briefing uses. Only finished days count, through
  yesterday. One reader, no copy.
- `useOpsSwitch` is the switch's behaviour for both views (was the `OpsSwitchButtons` component).

## Checked in the browser

`dist` built; both views opened in Chromium at 1440 × 900 and 390 × 844 next to Follow-up rules. Sideways scroll
measured in the DOM (`scrollWidth − clientWidth`) on the page and on every scrolling element: 0 on both views at both
widths, the same as the reference. The first cut of the table had 11 columns and was clipped at desk width; it went to
7, with the rest on the worker's page. Before/after shots are in the PR.

## Proof

`routes.test.ts` "counts the finished Shadow days since the release that put the worker in Shadow, by the briefing's
own reader (ORC-I2, D-ORC111)"; `OperationsSettingsPage.test.ts` (the short cells, the menu's Turn off, a cancelled
confirm sends nothing and leaves the switch, the whole week on the worker's page); `operations.settings.spec.ts` (both
views on a phone, no sideways scroll, nothing sent on opening).
