import { describe, expect, it } from "vitest";
import type { PaperAuditView } from "./documentReadingContract.js";
import type { FieldEvidence } from "./fieldEvidenceContract.js";
import { stopReadVerdict, type StopReadInput } from "./stopReadVerdict.js";

/** Pass B produced no reading of the field (a refusal, a truncation): one reader only. */
const ABSENT = Symbol("absent");

/** A field both model readers read, as `shippingEvidence` records it. */
function field(path: string, a: unknown, b: unknown = a, extra: FieldEvidence["sources"] = []): FieldEvidence {
  const sources: FieldEvidence["sources"] = [{ reader: "passA", page: 1, bbox: null, value: a as never }];
  if (b !== ABSENT) sources.push({ reader: "passB", page: 1, bbox: null, value: b as never });
  return { path, value: (a ?? null) as never, status: "check", sources: [...sources, ...extra], ruleVersion: "test" };
}

const pass = (ruleId: string): PaperAuditView["results"][number] => ({ ruleId, outcome: "pass", lineIndex: null, reason: "ok", facts: {} });
const audit = (...results: PaperAuditView["results"]): PaperAuditView => ({ datasetVersion: "t", results });
const HAZMAT_RULES = ["paper_psn_matches_hmt", "paper_class_pg_match", "paper_er_phone", "paper_certification", "paper_page_complete"];

const hazmatLine = [
  field("hazmat.lines[0].idText", "UN1263"),
  field("hazmat.lines[0].hazardClass", "3"),
  field("hazmat.lines[0].pg", "II"),
  field("hazmat.lines[0].grossWeightLb", 4200),
];

function input(over: Partial<StopReadInput> = {}): StopReadInput {
  return {
    slot: "bol",
    evidence: hazmatLine,
    audit: audit(...HAZMAT_RULES.map(pass)),
    declaredPages: 2,
    imageCount: 2,
    tieOut: "agrees",
    ...over,
  };
}

