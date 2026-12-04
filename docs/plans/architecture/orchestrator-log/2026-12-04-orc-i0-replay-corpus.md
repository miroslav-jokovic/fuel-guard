# 2026-12-04 — ORC-I0: the idling replay corpus and the labelling sheet (lane P)

Step ORC-I0 of OPERATIONS-ORCHESTRATOR-PLAN §8 (D-ORC76, B5). Needs no engine; built Fri 12-04.

## What was built

- `apps/api/src/orchestration/playbooks/idling/replay/corpus.ts`: pure rules: which recorded steps are decision
  points, how a step's facts are anonymised, and a run → fixture.
- `…/replay/exportCorpus.ts` (`pnpm --filter @silvicom/api orc:idling-replay -- --org <uuid> --sheet <file.csv>`):
  read-only, org-scoped production reads → fixtures + the label sheet. Re-running adds the runs that ended since
  and rewrites the others identically (keyed pseudonyms), so the corpus grows by re-running it.
- `…/idling/fixtures/*.json`: **194 fixtures**, every ENDED idling run from 2026-12-03 21:35 UTC (P1's first run)
  to the export (42 from 12-03, 152 from 12-04), **962 decision points**. 36 runs reached "would text", 158 were held
  throughout. 1.5 MB.
- `…/idling/idling.replay.test.ts`: today's gate (`idlingDecision`) over every point must reach the recorded
  decision. **All 962 agree** on the anonymised facts, so the anonymisation changed no decision.
- `lint:agent-fixtures` now also holds `orchestration/playbooks/<playbook>/fixtures/` (`checkPlaybooks`), with 6
  planted violations in its self-test.
- `insideFence` is exported from `idleTexts.ts` so the corpus asks the gate's own yard test instead of restating it.

## Measured on the corpus (for D-ORC58/D-ORC59's baseline)

- Would-text runs: 36 (Dec 3 evening – Dec 4 morning). 20 ended engine off, 15 drove on, 1 left idle running.
- **7 of 36 (19%) stopped idling within 15 min of the first "would text" with no message sent.** The median end
  was 68 min after it. This is the no-message baseline for D-ORC76's Shadow measure on this corpus. The audit's
  30%-within-35-min (7 days of `idle_episodes`) is a different window and the two are not compared.
- IDLE-TEXTS really sent a text in none of the 36 (`idle_texts.mode = sent`: 0). These outcomes are the drivers'
  own.
- The recorded holds are all the gate's. No engine rail (in_shop, driving, connector_stale) appears in the 962
  points.

## Decisions taken inside the lane (no plan ID needed; say so if one is wanted)

1. **The repository is public, so fixtures are anonymised in ways the gate cannot see.**
   - Every id becomes a keyed pseudonym. The phone becomes `+15555550100`. The unit becomes `T####` and the carrier
     becomes `Carrier`.
   - Each run's longitudes move by one keyed 4–9° shift. Haversine depends on the longitude difference only, and
     the yard ray cast is translation-invariant. Quiet hours come from `state`.
   - Yards are replaced by one 50 m circle when the truck was inside one, and none when it was not. The real yard
     outlines would undo the shift.
   - The key is `ORC_REPLAY_KEY`, else the service-role key, so a pseudonym cannot be reversed from a known id.
   - The gate refuses any UUID, and any phone except the placeholder.
   - Proven twice: the replay agrees at all 962 points, and `corpus.test.ts` pins each rule (yard, 700 m stop,
     drivers_disagree).
2. **Decision points are compacted.** Every send and pass is kept, plus the first appearance of each other decision
   since the last send, plus the last point. Plain "every change" was 6.3 MB, because `stale_position` ↔
   `quiet_hours` flapping made 2,576 of 3,763 points, up to 229 in one run. Repeats ask the gate nothing new.
3. **The sheet holds real names, so it never enters the repository.** The exporter refuses a `--sheet` path inside
   it.

## The labelling sheet (Q-ORC37)

- `~/Projects/orc-i0-label-sheet/idling-label-sheet-2026-12-04.xlsx` (+ `.csv`), outside the repository.
- 36 cases, the most recent would-text runs that have ended. Each row has the truck, driver, place (HERE reverse
  geocode), map link, idle minutes, outside air, HOS status, APU, near-own-stop, what the system wanted, what
  happened, and whether a real text went.
- Three columns are left to fill: "Your call" (dropdown), "What should have happened", "Notes". A "How to label" tab
  explains it in plain words, ~1 hour, by Wed 12-09.
- **Q-ORC37, superseded the same day (coordinator, PR #2992, D-ORC88):** Miki asked the coordinator to label. A
  draft covers all 36 cases (`idling-label-sheet-2026-12-04-claude-draft.xlsx`, beside the sheet): 28 "should have
  been texted", 3 "fine to leave it" (cases 3, 23, 28), 5 "not sure" (5, 10, 17, 29, 30). A dispatcher confirms the
  8 orange ones before I1's labelled-set test counts. **The labelled set is these 36. There is no Monday
  re-export to 40**, because it would add unlabelled rows. The sheet does not go to Miki.

## For other lanes

- **I1 (this lane, next):** adding `prompt.v1.md` under `playbooks/idling/` is REFUSED by `lint:agent-fixtures`
  until the same PR extends `checkPlaybooks` to hold the prompt the way the ads workers' prompts are held (newest
  prompt read, recordings under its version, baseline). This is deliberate and fails closed.
- **Corpus growth:** ~150 ended runs a day × ~8 KB ≈ 1.2 MB a day if every held run keeps being committed. I1
  decides, with the worker's replay in hand, whether held-only runs stay in git past the first two weeks, or only
  the would-text runs do (D-ORC68: a held run never wakes the model).

## D-ORC84 checked (I1 pre-work, read-only on production, 2026-12-04 ~15:20 UTC)

**Question:** when dispatchers create their own 360 logins, does anything fill `tms_dispatchers.user_id`, which
`placardApproverFor` reads?

**Answer: yes, with a condition, so it is not a code blocker. It is an office instruction.**
- `mcleod-relink` (`schedulers.ts`, general lane, every 10 min) runs `autoLinkDispatchers`.
  - It links an unlinked, active, non-system McLeod login to the ONE active office member whose email, before the
    @, is exactly that login, compared without case. For example `koni` ↔ `koni@silvicominc.com`.
  - It writes only an empty link and audits `integration.mcleod.dispatcher_auto_linked`.
  - It has worked live once: `chris`, 2026-11-20.
- Anything else is a manual link in Settings: the dispatch-links route, an office act already built. No hand-made
  list is needed or wanted.
- So the instruction to the dispatchers is one of two things. Either create the login with the McLeod name before
  the @, or have the office link it in Settings afterwards.

**Measured now:**
- 18 active person logins in McLeod, 9 linked. The unlinked 9 are `roman, jake, miro, aneta, arturk, ivok, kane,
  koni, romann`. **None of them has a 360 login yet** (22 members, 0 exact email matches), so nothing has been
  created since D-ORC84.
- **208 open loads; 103 (50%) resolve to a 360 user.** The audit measured 51% of 132, a different count of "open".
  Of the 105 that do not resolve:
  - 55 name an unlinked dispatcher: `romann` 10, `koni` 10, `ivok` 9, `arturk` 7, `kane` 7, `aneta` 1, plus
    `loadmaster` 11, the system login, which never links.
  - **50 name no dispatcher at all**, and their truck's fleet does not resolve either.
- So linking all 9 lifts the share to ~75%. The last ~25% (no dispatcher, or `loadmaster`) gets the role fallback
  however many people log in.
- **Re-measure before I3.** The same read is cheap, and it is the number D-ORC84 asks for.
