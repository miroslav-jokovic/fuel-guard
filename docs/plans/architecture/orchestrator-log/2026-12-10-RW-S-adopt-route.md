# Lane S — adopting an Overture place: the route, and the search learns the new source (2026-12-10)

MAIN's audit ruling Q3, second half. 0763 (`adopt_overture_place`, PR 3236) is the database door; this is the API
route over it and the reader update that `lint:migration-ordering` keeps out of the migration's own merge.

- **Shared** `roadRepair/shopAdopt.ts`: `shopAdoptRequestSchema` takes only `overtureId` (0739's 64-character limit).
  Name, phone, address and point are copied by the database from the serving release, so a person cannot put on the
  org's list a name the open map does not say.
- **API** `POST /api/repair-shops/adopt`: the claims route's gate (`manage` on Dispatch or Maintenance, D-IRS6,
  behind the `roadrepair` switch). The session gives the org and the person. A new row answers 201 and audits
  `roadrepair.overture_place_adopted`. A place that was already adopted answers 200 with the same row and writes
  no audit, because nothing changed. RS003 (not in the serving release) answers 404.
- **Reader:** `LocationSource` gains `overture_place`. It is split from `LadderSource`, the set the placement ladder
  can choose; the builder's tally stays keyed on the ladder's set, because the ladder never picks the open map's own
  point. `ShopRecord.locationSource` is typed, so the `as` cast in `rank.ts` is gone. An adopted shop's `exists`
  fact now names `overture` as its source; before this change it fell through to `staff`.
- The builder reads only rows that carry a `fleetpal_location_id`, so it never touches an adopted row.

Tests: `repairShops.test.ts` +5 (gate, 201 + audit with the session's org and person, 200 without audit, RS003 → 404,
four refusals before the database). `rank.test.ts` +1 (an adopted place is one candidate with its Overture place,
and its facts name `overture` / `overture_place`, never `staff`). The 0763 matrix (PR 3236) already proves the door.
