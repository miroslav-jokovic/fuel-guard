import { describe, expect, it } from "vitest";
import type { FieldEvidence } from "./fieldEvidenceContract.js";
import { hmtRefsOfEvidence, readBolLines, type FinishedRead } from "./bolReadLines.js";

/** A stand-in for `@hazmat/engine`'s notation test: an "LTD QTY" mark. */
const deps = { declaresLimitedQuantity: (l: { marks: string[] }) => l.marks.some((m) => /ltd qty|limited quantity/i.test(m)) };

const src = (reader: FieldEvidence["sources"][number]["reader"], value: unknown) => ({ reader, page: 1, bbox: null, value: value as never });
function ev(path: string, a: unknown, b: unknown = a, extra: FieldEvidence["sources"] = []): FieldEvidence {
  return { path, value: a as never, status: "check", sources: [src("passA", a), src("passB", b), ...extra], ruleVersion: "t" };
}

const line = {
  idText: "UN1263", psn: "Paint", hazardClass: "3", pg: "II", descriptionText: "UN1263, Paint, 3, PG II",
  quantity: { value: null, unit: null }, packageCount: 4, grossWeightLb: 1800, packaging: "4 DRUMS", marks: [] as string[],
};
function read(lines: unknown[], evidence: FieldEvidence[]): FinishedRead {
  return { status: "done", result: { hazmat: { lines } }, evidence };
}
const table = (v: unknown) => [src("table", v)];

describe("readBolLines — one reading of a BOL read for the calculator and the placard proposal (W6)", () => {
  it("is null for a read that is not done or does not parse", () => {
    expect(readBolLines({ status: "running", result: null, evidence: [] }, deps)).toBeNull();
    expect(readBolLines({ status: "done", result: { hazmat: { lines: "x" } }, evidence: [] }, deps)).toBeNull();
  });

  it("names the table's own row for a line, with its count, weight and package type", () => {
    const r = readBolLines(read([line], [ev("hazmat.lines[0].idText", "UN1263", "UN1263", table({ consistent: true, hmtRef: "hmt:1263:II" }))]), deps)!;
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatchObject({
      product: { hmtRef: "hmt:1263:II", via: "table" }, packageType: "drum", packageCount: 4, grossWeightLb: 1800, onlyPassB: false,
    });
    expect(r.noHazmat).toBe(false);
  });

  it("names pass B's row as passB_only when only its reading fits the table (RC3)", () => {
    const verdict = { consistent: false, reason: "psn_no_match", passB: { consistent: true, hmtRef: "hmt:3264:III" } };
    const r = readBolLines(read([line], [ev("hazmat.lines[0].idText", "UN3254", "UN3264", table(verdict))]), deps)!;
    expect(r.lines[0]!.product).toEqual({ hmtRef: "hmt:3264:III", via: "passB_only" });
    expect(r.lines[0]!.ids).toEqual(["UN3254", "UN3264"]);
    expect(hmtRefsOfEvidence([ev("hazmat.lines[0].idText", "UN3254", "UN3264", table(verdict))])).toEqual(["hmt:3264:III"]);
  });

  it("counts Limited Quantity only when BOTH readers read the notation", () => {
    const lq = (a: string[], b: string[]) =>
      readBolLines(read([{ ...line, marks: a }], [ev("hazmat.lines[0].marks", a, b)]), deps)!.lines[0]!.limitedQuantity;
    expect(lq(["LTD QTY"], ["LTD QTY"])).toEqual({ passA: true, passB: true, declared: true });
    expect(lq(["LTD QTY"], [])).toEqual({ passA: true, passB: false, declared: false });
  });

  it("leaves out a pre-printed line with no count, weight or quantity, and lists it", () => {
    const empty = { ...line, packageCount: null, grossWeightLb: null };
    const r = readBolLines(read([empty], []), deps)!;
    expect(r.lines).toEqual([]);
    expect(r.notLoaded).toEqual(["UN1263, Paint, 3, PG II"]);
  });

  it("judges each field from its evidence: a split count is disputed with both readings", () => {
    const r = readBolLines(read([line], [ev("hazmat.lines[0].packageCount", 4, 6)]), deps)!;
    expect(r.lines[0]!.fields.packageCount).toMatchObject({ agree: false, readings: [[4, 6]], state: "check" });
  });

  it("says no hazmat only when neither reader read a hazmat line", () => {
    expect(readBolLines(read([], []), deps)!.noHazmat).toBe(true);
  });
});
