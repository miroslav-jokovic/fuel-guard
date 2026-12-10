# Lane S audit fixes — doubts keep their group, Overture and FleetPal outages (2026-12-09)

MAIN's rulings on the lane S audit (2026-12-09): Q2, Q5 and S#9. No migration. The claim writer (Q3, migration 0758) is
the next step, in its own PRs.

- **Q2 — a doubt asks but keeps the earned group.** `RankedCandidate.earnedGroup` is the group the evidence earned
  before a doubt (no `hazmat_ok` claim, phone reported wrong, archived in FleetPal, listed closed) showed the row as
  call_first. Inside call_first, rows sort by it, and the comeback rule follows it. The radius ladder counts
  `vouched` / `usedBefore` by it. Before this, with 0 `hazmat_ok` claims in production, every hazmat search ranked by
  distance only and always read the 150-mile box.
- **S#9 — Overture unreadable degrades and does not fail.** A failed release read or places read answers from our
  own shops, as a missing release does (§8.1). `sources.overtureUnavailable` says the open map was missed. A failed
  read of our OWN shops still fails the search (pinned).
- **Q5 — FleetPal codes unavailable, pinned at the search level.** Used-before shops fall back (here to call_first,
  "Used for other repairs ×2"), and `sources.repairCodesUnavailable` is true. Lane R holds auto-pick while it is true
  (ruling Q5).

Tests: `rank.test.ts` +2, `shopSearch.test.ts` +3. 7 mutations tried, all killed: earned-group sort, `vouched`,
`usedBefore`, comeback rule, earned group forced to call_first, and the two Overture degrade lines.
