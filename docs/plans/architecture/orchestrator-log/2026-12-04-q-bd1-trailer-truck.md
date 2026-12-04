# 2026-12-04 — Q-BD1 ruled: a trailer's tire lamp names the truck that was with it when the lamp came on

- **Asked by the owner, 2026-12-04:** "make the decision based on research and analysis, and make sure the
  solution is reliable" — on Q-BD1 (`2026-12-04-briefing-detail.md`): which truck the daily briefing's tire list
  names for a trailer whose ATIS lamp came on.
- **Branch:** `claude/trailer-tire-hauler`, from `origin/main`. **Migration:** none — `samsara_warnings` already
  has `vehicle_samsara_id` and `detail` on every row; ATIS rows simply left them empty.

## What was measured (production, read-only)

88 ATIS lamp episodes, 2026-11-27 → 12-04: one per trailer per day, lamp on ≥ 10 minutes (the desk's ATIS rule).
For each, three answers to "which truck had this trailer":

| Source | Named a truck | Right* | Wrong | None |
|---|---|---|---|---|
| **GPS at the lamp's moment** — trailer and truck within ¼ mile, 20 min either side | 88 | 75 of 75 checkable | 0 | 0 |
| **The trailer's pairing** (`trailers.assigned_vehicle_id`, five-day GPS majority, daily) | 85 | 74 | **11** | 3 |
| **McLeod load** covering that time | 75 | 75 | 0 | **10** (+3 trailers not in the roster) |

\* "Right" = agrees with the other independent source. The moment's GPS and McLeod never disagreed: on all 75
lamps McLeod could answer, they named the same truck. Of the pairing's 11 misses, 9 were trailers moving with
another truck at 100% co-location over 44–239 GPS points — swaps the five-day majority had not caught up with.
McLeod has no load for yard moves and empty repositioning (10 of 85).

**Found on the way — the pairing had stopped updating.** The daily pairing job (`sync_trailers`) had not
finished since 2026-12-01 22:17Z: from the 2026-12-02 19:12Z deploy on, the production worker died with
"JavaScript heap out of memory" every ~36 minutes while running it (82 runs lost; 76 `sync_idle` runs lost with
it, and every general-lane scheduler restarted each time). Fixed separately in `claude/trailer-pairing-oom`.
Even fresh, the pairing answers a different question — where the trailer usually was over five days — so the
ruling below holds either way.

## Ruling

The truck is **recorded on the lamp episode itself**, once, from GPS at the moment the lamp came on
(`modules/samsara/warnings/atisHauler.ts`):

- the matcher is the pairing's own (`inferTrailerPairing`), over 20 minutes either side of the lamp, with a
  3-point floor (the window is 40 minutes, not five days) and the same 60% share, so a trailer parked among
  tractors is answered "no truck", never a neighbour;
- the collector asks once an episode's window has passed and the lamp has been on ≥ 10 minutes, keeps the
  answer in `detail.hauler` (found or not, points, share, when), and carries it through every later re-fold of
  the row; a Samsara failure leaves the episode for the next tick and never fails the ATIS read;
- the briefing names that truck and its driver. **No fallback to the pairing**: a lamp with no truck recorded
  says "Not known" — a wrong truck in an email someone acts on is worse than none.

Cost, measured: 65 qualifying episodes in 48 h, in 43 half-hour windows — about 300 short (40-minute) Samsara
requests a day. At most four windows per tick, so the first run after release works through its two-day
backlog in about an hour.

## Open

- **Q-BD2 — the Follow-ups desk still names a trailer case's truck from the pairing** (`followups/lines.ts`,
  `source: "trailer_pairing"`). The desk asks "who has the trailer NOW", which the latest lamp's truck answers
  better than a five-day majority, but the desk's line is not the briefing's, and changing it changes who the
  desk calls. Candidates: (a) the latest episode's recorded truck, else the pairing, labelled; (b) keep the
  pairing (fresh again once the OOM fix ships); (c) both. Recommendation: (a), after a week of recorded trucks
  to compare against.
- Truck tires are still Samsara's alert, not per-position pressure (ORC-P3), unchanged by this.
