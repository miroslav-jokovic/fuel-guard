import { packageTypeFromPrinted } from "./hazmatPackaging.js";
import {
  arithmeticBacks,
  readersAgree,
  rowWitnessesBack,
  settledReading,
  witnessedReading,
  valueAtPath,
  type FieldEvidence,
  type FieldStatus,
} from "./fieldEvidenceContract.js";
import {
  classifyLineLoadState,
  shippingDocumentSchema,
  type OtherLine,
  type PrintedHazmatLine,
} from "./shippingDocumentContract.js";

/**
 * A finished BOL read → its hazmat lines, each with the table row it names and what the witnesses found on every
 * field (LOAD-WIZARD-PLAN W6, D-LW7). ONE reading of a read, for every consumer: the office Placard calculator's
 * prefill (`apps/web/.../bolPrefill.ts`, which turns these into form lines and screen words) and the driver-stop
 * placard proposal (W6, in the API). Before 2026-12-02 this lived inside the web prefill; moving it here, instead
 * of copying it into the API, is what keeps the proposal and the calculator from ever disagreeing about which
 * product a line is, or whether its Limited Quantity notation counts.
 *
 * The rules, each with its reason (unchanged from the prefill, DOCUMENT-READER-PLAN §7A N6, D-DR4):
 *   - A line's product is only the Hazardous Materials Table's own row for what was printed (the table witness,
 *     `hmtWitness.ts`), never a search. Where the readers split and only pass B's reading fits the table (RC3),
 *     that row is named with `via: "passB_only"` so a consumer can still ask a person.
 *   - Limited Quantity counts only when BOTH readers read the notation: a wrong LQ is the one reading error that
 *     could UNDER-placard. The notation test is the engine's (`declaresLimitedQuantity`), passed in because this
 *     package does not depend on `@hazmat/engine` (it ships in the driver bundle).
 *   - Template lines a shipper pre-prints with no count, weight or quantity (`classifyLineLoadState`) are left out
 *     and listed: they are not aboard.
 *   - A field is never *Read* on its own say-so: its state is the evidence's `status` (D-DR17).
 */

/** What the witnesses found on one field, from the evidence of the paths behind it. */
export interface ReadFieldJudgement {
  /** The acceptance rule's verdict (`FieldEvidence.status`); `check` when the read recorded no evidence. */
  state: FieldStatus;
  /** Both model readers read the same value (true), different values (false), or only one read it (null). */
  agree: boolean | null;
  /** Where the readers disagree: what each read, pass A first, one pair per disagreeing path. */
  readings: [unknown, unknown][];
  /** The OCR engine found this value on the line's own printed row (true), judged the row and did not (false), or did not judge (null). */
  rowBacked: boolean | null;
  /** The paper's totals back this value (true), back another reading or fit none (false), or did not judge (null). */
  sumBacked: boolean | null;
  /** The reading every printed witness that judged the field shows, when one reader read it (`witnessedReading`). */
  witnessed: unknown;
  /** The evidence paths behind the field. */
  paths: string[];
}

export type BolLineFieldKey = "product" | "packageType" | "packageCount" | "grossWeight" | "limitedQuantity";

/** The table's verdict, as `shippingEvidence.ts` records it on a line's judged fields. */
export type TableOneVerdict = { consistent: true; hmtRef: string } | { consistent: false; reason: string };
/** `passB`: the table's verdict on pass B's reading of the line, where the readers read it differently (RC3). */
export type TableVerdict = TableOneVerdict & { passB?: TableOneVerdict };

export interface ReadBolLine {
  /** The line's index in the read (`hazmat.lines[n]`). */
  index: number;
  /** The description as printed, for the person checking it against the page. */
  printed: string;
  /** Only pass B saw this line (it sits after pass A's last). */
  onlyPassB: boolean;
  /** The table's verdict on the line's id; null when no table verdict was recorded. */
  verdict: TableVerdict | null;
  /** The table row the line names, and how: the table on the agreed reading, or pass B's reading only. */
  product: { hmtRef: string; via: "table" | "passB_only" } | null;
  /** The two readers' UN/NA numbers, pass A first, as read. */
  ids: unknown[];
  /** The number the page itself settled a split on (Q-RC7, `settledReading`), when it did. */
  settledId: string | null;
  /** The printed class says Combustible liquid: the §173.150(f) election stays a person's (D1). */
  saysCombustible: boolean;
  /** The printed packaging phrase, and the package type it reads as ("" when no type knows the phrase, or none). */
  packaging: string | null;
  packageType: string;
  packageCount: number | null;
  grossWeightLb: number | null;
  /** LQ as each reader read it (null: that reader read none of the line), and whether it counts (both true). */
  limitedQuantity: { passA: boolean | null; passB: boolean | null; declared: boolean };
  fields: Record<BolLineFieldKey, ReadFieldJudgement>;
}

export interface ReadBolLines {
  lines: ReadBolLine[];
  /** Printed lines with no count, weight or quantity: left out, listed so a person can add one back. */
  notLoaded: string[];
  /** Neither reader read a hazmat line (not pass A, and not a line only pass B saw). */
  noHazmat: boolean;
  /** Whether the second reader's document is in the evidence at all. */
  bothReaders: boolean;
  /** The non-hazardous lines the paper prints, as read. */
  otherLines: string[];
}

