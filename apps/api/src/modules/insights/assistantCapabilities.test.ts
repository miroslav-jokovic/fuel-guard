import { describe, expect, it, vi } from "vitest";
import { ASSISTANT_PAGELESS_CAPABILITIES, ASSISTANT_TOOL_NAMES, ASSISTANT_TOOL_PAGE } from "@silvicom/shared";
import { z } from "zod";
import { assistantCapability, capabilityTool, runCapability } from "../../lib/assistantCapability.js";
import { ASSISTANT_CAPABILITIES, assistantCapabilityFor } from "./assistantCapabilities.js";
import { LEGACY_TOOLS } from "./askTools.js";

/**
 * AIN-1 (D-AIN3, D-AIN4): the assistant's page-backed reads are their modules' capabilities, schemas
 * derived from Zod, arguments parsed before the read runs — and the hand-written list can only shrink.
 */
describe("assistant capabilities", () => {
  it("derives exactly the wire schema the hand-written definition sent", async () => {
    // Recorded at AIN-1 from the derived schemas after they were compared, tool by tool, with the hand
    // literals they replaced (equal for all 12). A change here changes what the model is shown: it is
    // re-recorded on purpose (`vitest -u`), and the eval is re-run on the owner's go (F21 §6).
    const wire = ASSISTANT_CAPABILITIES.map(capabilityTool);
    await expect(JSON.stringify(wire, null, 2) + "\n").toMatchFileSnapshot("./__snapshots__/assistantCapabilityWire.json");
    for (const t of wire) expect(JSON.stringify(t.input_schema)).not.toMatch(/9007199254740991|\$schema/);
  });

  it("every capability's figure is a page's, except the general data tool, and every legacy tool's is not", () => {
    for (const c of ASSISTANT_CAPABILITIES) {
      if (ASSISTANT_PAGELESS_CAPABILITIES.includes(c.name)) expect(ASSISTANT_TOOL_PAGE[c.name], c.name).toBeNull();
      else expect(ASSISTANT_TOOL_PAGE[c.name], c.name).not.toBeNull();
    }
    // The exception list names only the general data tool; widening it is an owner ruling, not a test edit.
    expect(ASSISTANT_PAGELESS_CAPABILITIES).toEqual(["query_data"]);
    for (const t of LEGACY_TOOLS) expect(ASSISTANT_TOOL_PAGE[t.name as keyof typeof ASSISTANT_TOOL_PAGE], t.name).toBeNull();
  });

  it("the legacy list only shrinks", () => {
    // AIN-2 removes a name here when its tool moves onto a page's read (or retires). Never add one: a new
    // tool is a capability in its own module.
    expect(LEGACY_TOOLS.map((t) => t.name).sort()).toEqual([
      "count_signal", "driver_performance", "fleet_roster", "fuel_ranking", "odometer_accuracy",
    ]);
  });

  it("each tool name is declared once, and legacy + capabilities + open_view + find_documents are the whole contract", () => {
    // `find_documents` runs with the caller (each paper checked as the download route checks it), so it is
    // a definition beside its read (`evidence/assistantFindDocuments.ts`), not a capability.
    const names = [...LEGACY_TOOLS.map((t) => t.name), ...ASSISTANT_CAPABILITIES.map((c) => c.name), "open_view", "find_documents"];
    expect(new Set(names).size).toBe(names.length);
    expect([...names].sort()).toEqual([...ASSISTANT_TOOL_NAMES].sort());
    for (const c of ASSISTANT_CAPABILITIES) expect(assistantCapabilityFor(c.name)).toBe(c);
    expect(assistantCapabilityFor("fuel_ranking")).toBeUndefined();
  });

  it("parses the model's arguments before the read: a wrong one is refused in words, unknown keys are dropped", async () => {
    const run = vi.fn(async () => ({ ok: true }));
    const cap = assistantCapability({
      name: "annual_inspections_due",
      description: "d",
      input: z.object({ kind: z.enum(["truck", "trailer"]).optional(), limit: z.number().int().optional() }),
      run,
    });
    await expect(runCapability(cap, {} as never, "org-1", { kind: "boat" })).rejects.toThrow(/Invalid arguments for annual_inspections_due: kind:/);
    await expect(runCapability(cap, {} as never, "org-1", { limit: 2.5 })).rejects.toThrow(/limit:/);
    expect(run).not.toHaveBeenCalled();
    await expect(runCapability(cap, {} as never, "org-1", { kind: "truck", sql: "drop table" })).resolves.toEqual({ ok: true });
    expect(run).toHaveBeenCalledWith({}, "org-1", { kind: "truck" });
    await runCapability(cap, {} as never, "org-1", undefined);
    expect(run).toHaveBeenLastCalledWith({}, "org-1", {});
  });

  it("the real capabilities accept the arguments the page-backed reads were called with", async () => {
    // A sample of what the model sends today, per capability: none may be refused by the new parsing.
    const ok: Record<string, unknown> = {
      fuel_report: { units: ["748"], period: "last_month", by: "truck" },
      ifta_report: { year: 2026, quarter: 3, jurisdictions: ["TX"] },
      card_holds: { status: "Fraud" },
      idle_report: { period: "this_month", by: "week" },
      fleet_now: { state: "moving", limit: 10 },
      loads_by_truck: { from: "2026-10-01", to: "2026-10-31", units: ["718"] },
      driver_file_expirations: { state: "expired", drivers: ["Ana"] },
      annual_inspections_due: { kind: "trailer" },
      recruiting_counts: { waiting_on: "us" },
      maintenance_cost: { units: ["748"], days: 90, period: "last_n_days" },
      finance_report: { period: "last_quarter", by: "contractor" },
      income_statement: { compare: "ytd", detail: "lines" },
      fleet_overview: { period: "this_month" },
      query_data: { dataset: "fuel_fills", period: "last_n_days", days: 90, group_by: ["driver"], measures: [{ as: "n", fn: "count" }] },
    };
    for (const c of ASSISTANT_CAPABILITIES) expect(c.input.safeParse(ok[c.name]).success, c.name).toBe(true);
    expect(assistantCapabilityFor("maintenance_cost")!.input.safeParse({}).success).toBe(false);
  });
});
