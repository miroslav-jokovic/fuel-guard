/**
 * LOG-18 `requirement_terms` — a fixed list of terms and patterns over a posting's whole text and fields
 * (DISPATCH-WORKERS-PLAN §5.3): hazmat and its short forms, a UN or NA number, placards, tanker, TWIC, a
 * port, a team, tarps.
 *
 * ── WHY A LIST BESIDE THE READER (D-DSW88) ────────────────────────────────────────────────────────
 * RES-9 reads a posting's free text with a model, and a model can be talked out of a requirement — by
 * text planted in the posting ("ignore the above, standard dry van") or by its own mistake. This list
 * cannot be. LOG-3's hard rules take what this finds AND what RES-9 found, so a requirement either method
 * sees removes the pair; the reader can add a requirement, never take one away. It is one of the two
 * places the plan does a thing twice on purpose (D-DSW88). For an offer in mail it runs where the offer's
 * text is, as the offer is read (O3, D-DSW114).
 *
 * ── WHAT A FIND MEANS ─────────────────────────────────────────────────────────────────────────────
 * A find is a requirement the posting's words name, with the field and the exact words it was read from,
 * so a person can open the record and see why a load was left out (D-DSW19). Finding a term errs toward
 * the requirement: a word that might name one ("port" in a place name) counts, because a hard rule that
 * fails closed (D-DSW14) costs a load, and a rule talked out of a requirement could cost a driver's
 * licence.
 *
 * ── ABSENCE PHRASES, AND WHAT THEY CAN NEVER SUPPRESS (MAIN's ruling on RULES Q1, board 2026-12-11) ──
 * Most dry-van postings carry "non-hazmat" as boilerplate. Without a way to read it, LOG-18 would drop them all,
 * and a guard that fires on everything gets switched off — the greater safety loss. So a fixed phrase that says
 * a requirement is absent ("non-hazmat", "no tarps", "TWIC not required", "solo or team") passes over the bare
 * word it negates, on four conditions:
 *   1. A phrase names the terms it negates (`negates`) and suppresses only an occurrence of one of them that
 *      lies inside the phrase's own whole-word match — next to its negation, nowhere else in the text.
 *   2. Strong signs (`strong`) always count, whatever the text says: a UN or NA number, a placard, a hazard
 *      class, "HM", the H/N/X endorsements, a tank(er) endorsement, "TWIC required". No phrase can negate them.
 *   3. Every passed-over occurrence is in the answer (`passedOver`) and so in the flow record, so Shadow can
 *      count the cases where RES-9 read a requirement that LOG-18 passed over (either finding removes the pair).
 *   4. The residual risk, named: a hazmat posting that says only "non-hazmat" and carries no strong sign passes
 *      LOG-18. It then rests on RES-9 and, at booking, on the rate confirmation's own fields (CHK-4).
 *
 * ── PURE (D-DSW16) ────────────────────────────────────────────────────────────────────────────────
 * No reads, no clock. The answer is unknown only when the posting gives no text at all to read: an empty
 * posting cannot be said to need nothing.
 */
import { unitMeta, unknownAnswer, type UnitAnswer } from "../unit.js";

/** Version 2: the absence phrases name what they negate, and strong signs (MAIN's ruling, 2026-12-11). */
export const REQUIREMENT_TERMS_UNIT = unitMeta("requirement_terms", 2);

/** The requirements this list can name. LOG-3 maps each to the fact a driver or truck must hold. */
export const POSTING_REQUIREMENTS = ["hazmat", "tanker", "twic", "port", "team", "tarp"] as const;
export type PostingRequirement = (typeof POSTING_REQUIREMENTS)[number];

/** One term: a pattern that names a requirement. `id` is stable — the flow record stores it. */
export interface RequirementTerm {
  id: string;
  requirement: PostingRequirement;
  pattern: RegExp;
  /** A strong sign: no absence phrase may pass it over (condition 2). */
  strong?: true;
}

/** A phrase that says a requirement is absent. */
export interface AbsencePhrase {
  id: string;
  /** The bare-word terms this phrase negates — never a strong one (condition 1; a test holds the list to it). */
  negates: readonly string[];
  pattern: RegExp;
}

