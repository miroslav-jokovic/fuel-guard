# RW-S1c — the chip a signal suggests (lane S, 2026-12-09)

REPAIR-SEARCH-PLAN §6.2: the warning lamp's codes, a DVIR defect, or a trailer's ATIS lamp → the problem chip
`findRepairShops` (RW-S1b) searches for. Asked by MAIN 2026-12-09 for RW-R4. No migration.

## What shipped

- `packages/shared/src/roadRepair/chipSignals.ts` — `suggestChips(signal)`, one entry point for four signals:
  `lamp` (codes → J1939 module → chip), `samsara_defect` (defect-type label → chip), `fleetpal_defect` (VMRS
  system → `chipsOfVmrsSystem`, the existing table — no new rows), `atis` (→ tire). Returns the chips, most
  codes first, plus the modules / label in no table, for the caller to log once (§6.2).
  Tables: `LAMP_MODULE_CHIPS` (20 addresses), `DVIR_DEFECT_LABEL_CHIPS` (13 labels). Each answer is a chip,
  `none` (not a road repair) or `ask` (seen, no chip holds it).
- `apps/api/src/modules/samsara/warnings/defectTypes.ts` — `readDvirDefectTypeLabels(admin, env, orgId)`:
  the org's `/defect-types` as id → label, held six hours per org. Exported from `modules/samsara`.
  `modules/samsara` is no lane's in REPAIR-WORKER-PLAN §7; the reader is a new file plus one export line.

### For lane R (RW-R4) — how to use it

- Stop lamp: `suggestChips({ kind: "lamp", codes: signal.facts.codes ?? [] })`.
- Open DVIR (Samsara): the warning row keeps `detail.defectTypeId` (warningRows.ts `defectRow`), but
  `signalOfWarning` (repairsSignals.ts, lane R's) does not copy it into the facts today. Lane R carries it
  across, reads `readDvirDefectTypeLabels`, and calls `suggestChips({ kind: "samsara_defect", typeLabel })`.
  Trailer defects carry no type (below): for them, use the FleetPal defect's component when one is linked, or
  suggest nothing.
- `chips[0]` is the chip to search for. An empty list means a person picks the chip — never `other` by default.

## Measured (production, read-only, 2026-12-09)

### Lamp modules — every `samsara_warnings` row of kind `lamp_stop` / `lamp_amber` (682 rows, 2026-11-27 → 12-09)

| Address | Samsara name | Codes | Lamp rows | Answer |
|---|---|---|---|---|
| 1 | Engine #2 | 195 | 150 | engine |
| 232 | Forward Road Image Processor | 117 | 117 | none |
| 61 | Exhaust Emission Controller | 93 | 62 | engine |
| 0 | Engine #1 | 92 | 92 | engine |
| 33 | Body Controller | 89 | 56 | electrical |
| 37 | Off Vehicle Gateway | 87 | 51 | none |
| 74 | Communications Unit, Cellular | 43 | 43 | none |
| (none) | (none) | 34 | 18 | gap — reported in `unmappedModules` as `null` (all from 2026-11-27 and 11-28) |
| 127 | (no name) | 34 | 34 | ask |
| 11 | Brakes - System Controller | 22 | 22 | brakes |
| 42 | Headway Controller | 21 | 20 | none |
| 51 | Tire Pressure Controller | 15 | 12 | tire |
| 48 | Pneumatic - System Controller | 4 | 4 | brakes |
| 23 | Instrument Cluster #1 | 4 | 4 | none |
| 133 | SAE "reserved … self configurable" | 4 | 4 | ask |
| 17 | Cruise Control | 2 | 2 | none |
| 209 | (no name) | 1 | 1 | ask |
| 58 | Passenger-Operator Climate Control #2 | 1 | 1 | ask (cab air: VMRS 001 on a truck is no chip) |
| 3 | Transmission #1 | 1 | 1 | engine |
| 236 | Door Controller #1 | 1 | 1 | electrical |

Address 76 (Communications Unit, Radio) was not on a lamp row in this window. It is in the table as `none`
because truckFaultCodes.ts measured it among the electronics on 2026-11-27.

### DVIR defects — every `dvir_open` row (84, 2026-09-11 → 12-09)

- 38 truck rows carry 13 distinct `defectTypeId`s. The 46 trailer rows carry none.
- Samsara's `/defects/stream` gives the id only. Live spec, read 2026-12-09: there is no label field on a defect.
- `/defect-types` on our account (read 2026-12-09 with the collector's token: 200): 141 types, 76 distinct
  labels, one page. The ids are org-specific UUIDs, so they are kept out of the repo and the table keys on the label.
- Each seen label's answer comes from the VMRS system FleetPal gave the same defect. 60 of the 84 rows pair with a
  `fleetpal_defects` row by driver comment. FleetPal components were resolved through `/v1/vmrs-components/{id}`.

| Label | Rows | FleetPal VMRS of the same defect | Answer |
|---|---|---|---|
| Other | 8 | 999 Total Vehicle (bunk heater, cluster, oil leak, windshield…) | ask |
| Lights | 6 | 034 Headlamps / Lighting | electrical |
| Windshield Clean | 4 | 002 Glass | body |
| Fluid Levels | 4 | 053 Fluids | ask (no chip holds 053) |
| Tires | 4 | 017 Tire | tire |
| Battery | 3 | 032 Battery & Cables | no_start |
| Brakes | 2 | 013 Brakes | brakes |
| Frame Assembly | 2 | 014 Frame | body |
| Wheels | 1 | none paired; the comment was a cracked mud flap | ask |
| Air Conditioner | 1 | 001 Air Conditioning (on a truck) | ask |
| Windows | 1 | 002 Glass | body |
| Engine | 1 | 045 Power Plant | engine |
| Steering | 1 | 015 Steering | ask (no chip holds 015) |

FleetPal defects over 180 days (92 rows), by component system: 999 ×32, 017 ×19, 034 ×12, 032 ×4, 053 ×4,
077 ×3, 013 ×4, 016 ×2, 002 ×7, 015 ×1, 045 ×1, 014 ×1, 059 ×1, 001 ×1. The ones `chipsOfVmrsSystem` does not
claim (999, 053, 015, 059, 001 on a truck) suggest nothing. That is the existing table's discipline: no row
without a repair measurement (chips.ts).

## Tests

- `chipSignals.test.ts`: 14 tests. 9 mutations tried, all killed: sort direction, tie-break, gap reporting,
  label trim, inherited-property lookup, the ATIS answer, an `ask` row flipped to a chip (×2), and the null-address
  guard.
- `defectTypes.test.ts`: 4 tests — paging and trimming, org-scoped token read, the six-hour hold per org, a
  refused read not held, no token → `NoSamsaraTokenError` before any call.

## Not done, named

- Lane R wiring: `defectTypeId` into the DVIR signal's facts, and calling `suggestChips`. Those files are
  lane R's (`repairsSignals.ts`, `playbooks/repairs/**`).
- ATIS has no detector in 0740's origins yet (`tire_worker` is the tire chat's hand-off). `suggestChips` answers
  it when one exists.
- Labels outside the 13 measured (63 more on our catalogue) are gaps until a defect with that label is seen
  and paired. They are not guessed: the table only grows with a measurement.