/** A finished read, as `ReadResponse` carries it. */
export interface FinishedRead {
  status: string;
  result: unknown;
  evidence: readonly FieldEvidence[];
}

export interface ReadBolLinesDeps {
  /** `@hazmat/engine`'s notation test, so the LQ rule is the engine's own. */
  declaresLimitedQuantity: (line: { marks: string[]; psn: string | null; packaging: string | null }) => boolean;
}

const LINE_PATH_RX = /^hazmat\.lines\[(\d+)\]\./;
const OTHER_DESCRIPTION_RX = /^otherLines\[(\d+)\]\.description$/;

export function tableVerdictOf(e: FieldEvidence | undefined): TableVerdict | null {
  const v = e?.sources.find((s) => s.reader === "table")?.value as TableVerdict | null | undefined;
  return v && typeof v === "object" && "consistent" in v ? v : null;
}

/** Every `hmtRef` the table named in a read, pass B's readings included — what a product lookup asks for. */
export function hmtRefsOfEvidence(evidence: readonly FieldEvidence[]): string[] {
  const refs = evidence.flatMap((e) => {
    const v = tableVerdictOf(e);
    return [v, v?.passB].flatMap((x) => (x?.consistent ? [x.hmtRef] : []));
  });
  return [...new Set(refs)];
}

/** Null when the read is not finished or its document does not parse. */
export function readBolLines(read: FinishedRead, deps: ReadBolLinesDeps): ReadBolLines | null {
  if (read.status !== "done") return null;
  const parsed = shippingDocumentSchema.safeParse(read.result);
  if (!parsed.success) return null;
  const doc = parsed.data;
  const byPath = new Map(read.evidence.map((e) => [e.path, e]));

  // Pass A's lines, then any only pass B saw (shippingEvidence.ts puts them after A's last).
  const evidenceLines = read.evidence.map((e) => LINE_PATH_RX.exec(e.path)).filter((m) => m !== null).map((m) => Number(m[1]));
  const count = Math.max(doc.hazmat.lines.length, ...evidenceLines.map((i) => i + 1));

  const lines: ReadBolLine[] = [];
  const notLoaded: string[] = [];
  for (let i = 0; i < count; i++) {
    const at = <K extends keyof PrintedHazmatLine>(key: K): PrintedHazmatLine[K] => {
      const path = `hazmat.lines[${i}].${key}`;
      const e = byPath.get(path);
      return (e ? e.value : valueAtPath(doc, path)) as PrintedHazmatLine[K];
    };
    const line = {
      idText: at("idText"), psn: at("psn"), hazardClass: at("hazardClass"), pg: at("pg"), descriptionText: at("descriptionText"),
      quantity: { value: valueOf(byPath, doc, `hazmat.lines[${i}].quantity.value`) as number | null, unit: valueOf(byPath, doc, `hazmat.lines[${i}].quantity.unit`) as string | null },
      packageCount: at("packageCount"), grossWeightLb: at("grossWeightLb"), packaging: at("packaging"), marks: at("marks") ?? [],
    };
    const printed = line.descriptionText ?? [line.idText, line.psn, line.hazardClass, line.pg].filter(Boolean).join(", ");
    if (classifyLineLoadState(line) === "preprinted_not_loaded") {
      notLoaded.push(printed);
      continue;
    }
    lines.push(readLine(i, line, printed, byPath, i >= doc.hazmat.lines.length, deps));
  }

  return {
    lines,
    notLoaded,
    noHazmat: count === 0,
    bothReaders: read.evidence.some((e) => e.sources.some((s) => s.reader === "passB")),
    otherLines: otherDescriptions(read.evidence, doc.otherLines),
  };
}

type ReadLine = Pick<PrintedHazmatLine, "hazardClass" | "packageCount" | "grossWeightLb" | "packaging">;

