import { matchesDriverSearch, type DriverSearchFields } from "./driverSearch.js";

/**
 * One rule for every list's search box (small-screen page audit, 2026-11-28) — the driver rule
 * (`driverSearchRank`, D-HT22) widened from drivers to any record, plus several words at once.
 *
 * ── WHY ──────────────────────────────────────────────────────────────────────────────────────────
 * Until this, 47 places in the web app each wrote their own `x.toLowerCase().includes(term)` over a
 * hand-picked list of fields. The owner's audit called search "not standardized and not smart
 * enough", and measured it was both:
 * - The WHOLE term had to sit inside ONE field, so "mike 1201" — a driver and his truck, what a
 *   dispatcher types — found nothing on Follow-ups, Vehicles or Fuel alerts.
 * - A unit number was a substring, so "676" also found 1676 and every phone with 676 in it: the
 *   defect D-HT22 measured on the Drivers list (138 of 178 trucks found SOMEBODY ELSE's driver), still
 *   live on every other list.
 * - A phone typed "312-555-0100" missed "(312) 555-0100".
 * - Each page chose different fields: Fuel alerts searched the message and the unit, not the driver.
 *
 * ── THE RULE ─────────────────────────────────────────────────────────────────────────────────────
 * The field kinds are D-HT22's, and a page says which kind each field is:
 * - `names` — free words (a name, a problem, a make and model, a message): substring.
 * - `units` / `ids` — identifiers (truck, trailer, load, card, VIN): a whole token or its start, so
 *   "676" finds 676 and never 1676; "truck 676" / "#676" ask units only. Leading zeros never matter
 *   ("291013" finds McLeod's "0291013"), and an `ids` value is also found by its last five or more
 *   characters (a VIN's tail, read off the plate) — never a unit, whose tail is another unit.
 * - `phones` — by digits, for a term of at least `PHONE_MIN_DIGITS` digits.
 * The whole term is tried first (so "juan carlos" and "312 555 0100" match as typed). When that fails
 * and there are several words, EVERY word must match some field — "mike 1201", "harsh 1201",
 * "volvo 2021". Case and accents never matter ("Petrović" ↔ "petrovic").
 */
export type RecordSearchFields = Partial<DriverSearchFields>;

export function matchesRecordSearch(term: string, fields: RecordSearchFields): boolean {
  return matchesDriverSearch(term, { names: fields.names ?? [], ids: fields.ids, units: fields.units, phones: fields.phones });
}
