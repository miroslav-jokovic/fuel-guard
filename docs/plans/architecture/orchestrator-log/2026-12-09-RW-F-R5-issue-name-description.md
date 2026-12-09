# RW-F · R#5 — a FleetPal issue carries the name and description a person approved (lane F)

**Ruling:** MAIN's audit rulings 2026-12-09, lane F item 7: "R#5 issue port carries `name` + `description`". The finding is lane R's audit #5.

**What was wrong:** 0753 (`propose_breakdown_issue`, lines 110–128) stores the approved name (1–150 characters) and description (at most 1000, may be empty) separately. `BreakdownForIssue` carried one `words`, and `issue.ts` cut it at 150 for FleetPal's `IssueRequest.name`, so FleetPal could receive a name nobody approved.

**What changes:**
- `BreakdownIssuePort`'s `BreakdownForIssue` has `name` and `description` in place of `words`.
- The issue is sent with the approved name as it is, and the approved description followed by our marker (or just the marker when the description is empty).
- A name that is empty or over 150 characters is refused (`case_missing_name`, `case_name_too_long`) before FleetPal, never cut. 0753 already refuses both, so this is a second guard on the seam.
- MAIN's adapter for lane R's reader (after 0753) maps the `issue_proposed` payload's `name` / `description` onto these two fields.

**Tests:**
- `issue.test.ts`: a 150-character name is sent whole and a 151-character one is refused; an empty description sends only the marker; the description is exactly the approved one plus the marker.
- `fleetpalWriteExecutor.test.ts`: Shadow refuses an empty name.
