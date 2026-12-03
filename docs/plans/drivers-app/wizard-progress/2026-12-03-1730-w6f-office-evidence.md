# 2026-12-03 — W6f: the office sees what the driver saw (D-LW7)

- Hazmat detail (`GET /api/hazmat/loads/:id`) now returns `source_read_id` and `placard_photos` — the driver's newest
  photo per side, signed 5 min (`loads/placardPhotos.ts`, read behind hazmat view so a safety manager without the
  dispatch section sees them).
- Web `DriverEvidenceCard.vue` on the record: "BOL as scanned" — the read's own pages, in the driver's order, from
  `GET /api/documents/reads/:id` (refetched every 4 min so the 5-min URLs never go stale on screen); once cleared,
  "Placarded truck" with front / back / driver side / passenger side, each "Not sent" until it arrives.
- Shown only for a scan-proposed record. Closes D-LW7's loop on the office side.
- Tests: api `placardPhotos.test.ts` (2), web `DriverEvidenceCard.test.ts` (3).
