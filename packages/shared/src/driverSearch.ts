import type { Vehicle } from "./fleet.js";

/**
 * One rule for "find a driver" (HOME-TIME-VISIBILITY-PLAN D-HT22) — the Drivers list, the Home time tab,
 * the home-time drawer's driver picker. Pure, so the three agree and the cases are tested once.
 *
 * ── WHY THE SEARCH WAS REWRITTEN (measured on production 2026-11-23) ────────────────────────────
 * The Drivers list searched name, employee ID, phone and Samsara username as substrings, and NOT the
 * truck its own Vehicles column shows. Typing each of the 178 active trucks' unit numbers found that
 * truck's own driver for 2 of them and SOME OTHER driver for 138: "676" is inside somebody's phone
 * number. A search that answers confidently and wrongly is worse than one that answers nothing.
 *
 * ── THE RULE ─────────────────────────────────────────────────────────────────────────────────────
 * - **Names** (full name, Samsara username) match as a substring, case-insensitive — as before.
 * - **Identifiers** (truck units, employee ID) match a whole TOKEN or the start of one: "676" finds
 *   676 and "676 - OLD", never 1676; "67" lists 670–679 while it is being typed. A leading "truck",
 *   "unit" or "#" is the reader saying which field they mean: the rest is matched against units only.
 * - **Phone** matches by digits, and only for a term of digits and separators with at least
 *   `PHONE_MIN_DIGITS` digits — so a unit number never reaches a phone, and "555-0134" finds
 *   "(312) 555-0134".
 * - Widened 2026-12-06 (Vehicles/Trailers search audit, measured on the production fleet): an id's
 *   separators never matter, a unit is found without McLeod's letter prefix, an id's start needs
 *   `ID_PREFIX_MIN` characters, a number is never read from inside a word, and a make's office
 *   shorthand ("intl") reads as the make. Each rule's comment below carries its measurement.
 */
export interface DriverSearchFields {
  names: readonly (string | null | undefined)[];
  ids?: readonly (string | null | undefined)[];
  units?: readonly (string | null | undefined)[];
  phones?: readonly (string | null | undefined)[];
}

/** A term this long in digits may be a phone number; a unit number is shorter (the fleet's are 3). */
export const PHONE_MIN_DIGITS = 4;

