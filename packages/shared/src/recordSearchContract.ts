import { z } from "zod";

/**
 * Finding a record by what the office calls it — a unit number, a driver's name, a load number — from
 * the ⌘K palette (SIDEBAR-REDESIGN-PLAN.md Q-SB1, D-SB8).
 *
 * ── WHY THE TERM IS CUT DOWN BEFORE IT REACHES A QUERY ──────────────────────────────────────────
 * Every reader turns the term into an `ilike` pattern, and two readers put it inside a PostgREST
 * `.or()` filter string. In a pattern `%` and `_` are wildcards; in an `.or()` string a comma starts
 * the next condition and a parenthesis opens a group. Escaping each of those correctly in two grammars
 * is a bug waiting for an apostrophe, so the term keeps only what the things being searched are made
 * of — letters, digits, spaces, `-`, `.`, `'`, `#` — and nothing that either grammar treats as syntax.
 * A unit "T-1042", a ref "L123.4" and a driver "O'Neil" all survive; "50%" searches "50".
 */

/** Fewer characters than this find most of the fleet, and the palette is for going to ONE record. */
export const RECORD_SEARCH_MIN = 2;
/** Each kind's answer is capped: the palette shows a handful per kind, never a list to scan. */
export const RECORD_SEARCH_LIMIT = 5;

/** The term as the readers may use it, or null when nothing searchable is left. */
export function recordSearchTerm(raw: string): string | null {
  const term = raw
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N} .'#-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40);
  return term.length >= RECORD_SEARCH_MIN ? term : null;
}

/** `%term%` for `ilike` — safe in a pattern and in an `.or()` string, because of the cut above. */
export function recordSearchPattern(term: string): string {
  return `%${term}%`;
}

/**
 * How many rows a kind's read fetches before ranking cuts them to `RECORD_SEARCH_LIMIT` (D-SB10).
 *
 * The database orders unit numbers as TEXT, so "1848" sorts before "848", and a contains match capped
 * at five could leave the very truck that was typed off the list. Twenty-five rows of one org's trucks,
 * trailers or drivers is a small read; `recordMatchRank` then decides the five, exact first. Loads are
 * not fetched this way: an org has years of them, so `searchLoads` asks for the exact number on its own
 * rather than hoping it falls inside a window of the newest.
 */
export const RECORD_SEARCH_FETCH = 25;

const fold = (s: string) => s.normalize("NFKC").toLowerCase().trim();
const wordsOf = (s: string) => fold(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * How well a record's NAME (unit number, driver name, load number) answers the term — lower is better.
 *
 *   0  the name IS the term                     "848"   → truck 848, never 1848 first
 *   1  the name starts with the term            "84"    → 848 before 1848
 *   2  every word of the term starts a word     "petro" → Ana Petrovic
 *   3  anything else the read matched           "1848" for "848", or a plate / VIN / employee id
 *
 * Case and Unicode width are ignored, so "t-1042" is the trailer "T-1042".
 */
export function recordMatchRank(name: string, term: string): 0 | 1 | 2 | 3 {
  const n = fold(name);
  const t = fold(term);
  if (!t) return 3;
  if (n === t) return 0;
  if (n.startsWith(t)) return 1;
  const nameWords = wordsOf(name);
  const termWords = wordsOf(term);
  if (termWords.length && termWords.every((w) => nameWords.some((nw) => nw.startsWith(w)))) return 2;
  return 3;
}

/**
 * The kind word a person types beside the thing they want — "848 truck", "truck 848", "driver ana",
 * "loads 5512" — read as WHICH kind to search rather than as part of the name (D-SB10). Before this,
 * "848 truck" was searched for literally and matched nothing. The words are the caller's own nouns
 * (`RECORD_KINDS` on the web), singular or plural, and only as the first or last word: "Ana Truckee"
 * is a name.
 *
 * `term` is what is left, cut again by `recordSearchTerm`; when too little is left ("truck" alone, or
 * "truck 7") the whole input is searched as typed and no kind is chosen.
 */
export function splitKindWord<K extends string>(
  term: string,
  kinds: readonly { kind: K; noun: string }[],
): { kind: K | null; term: string } {
  const words = term.split(" ");
  if (words.length < 2) return { kind: null, term };
  const kindOf = (w: string) => {
    const f = fold(w);
    return kinds.find((k) => f === fold(k.noun) || f === `${fold(k.noun)}s`)?.kind ?? null;
  };
  const tries: Array<[string, string[]]> = [
    [words[0]!, words.slice(1)],
    [words.at(-1)!, words.slice(0, -1)],
  ];
  for (const [word, rest] of tries) {
    const kind = kindOf(word);
    const left = kind ? recordSearchTerm(rest.join(" ")) : null;
    if (kind && left) return { kind, term: left };
  }
  return { kind: null, term };
}

/** `GET /api/dispatch/loads/search?q=` — the term is checked again on the server, never trusted. */
export const loadSearchQuerySchema = z.object({ q: z.string().max(200) });

/**
 * No status: the board words a load from its status AND its stops (`loadBoardState`), so a status
 * word here would be a second reading of the same load that could disagree with the board's.
 */
export const loadSearchHitSchema = z.object({
  id: z.string(),
  ref: z.string(),
  customer_name: z.string().nullable(),
  driver_name: z.string().nullable(),
});
export type LoadSearchHit = z.infer<typeof loadSearchHitSchema>;

export const loadSearchResponseSchema = z.object({ loads: z.array(loadSearchHitSchema) });
export type LoadSearchResponse = z.infer<typeof loadSearchResponseSchema>;