describe("stopReadVerdict — W4, fail closed (D-LW2, D-LW3)", () => {
  it("accepts a hazmat BOL only when every layer passes", () => {
    expect(stopReadVerdict(input())).toEqual({ kind: "accepted" });
  });

  it("is a person's question when there is no read, or it did not parse", () => {
    expect(stopReadVerdict(input({ evidence: [] }))).toEqual({ kind: "needs_person", reasons: ["not_read"] });
    expect(stopReadVerdict(input({ audit: null }))).toEqual({ kind: "needs_person", reasons: ["not_read"] });
  });

  it("D-LW3.1: asks for the pages the driver said exist and did not photograph, by number", () => {
    expect(stopReadVerdict(input({ declaredPages: 3, imageCount: 1 }))).toEqual({
      kind: "retake", pages: [2, 3], reason: "fewer_pages_than_declared",
    });
  });

  it("D-LW3.2/3.4: a missing 'Page n of N' (or a duplicate in its place) asks for that page", () => {
    const pages = { ruleId: "paper_page_complete", outcome: "fail" as const, lineIndex: null, reason: "pages_missing", facts: { of: 3, missingPages: [3] } };
    const v = stopReadVerdict(input({ audit: audit(...HAZMAT_RULES.filter((r) => r !== "paper_page_complete").map(pass), pages) }));
    expect(v).toEqual({ kind: "retake", pages: [3], reason: "pages_missing" });
  });

  it("D-LW2.2: readers that split, or one reader alone, on an engine field stop it", () => {
    const split = [...hazmatLine.slice(1), field("hazmat.lines[0].idText", "UN1263", "UN1268")];
    expect(stopReadVerdict(input({ evidence: split }))).toEqual({ kind: "needs_person", reasons: ["readers_disagree"] });
    const alone = [...hazmatLine.slice(1), field("hazmat.lines[0].idText", "UN1263", ABSENT)];
    expect(stopReadVerdict(input({ evidence: alone }))).toEqual({ kind: "needs_person", reasons: ["one_reader_only"] });
  });

  it("does not hold a hazmat paper on a split outside the engine's inputs", () => {
    const evidence = [...hazmatLine, field("identity.bolNumber", "0135071", "0135O71")];
    expect(stopReadVerdict(input({ evidence }))).toEqual({ kind: "accepted" });
  });

  it("D-LW2.3/2.6: a table, phone or certification rule that fails OR cannot tell stops it", () => {
    for (const [ruleId, reason] of [
      ["paper_class_pg_match", "hazmat_table"],
      ["paper_er_phone", "emergency_phone"],
      ["paper_certification", "shipper_certification"],
    ] as const) {
      for (const outcome of ["fail", "cannot_tell"] as const) {
        const results = HAZMAT_RULES.map((r) => (r === ruleId ? { ...pass(r), outcome, reason: "x" } : pass(r)));
        expect(stopReadVerdict(input({ audit: audit(...results) })), `${ruleId} ${outcome}`).toEqual({ kind: "needs_person", reasons: [reason] });
      }
    }
  });

  it("D-LW2.5: rows that do not add up to the printed total stop it; no total printed does not", () => {
    const sums = (value: unknown) => field("hazmat.lines[0].packageCount", 12, 12, [{ reader: "arithmetic", page: null, bbox: null, value: value as never }]);
    expect(stopReadVerdict(input({ evidence: [...hazmatLine, sums(10)] }))).toEqual({ kind: "needs_person", reasons: ["totals_do_not_add_up"] });
    expect(stopReadVerdict(input({ evidence: [...hazmatLine, sums(12)] }))).toEqual({ kind: "accepted" });
  });

  it("D-LW2.4: on a hazmat paper an unknown McLeod tie-out fails closed; a disagreeing one stops any paper", () => {
    expect(stopReadVerdict(input({ tieOut: "unknown" }))).toEqual({ kind: "needs_person", reasons: ["tie_out_unknown"] });
    const plain = input({ evidence: [field("identity.bolNumber", "1")], audit: audit(), tieOut: "unknown" });
    expect(stopReadVerdict(plain)).toEqual({ kind: "accepted" });
    expect(stopReadVerdict({ ...plain, tieOut: "disagrees" })).toEqual({ kind: "needs_person", reasons: ["tie_out_disagrees"] });
  });

  it("D-LW17: a paper that belongs to no order is not tied out, and every other layer still decides", () => {
    expect(stopReadVerdict(input({ tieOut: "no_order" }))).toEqual({ kind: "accepted" });
    expect(stopReadVerdict(input({ tieOut: "no_order", imageCount: 1, declaredPages: 2 })).kind).toBe("retake");
  });

  it("a non-hazmat BOL is not held for printing no page numbers (D-LW3, last line)", () => {
    const unnumbered = { ruleId: "paper_page_complete", outcome: "fail" as const, lineIndex: null, reason: "multi_page_unnumbered", facts: {} };
    const plain = input({ evidence: [field("identity.bolNumber", "1")], audit: audit(unnumbered) });
    expect(stopReadVerdict(plain)).toEqual({ kind: "accepted" });
    expect(stopReadVerdict(input({ audit: audit(...HAZMAT_RULES.filter((r) => r !== "paper_page_complete").map(pass), unnumbered) }))).toEqual({
      kind: "needs_person", reasons: ["page_numbering"],
    });
  });

  it("D-LW4: a POD needs a signature both readers found; both finding none asks for a retake", () => {
    const pod = (a: unknown, b: unknown = a) =>
      input({ slot: "pod", evidence: [field("execution.receiverSignaturePresent", a, b)], audit: audit(), declaredPages: null, imageCount: 1 });
    expect(stopReadVerdict(pod(true))).toEqual({ kind: "accepted" });
    expect(stopReadVerdict(pod(false))).toEqual({ kind: "retake", pages: [], reason: "no_receiver_signature" });
    expect(stopReadVerdict(pod(true, false))).toEqual({ kind: "needs_person", reasons: ["receiver_signature_unclear"] });
    expect(stopReadVerdict(pod(null))).toEqual({ kind: "needs_person", reasons: ["receiver_signature_unclear"] });
  });
});