const UNIT_PREFIX = /^(?:truck|unit|#)\s*#?\s*/;
const PHONE_TERM = /^[\d\s()+.-]+$/;

/** Lower case, accents off ("Petrović" is found by "petrovic"), single spaces. */
const norm = (s: string) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase().replace(/\s+/g, " ");
const tokens = (s: string) => norm(s).split(/[^a-z0-9]+/).filter(Boolean);
const digits = (s: string) => s.replace(/\D/g, "");
const present = (xs: readonly (string | null | undefined)[] | undefined): string[] =>
  (xs ?? []).filter((x): x is string => typeof x === "string" && x.trim() !== "");

/** "0291013" and "291013" are one McLeod order number: a number's leading zeros say nothing. */
const unpad = (t: string) => t.replace(/^0+(?=\d)/, "");
/**
 * A tail this long names a long identifier from its end — the last digits of a VIN or a serial, which
 * is how a person reads one off a plate. Only for `ids`, never units: a unit's tail is another unit
 * ("676" inside 1676), the defect D-HT22 measured.
 */
const TAIL_MIN = 5;

/**
 * Separators typed or pasted inside an identifier say nothing: "3AKJ HHDR 1SSV P944 0" is the VIN
 * 3AKJHHDR1SSVP9440 and "53RF-803" is 53RF803. Measured 2026-12-06: a VIN pasted with spaces found
 * none of the 223 trucks it belonged to, because each piece but the first sat in the middle of it.
 */
const compact = (s: string) => norm(s).replace(/[^a-z0-9]/g, "");
/**
 * McLeod's letter prefix on a unit number — reefer trailer "R535965" is trailer 535965 to everybody who
 * says it out loud. Measured 2026-12-06: none of the 46 reefers was found by its number without the R,
 * and no bare number collides with an R-unit, so a digits-only term also reads the unit without it.
 */
const unprefix = (t: string) => t.replace(/^[a-z]{1,2}(?=\d)/, "");
const NUMERIC = /^\d+$/;
/**
 * The START of an identifier (a plate, a VIN, a load) names it only from this many characters. Three
 * digits are a truck: on the Trailers list "806" listed nine trailers whose PLATES start 806…, and not
 * the trailer truck 806 hauls (2026-12-06). A whole short id ("E7", "806") still matches exactly.
 */
const ID_PREFIX_MIN = 4;

/** Does `term` name this identifier — the whole value, a whole token, or the start of one? */
function idMatch(term: string, value: string, kind: "unit" | "id"): 0 | 1 | null {
  const v = norm(value);
  const toks = tokens(value);
  const bare = unpad(term);
  // A unit is also read without its letter prefix, for a term of digits only ("535965" ↔ "R535965").
  const forms = kind === "unit" && NUMERIC.test(term) ? toks.flatMap((t) => [t, unprefix(t)]) : toks;
  const c = compact(term);
  const cv = compact(value);
  if (v === term || forms.includes(term) || forms.some((t) => unpad(t) === bare)) return 0;
  if (c.length >= TAIL_MIN && c === cv) return 0;
  if (kind === "id" && term.length < ID_PREFIX_MIN) return null;
  if (v.startsWith(term) || forms.some((t) => t.startsWith(term) || unpad(t).startsWith(bare))) return 1;
  if (c.length >= TAIL_MIN && cv.startsWith(c)) return 1;
  // A long id's tail — never a unit's, whose tail is another unit ("676" inside 1676).
  if (kind === "id" && c.length >= TAIL_MIN && cv.endsWith(c)) return 1;
  return null;
}

/**
 * Short names the office writes for a make. Each is unambiguous in a fleet list, so it is read as the
 * make itself rather than as a typo of something ("intl" found none of 128 Internationals, 2026-12-06).
 */
const ALIASES: Readonly<Record<string, string>> = {
  intl: "international",
  frtl: "freightliner",
  frht: "freightliner",
  pete: "peterbilt",
  kw: "kenworth",
};

/** Does `term` read this free-text field? 2 = a word starts with it, 3 = somewhere inside, null = no. */
function nameMatch(term: string, name: string): 2 | 3 | null {
  const v = norm(name);
  const toks = tokens(name);
  if (v.startsWith(term) || toks.some((t) => t.startsWith(term))) return 2;
  // A NUMBER is never read from inside a word: "625" is a truck, not the tail of the model "LT625",
  // and "7" is not the 7 in "2027". Measured 2026-12-06: typing truck "6" listed 192 of 223 trucks,
  // "62" listed all 128 LT625s — while 7xx and 6xx trucks were being typed, every time.
  if (NUMERIC.test(term)) return toks.some((t) => unpad(t).startsWith(unpad(term))) ? 2 : null;
  if (v.includes(term)) return 3;
  // A model typed with a space or a dash ("lt 625", "lt-625") is the model LT625.
  const c = compact(term);
  if (c !== term && c.length >= 3 && compact(name).includes(c)) return 3;
  return Object.hasOwn(ALIASES, term) && toks.includes(ALIASES[term]!) ? 2 : null;
}

/**
 * How well `rawTerm` names this driver: 0 an exact truck or ID, 1 the start of one, 2 a name that
 * starts with it, 3 anything else that matches; null when it does not match. An empty term matches
 * everybody at 3. The picker sorts by it; a list only asks whether it is null.
 */
export function driverSearchRank(rawTerm: string, f: DriverSearchFields): number | null {
  let term = norm(rawTerm);
  if (!term) return 3;
  const unitsOnly = UNIT_PREFIX.test(term);
  if (unitsOnly) {
    term = term.replace(UNIT_PREFIX, "").trim();
    if (!term) return 3;
  }
  let best: number | null = null;
  const take = (r: number | null) => {
    if (r !== null && (best === null || r < best)) best = r;
  };

  for (const u of present(f.units)) take(idMatch(term, u, "unit"));
  if (unitsOnly) return best;

  for (const id of present(f.ids)) take(idMatch(term, id, "id"));
  for (const n of present(f.names)) take(nameMatch(term, n));
  if (PHONE_TERM.test(term)) {
    const d = digits(term);
    if (d.length >= PHONE_MIN_DIGITS && present(f.phones).some((p) => digits(p).includes(d))) take(3);
  }
  return best;
}

/**
 * Does the term find this record? The whole term first; failing that, with several words, every word
 * on its own ("mike 1201": the name and the truck). The rule every list's search uses
 * (`matchesRecordSearch`, small-screen page audit 2026-11-28).
 */
export function matchesDriverSearch(term: string, f: DriverSearchFields): boolean {
  if (driverSearchRank(term, f) !== null) return true;
  // "truck"/"unit"/"#" is said OF the next word, so it stays with it: "mike truck 676" is two asks.
  const words: string[] = [];
  for (const w of term.trim().split(/\s+/).filter(Boolean)) {
    const prev = words[words.length - 1];
    if (prev !== undefined && /^(?:truck|unit|#)$/i.test(prev)) words[words.length - 1] = `${prev} ${w}`;
    else words.push(w);
  }
  return words.length > 1 && words.every((w) => driverSearchRank(w, f) !== null);
}

/**
 * The trucks each driver sits in — either seat, retired trucks left out — in unit order. The same
 * seats `seatedDriverIds` counts: a co-driver is in the truck (#1471), and the Drivers list's Vehicles
 * column and its search both read this, so the search finds exactly what the column shows.
 */
export function unitsByDriver(
  vehicles: readonly Pick<Vehicle, "unit_number" | "assigned_driver_id" | "co_driver_id" | "status">[],
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const add = (id: string | null | undefined, unit: string) => {
    if (!id) return;
    const list = out.get(id);
    if (!list) out.set(id, [unit]);
    else if (!list.includes(unit)) list.push(unit);
  };
  for (const v of vehicles) {
    if (v.status === "retired" || !v.unit_number?.trim()) continue;
    add(v.assigned_driver_id, v.unit_number.trim());
    add(v.co_driver_id, v.unit_number.trim());
  }
  for (const list of out.values()) list.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return out;
}
