import { describe, expect, it } from "vitest";
import { REPAIRS_DEFECT_WORDS_MAX, REPAIRS_FACTS_BUDGET_BYTES, REPAIRS_POLICY, REPAIRS_WARNING_KINDS, signalOfWarning, type RepairsWarning } from "./repairsSignals.js";

const warning = (over: Partial<RepairsWarning> = {}): RepairsWarning => ({
  id: "00000000-0000-4000-8000-000000000001",
  kind: "lamp_stop",
  subjectKind: "truck",
  vehicleSamsaraId: "281474976710001",
  trailerSamsaraId: null,
  happenedAt: "2026-12-07T15:00:00.000Z",
  stillActive: true,
  detail: {},
  ...over,
});
const code = (spn: number, over: Record<string, unknown> = {}) => ({
  module: 0, moduleName: "Engine #1", spn, fmi: 31, description: null, fmiDescription: "Condition Exists",
  makerSpecific: true, occurrences: 1, ...over,
});

describe("repairs detectors — which warnings are a signal (RW-R1b, D-RW15)", () => {
  it("writes as policy:repairs", () => {
    expect(REPAIRS_POLICY).toBe("policy:repairs");
  });

  it("reads the stop lamp and open DVIRs, and nothing else", () => {
    expect([...REPAIRS_WARNING_KINDS].sort()).toEqual(["dvir_open", "lamp_stop"]);
    expect(signalOfWarning(warning({ kind: "lamp_amber" }))).toBeNull();
    expect(signalOfWarning(warning({ kind: "atis" }))).toBeNull();
  });

  it("a stop lamp opens from stop_lamp, keyed on the warning row, with its codes as data", () => {
    const s = signalOfWarning(warning({ detail: { codes: [code(520192), code(3226, { makerSpecific: false, description: "Aftertreatment 1 Outlet NOx" })] } }));
    expect(s).toEqual({
      unitKind: "truck",
      unitSamsaraId: "281474976710001",
      openedFrom: "stop_lamp",
      source: { kind: "samsara_warning", id: "00000000-0000-4000-8000-000000000001" },
      at: "2026-12-07T15:00:00.000Z",
      facts: {
        codes: [
          { module: 0, moduleName: "Engine #1", spn: 520192, fmi: 31, description: null, fmiDescription: "Condition Exists", makerSpecific: true },
          { module: 0, moduleName: "Engine #1", spn: 3226, fmi: 31, description: "Aftertreatment 1 Outlet NOx", fmiDescription: "Condition Exists", makerSpecific: false },
        ],
      },
    });
  });

  it("⚠ a maker-specific code keeps Samsara's flag and no invented description", () => {
    const s = signalOfWarning(warning({ detail: { codes: [code(520192)] } }));
    expect(s?.facts.codes?.[0]).toMatchObject({ makerSpecific: true, description: null });
  });

  it("a lamp with no codes, or with codes that are not codes, opens with no code facts", () => {
    expect(signalOfWarning(warning())?.facts).toEqual({});
    expect(signalOfWarning(warning({ detail: { codes: [{ spn: "x" }, null] } }))?.facts).toEqual({});
  });

  it("⚠ many codes are cut to the budget and the rest counted — the event never exceeds 0681's 4 KB", () => {
    const many = Array.from({ length: 200 }, (_, i) => code(520000 + i, { fmiDescription: "x".repeat(40) }));
    const s = signalOfWarning(warning({ detail: { codes: many } }))!;
    const bytes = JSON.stringify(s.facts).length;
    expect(bytes).toBeLessThanOrEqual(REPAIRS_FACTS_BUDGET_BYTES);
    expect(s.facts.codes!.length + s.facts.codesOmitted!).toBe(200);
    expect(s.facts.codesOmitted).toBeGreaterThan(0);
  });

  it("a DVIR defect keeps the driver's words, cut to REPAIRS_DEFECT_WORDS_MAX; a lamp never carries a defect", () => {
    expect(signalOfWarning(warning({ kind: "dvir_open", label: "  air leak at left rear brake chamber " }))?.facts).toEqual({ defect: "air leak at left rear brake chamber" });
    expect(signalOfWarning(warning({ kind: "dvir_open", label: "x".repeat(REPAIRS_DEFECT_WORDS_MAX + 50) }))?.facts.defect).toHaveLength(REPAIRS_DEFECT_WORDS_MAX);
    expect(signalOfWarning(warning({ kind: "dvir_open", label: "   " }))?.facts).toEqual({});
    expect(signalOfWarning(warning({ label: "Stop lamp" }))?.facts).not.toHaveProperty("defect");
  });

  it("a truck DVIR defect opens from dvir on the truck; a trailer defect on the trailer", () => {
    expect(signalOfWarning(warning({ kind: "dvir_open", detail: { dvirId: "d1" } }))).toMatchObject({ unitKind: "truck", unitSamsaraId: "281474976710001", openedFrom: "dvir", facts: {} });
    expect(signalOfWarning(warning({ kind: "dvir_open", subjectKind: "trailer", trailerSamsaraId: "T-SAM-9" }))).toMatchObject({ unitKind: "trailer", unitSamsaraId: "T-SAM-9", openedFrom: "dvir" });
  });

  it("an ended warning, a driver's warning, or a unit with no Samsara id is no signal", () => {
    expect(signalOfWarning(warning({ stillActive: false }))).toBeNull();
    expect(signalOfWarning(warning({ kind: "dvir_open", subjectKind: "driver" }))).toBeNull();
    expect(signalOfWarning(warning({ vehicleSamsaraId: null }))).toBeNull();
    expect(signalOfWarning(warning({ kind: "dvir_open", subjectKind: "trailer", trailerSamsaraId: null }))).toBeNull();
  });
});

describe("isDriverBreakdownText / driverReplySignal (D-RW83 slice 2)", () => {
  it("only a text whose FIRST word is BREAKDOWN, any case or punctuation; a mention is not a report", async () => {
    const { isDriverBreakdownText } = await import("./repairsSignals.js");
    for (const t of ["BREAKDOWN", "breakdown", "Breakdown! truck wont start", "  breakdown, I-80 mm 112"]) expect(isDriverBreakdownText(t)).toBe(true);
    for (const t of ["my truck broke down", "had a breakdown yesterday", "breakdowns", "broke down", "", null]) expect(isDriverBreakdownText(t)).toBe(false);
  });

  it("the signal is our ledger key, when, and the channel — never words", async () => {
    const { driverReplySignal } = await import("./repairsSignals.js");
    expect(driverReplySignal("comm-1", "2026-12-11T15:30:00.000Z", "sms")).toEqual({
      source_kind: "communication", source_id: "comm-1", at: "2026-12-11T15:30:00.000Z", facts: { channel: "sms" },
    });
  });
});
