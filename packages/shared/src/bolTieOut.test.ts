import { describe, expect, it } from "vitest";
import type { FieldEvidence } from "./fieldEvidenceContract.js";
import { bolTieOut, type TieOutOrder } from "./bolTieOut.js";

function ev(path: string, a: unknown, b: unknown = a): FieldEvidence {
  return {
    path, value: a as never, status: "check", ruleVersion: "t",
    sources: [{ reader: "passA", page: 1, bbox: null, value: a as never }, { reader: "passB", page: 1, bbox: null, value: b as never }],
  };
}

const paper = [
  ev("identity.bolNumber", "0135071"),
  ev("freight.weight", 23281),
  ev("freight.netWeight", 22046),
  ev("freight.weightUnit", "lb"),
  ev("freight.pieces", 12),
  ev("parties.shipper.name", "Acme Coatings, Inc."),
];
const order: TieOutOrder = { bolNumber: "135071", pieces: 12, weightLb: 22046, shipperName: "ACME COATINGS" };

describe("bolTieOut — the McLeod tie-out (D-LW2.4, D-LW3.5)", () => {
  it("agrees when every field matches; McLeod's weight may be the paper's net or its gross", () => {
    expect(bolTieOut(paper, order)).toEqual({
      tieOut: "agrees", checks: { bolNumber: "agrees", weight: "agrees", pieces: "agrees", shipper: "agrees" },
    });
    expect(bolTieOut(paper, { ...order, weightLb: 23300 }).tieOut).toBe("agrees"); // gross, within 1 %
  });

  it("disagrees on any field both sides carry that differs — 'did you miss a page?'", () => {
    expect(bolTieOut(paper, { ...order, weightLb: 30000 }).tieOut).toBe("disagrees");
    expect(bolTieOut(paper, { ...order, pieces: 14 }).tieOut).toBe("disagrees");
    expect(bolTieOut(paper, { ...order, bolNumber: "135072" }).tieOut).toBe("disagrees");
    expect(bolTieOut(paper, { ...order, shipperName: "Other Freight LLC" }).tieOut).toBe("disagrees");
  });

  it("is unknown without a BOL number or a weight on either side; a missing piece count or shipper does not block", () => {
    expect(bolTieOut(paper, { ...order, bolNumber: null }).tieOut).toBe("unknown");
    expect(bolTieOut(paper, { ...order, weightLb: null }).tieOut).toBe("unknown");
    expect(bolTieOut(paper, { ...order, pieces: null, shipperName: null }).tieOut).toBe("agrees");
  });

  it("compares only what both readers read the same — a split is not evidence either way", () => {
    const split = paper.map((e) => (e.path === "identity.bolNumber" ? ev(e.path, "0135071", "0136071") : e));
    expect(bolTieOut(split, order).checks.bolNumber).toBe("unknown");
    expect(bolTieOut(split, order).tieOut).toBe("unknown");
  });

  it("converts a kilogram paper before comparing", () => {
    const kg = [ev("identity.bolNumber", "135071"), ev("freight.weight", 1000), ev("freight.weightUnit", "kg")];
    expect(bolTieOut(kg, { ...order, weightLb: 2205 }).checks.weight).toBe("agrees");
    expect(bolTieOut(kg, { ...order, weightLb: 1000 }).checks.weight).toBe("disagrees");
  });
});
