import { describe, expect, it } from "vitest";
import type { HazmatProduct } from "./hazmatApi.js";
import type { ReadBolLine, ReadBolLines, ReadFieldJudgement } from "./bolReadLines.js";
import { readLineForm, stopPlacardDecision, type StopPlacardInput } from "./stopPlacardProposal.js";

const GASOLINE = {
  hmtRef: "UN1203-gasoline#II", entryId: "UN1203-gasoline", idPrefix: "UN", idNumber: "1203", idLabel: "UN1203",
  psn: "Gasoline", hazardClass: "3", subsidiaryClasses: [], pg: "II", symbols: [], label: "UN1203 · Gasoline",
  isFuelCommon: true, isMarinePollutant: false, marinePollutantSevere: null,
} as unknown as HazmatProduct;

const field = {} as ReadFieldJudgement;
function line(over: Partial<ReadBolLine> = {}): ReadBolLine {
  return {
    index: 0, printed: "UN1203, Gasoline, 3, PG II", onlyPassB: false,
    verdict: { consistent: true, hmtRef: GASOLINE.hmtRef }, product: { hmtRef: GASOLINE.hmtRef, via: "table" },
    ids: ["UN1203", "UN1203"], settledId: null, saysCombustible: false,
    packaging: "drums", packageType: "drum", packageCount: 4, grossWeightLb: 1800,
    limitedQuantity: { passA: false, passB: false, declared: false },
    fields: { product: field, packageType: field, packageCount: field, grossWeight: field, limitedQuantity: field },
    ...over,
  };
}
function lines(ls: ReadBolLine[], over: Partial<ReadBolLines> = {}): ReadBolLines {
  return { lines: ls, notLoaded: [], noHazmat: ls.length === 0, bothReaders: true, otherLines: [], ...over };
}
const base: StopPlacardInput = { verdict: { kind: "accepted" }, lines: lines([line()]), products: [GASOLINE], trailerType: "dry_van" };

describe("stopPlacardDecision — a stop BOL read → a placard proposal or why not (W6b, D-LW7)", () => {
  it("proposes the engine's lines, as the calculator would build them, for an accepted read", () => {
    const d = stopPlacardDecision(base);
    expect(d.kind).toBe("propose");
    if (d.kind !== "propose") return;
    expect(d.equipmentType).toBe("van");
    expect(d.engineLines).toHaveLength(1);
    expect(d.engineLines[0]).toMatchObject({ hmtRef: GASOLINE.hmtRef, packageCount: 4, grossWeightLb: 1800, isLimitedQuantity: false });
  });

  it("never proposes from a read the verdict did not accept — retake and needs-person pass through", () => {
    expect(stopPlacardDecision({ ...base, verdict: { kind: "retake", pages: [2], reason: "pages_missing" } }))
      .toEqual({ kind: "not_proposed", why: { kind: "retake", pages: [2], reason: "pages_missing" } });
    expect(stopPlacardDecision({ ...base, verdict: { kind: "needs_person", reasons: ["tie_out_disagrees"] } }))
      .toEqual({ kind: "not_proposed", why: { kind: "needs_person", reasons: ["tie_out_disagrees"] } });
  });

  it("says no hazmat only for an accepted read with no hazmat line", () => {
    expect(stopPlacardDecision({ ...base, lines: lines([]) })).toEqual({ kind: "no_hazmat" });
    expect(stopPlacardDecision({ ...base, lines: lines([]), verdict: { kind: "needs_person", reasons: ["not_read"] } }).kind).toBe("not_proposed");
  });

  it("refuses rather than drops a line whose product is not in the dataset — a missing line under-placards", () => {
    const d = stopPlacardDecision({ ...base, lines: lines([line(), line({ index: 1, product: null })]) });
    expect(d).toEqual({ kind: "not_proposed", why: { kind: "line_without_product", lines: [1] } });
    expect(stopPlacardDecision({ ...base, products: [] })).toEqual({ kind: "not_proposed", why: { kind: "line_without_product", lines: [0] } });
  });

  it("leaves pass-B-only lines and the combustible election to a person", () => {
    expect(stopPlacardDecision({ ...base, lines: lines([line({ onlyPassB: true })]) }).kind).toBe("not_proposed");
    expect(stopPlacardDecision({ ...base, lines: lines([line({ product: { hmtRef: GASOLINE.hmtRef, via: "passB_only" } })]) }))
      .toEqual({ kind: "not_proposed", why: { kind: "line_only_pass_b", lines: [0] } });
    expect(stopPlacardDecision({ ...base, lines: lines([line({ saysCombustible: true })]) }))
      .toEqual({ kind: "not_proposed", why: { kind: "combustible_election", lines: [0] } });
  });
});

describe("readLineForm — the form half of the office prefill, shared with the proposal", () => {
  it("fills product, package type, count and weight; LQ only when both readers read it", () => {
    const { form, notes } = readLineForm(line({ limitedQuantity: { passA: true, passB: false, declared: false } }), GASOLINE, "van");
    expect(form).toMatchObject({ product: GASOLINE, packageType: "drum", packageCount: "4", grossWeightValue: "1800", grossWeightUnit: "lb", isLimitedQuantity: false });
    expect(notes).toEqual([]);
  });

  it("never sets a count on a tank, and notes what a person must decide", () => {
    const { form, notes } = readLineForm(line({ packageType: "bulk_cargo", packageCount: 1, saysCombustible: true, onlyPassB: true }), GASOLINE, "tanker");
    expect(form.packageCount).toBe("");
    expect(notes).toHaveLength(2);
  });
});