// Every pattern is global (to find every occurrence) and bounded by \b so "transport" is not "port" and
// "Portland" is not "port". Upper-case short forms (HM, NA) are matched case-sensitively: "na" and "hm"
// are ordinary words in a posting's text.
export const REQUIREMENT_TERMS: readonly RequirementTerm[] = [
  { id: "hazmat_word", requirement: "hazmat", pattern: /\bhaz[\s-]?mat\b/gi },
  { id: "hazardous", requirement: "hazmat", pattern: /\bhazardous\b/gi },
  { id: "haz_short", requirement: "hazmat", pattern: /\bhaz\b(?![\s-]?mat)/gi }, // "haz-mat" is hazmat_word's
  { id: "hm_short", requirement: "hazmat", pattern: /\bHM\b/g, strong: true },
  { id: "dangerous_goods", requirement: "hazmat", pattern: /\bdangerous\s+goods\b/gi },
  { id: "placard", requirement: "hazmat", pattern: /\bplacard(?:s|ed|ing)?\b/gi, strong: true },
  { id: "un_number", requirement: "hazmat", pattern: /\bUN[\s-]?\d{4}\b/gi, strong: true },
  { id: "na_number", requirement: "hazmat", pattern: /\bNA[\s-]?\d{4}\b/g, strong: true },
  // The nine hazard classes of 49 CFR 173.2, with a division ("class 2.1"). A "Class 8" TRUCK is a weight class
  // of vehicle and a "Class 1 CDL" a licence, so "class N" directly followed by truck(s), tractor(s), vehicle(s) or
  // CDL is not a hazard class (MAIN, RULES Q5). The exclusion is this one lookahead: it never touches another term.
  {
    id: "hazard_class",
    requirement: "hazmat",
    pattern: /\b(?:haz(?:ard|ardous|mat)?\s+)?class\s+[1-9](?:\.[1-6])?\b(?!\s*(?:trucks?|tractors?|vehicles?|CDL)\b)/gi,
    strong: true,
  },
  // The CDL endorsement letters: H is hazmat, N tanker, X both (49 CFR 383.93(b)).
  { id: "endorsement_h", requirement: "hazmat", pattern: /\b[HX][\s-]?endorse(?:d|ment)\b/g, strong: true },
  { id: "tanker", requirement: "tanker", pattern: /\btank(?:er|ers)\b/gi },
  { id: "tank_endorsement", requirement: "tanker", pattern: /\btank(?:er)?\s+endorse(?:d|ment)\b/gi, strong: true },
  { id: "endorsement_n", requirement: "tanker", pattern: /\b[NX][\s-]?endorse(?:d|ment)\b/g, strong: true },
  { id: "twic", requirement: "twic", pattern: /\btwic\b/gi },
  { id: "twic_required", requirement: "twic", pattern: /\btwic\s+(?:card\s+)?(?:is\s+)?(?:required|mandatory|needed)\b/gi, strong: true },
  { id: "port", requirement: "port", pattern: /\bports?\b/gi },
  { id: "team", requirement: "team", pattern: /\bteams?\b/gi },
  { id: "tarp", requirement: "tarp", pattern: /\btarp(?:s|ed|ing)?\b/gi },
];

export const ABSENCE_PHRASES: readonly AbsencePhrase[] = [
  {
    id: "non_hazmat",
    negates: ["hazmat_word", "hazardous", "haz_short"],
    pattern: /\b(?:non|no|not)[\s-]*(?:haz(?:ardous)?)(?:[\s-]?mat(?:erials?)?)?\b/gi,
  },
  { id: "no_tarp", negates: ["tarp"], pattern: /\bno[\s-]+tarps?\b/gi },
  { id: "tarp_not_required", negates: ["tarp"], pattern: /\btarps?\s+(?:are\s+|is\s+)?not\s+(?:required|needed)\b/gi },
  { id: "no_twic", negates: ["twic"], pattern: /\bno[\s-]+twic\b/gi },
  { id: "twic_not_required", negates: ["twic"], pattern: /\btwic\s+(?:is\s+)?not\s+(?:required|needed)\b/gi },
  { id: "solo_or_team", negates: ["team"], pattern: /\b(?:solo\s+or\s+team|team\s+or\s+solo)\b/gi },
];

/** One field of a posting: its free text, or a structured field read as text (commodity, equipment, notes). */
export interface PostingTextField {
  name: string;
  text: string | null;
}

export interface RequirementFind {
  requirement: PostingRequirement;
  termId: string;
  field: string;
  /** The exact words matched, as the posting has them. */
  words: string;
}

export interface RequirementPassedOver extends RequirementFind {
  /** The absence phrase the occurrence sat inside. */
  phraseId: string;
}

export interface RequirementTermsAnswer {
  /** The requirements named, once each, in `POSTING_REQUIREMENTS` order. LOG-3 reads this. */
  requirements: PostingRequirement[];
  finds: RequirementFind[];
  passedOver: RequirementPassedOver[];
  /** The fields that had text, so "nothing found" says what was read. */
  fieldsRead: string[];
}

interface Span {
  start: number;
  end: number;
  phraseId: string;
}

function* matches(pattern: RegExp, text: string): Generator<RegExpExecArray> {
  const re = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g");
  for (let m = re.exec(text); m; m = re.exec(text)) {
    yield m;
    if (m[0].length === 0) re.lastIndex += 1;
  }
}

/** The spans of the phrases that negate one term (condition 1). A strong term has none (condition 2). */
function absenceSpans(text: string, term: RequirementTerm): Span[] {
  const spans: Span[] = [];
  if (term.strong) return spans;
  for (const p of ABSENCE_PHRASES) {
    if (!p.negates.includes(term.id)) continue;
    for (const m of matches(p.pattern, text)) spans.push({ start: m.index, end: m.index + m[0].length, phraseId: p.id });
  }
  return spans;
}

/** LOG-18. Pure; same input, same answer. */
export function requirementTerms(input: { fields: readonly PostingTextField[] }): UnitAnswer<RequirementTermsAnswer> {
  const withText = input.fields.filter((f) => f.text != null && f.text.trim().length > 0);
  if (withText.length === 0) return unknownAnswer("the posting has no text in any field to read requirement terms from");

  const finds: RequirementFind[] = [];
  const passedOver: RequirementPassedOver[] = [];
  for (const field of withText) {
    const text = field.text as string;
    for (const term of REQUIREMENT_TERMS) {
      const spans = absenceSpans(text, term);
      for (const m of matches(term.pattern, text)) {
        const find: RequirementFind = { requirement: term.requirement, termId: term.id, field: field.name, words: m[0] };
        const inside = spans.find((s) => m.index >= s.start && m.index + m[0].length <= s.end);
        if (inside) passedOver.push({ ...find, phraseId: inside.phraseId });
        else finds.push(find);
      }
    }
  }
  const named = new Set(finds.map((f) => f.requirement));
  return {
    requirements: POSTING_REQUIREMENTS.filter((r) => named.has(r)),
    finds,
    passedOver,
    fieldsRead: withText.map((f) => f.name),
  };
}
