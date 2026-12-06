import { driverSearchRank, matchesDriverSearch, type DriverSearchFields } from "./driverSearch.js";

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

/**
 * How far a typed word may be from a word in the record and still be "close": one slip (a letter
 * missed, added, changed, or two swapped) from five letters, two from nine. Measured 2026-12-06:
 * "frieghtliner" and "internatonal" found none of the fleet's 223 trucks.
 */
const CLOSE_MIN = 5;
const closeAllowance = (len: number) => (len >= 9 ? 2 : 1);

/** Optimal string alignment distance (Damerau–Levenshtein without re-edits), stopping past `max`. */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let d = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, prev2[j - 2]! + 1);
      cur.push(d);
      rowMin = Math.min(rowMin, d);
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[b.length]!;
}

const plain = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const words = (s: string) => plain(s).split(/[^a-z0-9]+/).filter(Boolean);

/**
 * Does the term find this record if a word may be misspelt? Only `names` forgive a slip — never a
 * unit, an id or a phone: one wrong digit is a different truck, and a search that answers confidently
 * and wrongly is worse than one that answers nothing (D-HT22). Every word must still match: exactly,
 * or (letters only, `CLOSE_MIN` or longer) within `closeAllowance` of a word in a name.
 */
export function matchesRecordSearchClosely(term: string, fields: RecordSearchFields): boolean {
  const asked = term.trim().split(/\s+/).filter(Boolean);
  if (asked.length === 0) return true;
  const nameWords = (fields.names ?? []).flatMap((n) => (typeof n === "string" ? words(n) : []));
  return asked.every((w) => {
    if (matchesRecordSearch(w, fields)) return true;
    const p = plain(w);
    if (!/^[a-z]+$/.test(p) || p.length < CLOSE_MIN) return false;
    const max = closeAllowance(p.length);
    return nameWords.some((nw) => nw.length >= CLOSE_MIN - 1 && editDistance(p, nw, max) <= max);
  });
}

export interface RecordSearchResult<T> {
  /** The rows found, in the order given — except that a row the term names EXACTLY comes first. */
  rows: T[];
  /** True when nothing matched as typed and these are the close (misspelt) matches instead. */
  close: boolean;
}

/**
 * One list's search, whole (Vehicles/Trailers search audit, 2026-12-06): the rows `matchesRecordSearch`
 * finds, a row whose unit or id IS the term first ("537024" before 5370240 and 5370241), and — only when
 * nothing matched as typed — the close matches, flagged so the page can say so. Give it the rows
 * already sorted: the order is kept apart from the exact ones lifted to the top.
 */
export function searchRecords<T>(
  rows: readonly T[],
  term: string,
  fieldsOf: (row: T) => RecordSearchFields,
): RecordSearchResult<T> {
  if (!term.trim()) return { rows: [...rows], close: false };
  const exact: T[] = [];
  const rest: T[] = [];
  for (const row of rows) {
    const f = fieldsOf(row);
    if (!matchesRecordSearch(term, f)) continue;
    (driverSearchRank(term, { names: f.names ?? [], ids: f.ids, units: f.units, phones: f.phones }) === 0 ? exact : rest).push(row);
  }
  if (exact.length + rest.length > 0) return { rows: [...exact, ...rest], close: false };
  const near = rows.filter((row) => matchesRecordSearchClosely(term, fieldsOf(row)));
  return { rows: near, close: near.length > 0 };
}
