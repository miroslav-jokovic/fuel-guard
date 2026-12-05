# ORC-I2 (lane R's half): the Shadow comparison in the briefing email, and the Shadow-day line (2026-12-05, GREEN / R)

Step: plan §8 **ORC-I2**, "daily comparison in the email", as the coordinator split it: lane R builds the email block
and the Shadow-day count; the per-stop comparison reader is **PURPLE's (lane P)**, consumed here, never copied.

## What changed

- **`ops/shadowDays.ts`** (lane K's module, exported from its index, as `weekReads.ts` was): `readShadowDays(admin,
  org, key, from, to, zone)` returns the carrier days a worker stood in Shadow, from the records alone. A day counts
  when (1) the worker took a model turn that day, which is D-ORC111 in the records: a `turn` step exists only once
  the release carrying W1 serves production; (2) the switch was at Shadow when the day began, under the org cap, read
  from `ops_promotions`; and (3) nobody changed the playbook's switch or the cap during the day. The count is
  conservative on purpose because it gates On. `OPS_SHADOW_DAYS_NEEDED = 3` (D-ORC59 (2)) is in
  `@silvicom/shared` `ops/modes.ts`.
- **The email** (`briefings.ts`, `briefingsContract.ts`, `figures.ts`): a `shadow` block, for each worker whose switch
  is at **Shadow** now, over the briefing's own period (daily = yesterday, weekly = its Monday–Sunday):
  - the comparison: stops where the worker and the old rule decided alike, stops where only the worker would have
    acted, and stops where only the old rule acted. These are the worker's own reader's answer, copied;
  - fallback turns and AI cost from `readWorkerWeeks` over the period (the same reader as D-ORC58's figures);
  - in the **weekly** briefing only, the line for the owner: "N days in Shadow on production of the 3 needed before
    it may be switched On", or "… are done" once there are 3. The look-back is the four weeks to the period's Sunday.
  - Same readers as the Automations block (Settings › Automations); cost only with `accounting`. A failed read stops
    the briefing and names "shadow comparison" (D-ORC25). A stored briefing without the block reads `null`.
- **The seam** (`orchestration/opsRegistry.ts`): `opsShadowComparisons(env)` is the per-playbook map of comparison
  readers, empty today. `briefingWorkers` hands each worker its reader if one is registered. A Shadow worker without
  one is shown as **"no comparison with the old rule yet"**, never as zeros.

## Handover to PURPLE (lane P): the per-stop comparison reader

Wanted: one function, exported from `orchestration/playbooks/idling/`, registered as ONE line in
`opsShadowComparisons`:

```ts
idling: (orgId, start, endExclusive) => readIdlingShadowComparison(admin, orgId, start, endExclusive)
// → Promise<ShadowComparison>  (@silvicom/shared: { agreed, workerOnly, ruleOnly })
```

- `start`/`endExclusive` are ISO instants of the carrier's days (the briefing converts them).
- **A stop** is yours to define. The natural one is the idle episode (the run's `sourceId` is `idle_episodes.id`).
  **Worker acted** = the run's `notify_driver` act step recorded `would_act` (Shadow). **Rule acted** = an
  `idle_texts` row for that episode (`watch` or `sent`). **Agreed** should say whether it includes "both stayed
  silent". The email's words are "decided alike", which is true either way; if silent stops are excluded, say so and
  the sentence will change.
- Throw on a failed read (the briefing stops and names it). Do not return zeros.
- Your test is "figures equal the records": a fixture of episodes, `idle_texts` and steps, with the hand count.
- D-ORC59 (2) also names the **outcome** measure ("did the engine go off on its own within 15 minutes"). That is not
  in the three figures the coordinator asked for. If you add it to your reader, add the field to `ShadowComparison`
  and lane R will word it.

## Proof

- `shadowDays.test.ts` "counts the carrier days with a turn, in Shadow from start to end, and nothing else": a
  Chicago week with a day that fails each rule (no turn, switched mid-day, began On, a turn at 23:30 local).
- `shadowFigures.test.ts` "the Shadow block's fallbacks, AI cost and Shadow days equal the step records, and the
  comparison is the worker's own answer": the weekly briefing through the real `readWorkerWeeks` and `readShadowDays`
  over recorded runs, steps and switch changes, against the same hand count as `weekReads.test.ts`.
- `figures.test.ts`: the daily period's instants, the weekly look-back, a worker not in Shadow is not compared, and a
  failed read stops the briefing. `briefings.test.ts` holds the sentences, the gate and the old-record read.

## Correction (same day): Shadow days count from the release, not from the first turn

As merged in #3060, a day counted when the worker took a turn. Production showed why that is not D-ORC111:
**v2026.12.04.1 already carried W1's turn** but not its recorder (#3036) or A2's Shadow executor (#3043), and it wrote
21 idling turns on 12-04 between 20:00 and 22:00 CT. Under the merged rule 12-04 would have been Shadow day 1.

Now a day also has to **begin at or after the instant the release that put the worker in Shadow went live**. That
instant is declared once, per worker, in `orchestration/opsRegistry.ts` `OPS_SHADOW_COUNTS_FROM`, with the evidence
beside it. No table records releases (the running host knows only its own tag), so this is the one place the fact
lives. For idling it is **v2026.12.05**, live since `2026-12-05T12:17:31.926Z` (06:17 CT, from `pnpm verify:live`). 12-05
began under the old release, so **the first day that can count is Sun 12-06**, and 3 days are reached at the earliest
on Wed 12-09. A worker with no line is reported as "not counted yet", never as zero days. The weekly line now names the
release's day: "N days in Shadow on production since the release of 12/05/2026, of the 3 needed before it may be
switched On".

Production read on 12-05 at ~07:40 CT (read-only): no settings row and no `ops_promotions` for idling, so it is at
Shadow (Watch) by default. No turns since the release. Since 22:00 CT every verify was held by the rails (quiet hours,
stale position, on break, …), as expected overnight. If there are still no turns by the end of 12-06, that day does
not count, and that is the thing to look at.

Proof: `shadowDays.test.ts` "counts only days begun after the release that put the worker in Shadow went live — not
its own day, whatever turns it took (D-ORC111)"; `shadowFigures.test.ts` now includes a turn on the release's own day
that does not count; `opsRegistry.test.ts` holds idling's declared start.
