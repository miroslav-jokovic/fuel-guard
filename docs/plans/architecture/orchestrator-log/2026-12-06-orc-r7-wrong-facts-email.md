# Wrong facts in the email, and the Shadow count restarts on one (2026-12-06, GREEN / R)

Coordinator 12-06, after #3083: the briefing email did not show lane P's `wrongFacts` (it was typed only in
`briefings.ts`). D-ORC118: the bar is zero, one wrong-fact case stops the count, and the three days start again from
the release that fixes the cause (PR 3086 records 12-05's four cases).

## What changed

- **The Shadow block** says "wrong facts: N" after the per-stop comparison, with "(clean)" at 0. It says nothing while
  a worker's reader does not check facts: a zero there would claim a check that never ran.
- **The Shadow-day count** is `readShadowCount` (ops/shadowDays.ts). It is `readShadowDays` plus the worker's OWN
  comparison reader (`opsShadowComparisons`, lane P's `readIdlingShadowComparison`), handed in and asked per window,
  never restated. If any finished day on or after the declared release has a wrong-fact case, the count is 0 and the
  line reads "Shadow day count restarted — wrong fact on <day>; it counts again from the release that fixes it". It
  first reads the whole range once and only reads day by day when that finds a case.
- **Counting again** needs no code: when the fix's release is live, its instant replaces idling's line in
  `OPS_SHADOW_COUNTS_FROM` (the D-ORC111 step that is already the rule). A wrong fact before the new instant is then
  out of range, and days count from it.
- **Settings › Automations** reads the same count (the route gets `shadowWrongFacts` from the same registry), so the
  page and the email cannot disagree: "Restarted" in the list, "Restarted — wrong fact on 12/05/2026" beside the
  switch.

## What it will say on production now

12-05's cases came after v2026.12.05 went live (06:17 CT), so until the fix's release is declared the weekly line and
the page read "restarted — wrong fact on 12/05/2026". The weekly email covering that week goes out Monday 12-07.

## Proof

shadowFigures.test.ts "a wrong fact after the release restarts the count, naming its day, and one before the release
is out of range (D-ORC118)"; briefings.test.ts "says the wrong facts beside the comparison — 0 is clean — and nothing
while the reader does not check them (D-ORC118)" and "the weekly line says the Shadow day count restarted, naming the
day of the wrong fact, and counts from the fix's release (D-ORC118)"; routes.test.ts "counts the finished Shadow days
since the release that put the worker in Shadow, by the briefing's own reader (ORC-I2, D-ORC111)" (now with the
restart); OperationsSettingsPage.test.ts "a wrong fact since the release shows the count as restarted, naming the day,
on the page and in the list (D-ORC118)".