function readLine(
  i: number, line: ReadLine, printed: string, byPath: Map<string, FieldEvidence>, onlyPassB: boolean, deps: ReadBolLinesDeps,
): ReadBolLine {
  const p = (key: string) => `hazmat.lines[${i}].${key}`;
  const field = (paths: string[]) => judgeReadField(paths.map((x) => byPath.get(x)), paths);

  const verdict = tableVerdictOf(byPath.get(p("idText")));
  const onlyB = verdict && !verdict.consistent && verdict.passB?.consistent ? verdict.passB : null;
  const product = verdict?.consistent ? { hmtRef: verdict.hmtRef, via: "table" as const }
    : onlyB ? { hmtRef: onlyB.hmtRef, via: "passB_only" as const } : null;
  const ids = byPath.get(p("idText"))?.sources.filter((s) => s.reader === "passA" || s.reader === "passB").map((s) => s.value) ?? [];
  const settled = settledReading(byPath.get(p("idText")) ?? { path: "", sources: [] });

  const lqOf = (reader: "passA" | "passB") => {
    const v = (key: string) => byPath.get(p(key))?.sources.find((s) => s.reader === reader)?.value;
    if (v("marks") === undefined && v("psn") === undefined && v("packaging") === undefined) return null;
    return deps.declaresLimitedQuantity({ marks: (v("marks") as string[] | null) ?? [], psn: (v("psn") as string | null) ?? null, packaging: (v("packaging") as string | null) ?? null });
  };
  const lqA = lqOf("passA");
  const lqB = lqOf("passB");
  const lq = field([p("marks"), p("psn"), p("packaging")]);
  lq.agree = lqA === null || lqB === null ? null : lqA === lqB;

  return {
    index: i,
    printed,
    onlyPassB,
    verdict,
    product,
    ids,
    settledId: typeof settled === "string" ? settled : null,
    saysCombustible: /combustible/i.test(line.hazardClass ?? ""),
    packaging: line.packaging ?? null,
    packageType: packageTypeFromPrinted(line.packaging),
    packageCount: line.packageCount ?? null,
    grossWeightLb: line.grossWeightLb ?? null,
    limitedQuantity: { passA: lqA, passB: lqB, declared: lqA === true && lqB === true },
    fields: {
      product: field([p("idText"), p("psn"), p("hazardClass"), p("pg")]),
      packageType: packageTypeField(field([p("packaging")]), byPath.get(p("packaging"))),
      packageCount: field([p("packageCount")]),
      grossWeight: field([p("grossWeightLb")]),
      limitedQuantity: lq,
    },
  };
}

/**
 * The package type field is a READING of the printed phrase (`packageTypeFromPrinted`), so the readers agree on it
 * when their phrases read as the same type — "2 DRUM" and "2 Steel Drums" are one drum line. The count inside the
 * phrase is `packageCount`'s to judge, from its own path. When either phrase reads as no known type, the raw
 * comparison stands.
 */
function packageTypeField(f: ReadFieldJudgement, e: FieldEvidence | undefined): ReadFieldJudgement {
  const of = (r: string) => e?.sources.find((s) => s.reader === r);
  const a = of("passA");
  const b = of("passB");
  if (!a || !b || f.agree !== false) return f;
  const ta = packageTypeFromPrinted(a.value as string | null);
  const tb = packageTypeFromPrinted(b.value as string | null);
  if (!ta || !tb || ta !== tb) return f;
  return { ...f, agree: true, readings: [] };
}

/**
 * One field from the evidence of the paths behind it. The state is the weakest of theirs, except that a field is
 * *Not read* only when every path behind it is (one legible part makes it something to check). No evidence at
 * all — a read from before the acceptance rule — is *Check*, never *Read*.
 */
export function judgeReadField(es: (FieldEvidence | undefined)[], paths: string[]): ReadFieldJudgement {
  const known = es.filter((e): e is FieldEvidence => e !== undefined);
  const legible = known.filter((e) => e.status !== "not_read");
  const state: FieldStatus = known.length === 0 ? "check"
    : legible.length === 0 ? "not_read"
    : legible.every((e) => e.status === "read") ? "read" : "check";
  const agreements = known.map(readersAgree);
  const agree = agreements.includes(false) ? false : agreements.length > 0 && agreements.every((a) => a === true) ? true : null;
  const rows = known.map(rowWitnessesBack).filter((r): r is boolean => r !== null);
  const rowBacked = rows.length === 0 ? null : rows.every(Boolean);
  const sums = known.map(arithmeticBacks).filter((r): r is boolean => r !== null);
  const sumBacked = sums.length === 0 ? null : sums.every(Boolean);
  // One path only: a field made of several (the product) has no single reading to put first.
  const witnessed = known.length === 1 ? witnessedReading(known[0]!) : null;
  const readings = known.flatMap((e): [unknown, unknown][] => {
    if (readersAgree(e) !== false) return [];
    const of = (r: string) => e.sources.find((x) => x.reader === r)?.value ?? null;
    return [[of("passA"), of("passB")]];
  });
  return { state, agree, readings, rowBacked, sumBacked, witnessed, paths };
}

/**
 * The non-hazmat lines' descriptions, from the evidence when it holds them — so a line only pass B saw is listed
 * too — else from the document. A read made under profile 1.2.0 recorded `otherLines` as one leaf list of strings.
 */
function otherDescriptions(evidence: readonly FieldEvidence[], doc: readonly OtherLine[]): string[] {
  const rows = evidence
    .map((e) => [OTHER_DESCRIPTION_RX.exec(e.path), e.value] as const)
    .filter(([m, v]) => m !== null && typeof v === "string")
    .sort(([a], [b]) => Number(a![1]) - Number(b![1]))
    .map(([, v]) => v as string);
  if (rows.length > 0) return rows;
  const legacy = evidence.find((e) => e.path === "otherLines")?.value;
  if (Array.isArray(legacy) && legacy.length > 0) return legacy.filter((l): l is string => typeof l === "string");
  return doc.map((l) => l.description);
}

function valueOf(byPath: Map<string, FieldEvidence>, doc: unknown, path: string): unknown {
  const e = byPath.get(path);
  return e ? e.value : valueAtPath(doc, path) ?? null;
}
