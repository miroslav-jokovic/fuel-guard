import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSupabaseRecorder } from "../../testing/supabaseRecorder.js";

/**
 * The assistant loop (F21 R1/R2): its trace for the `ai.ask` audit row and the usage ledger, the request it
 * sends (Haiku 5.5, medium effort, a cached prefix that today's date sits after), and how every stop ends.
 */
const create = vi.fn();
/**
 * The loop streams each round (Step 2d). The fake keeps `create` as the one source of each round's
 * Message, so every test below still writes `create.mockResolvedValueOnce(msg(...))`; `stream` hands
 * that Message to `finalMessage`, and plays its text blocks to an `on("text")` listener first.
 */
function stream(params: unknown) {
  const listeners: Array<(delta: string) => void> = [];
  const s = {
    on: (event: string, fn: (delta: string) => void) => (event === "text" && listeners.push(fn), s),
    finalMessage: async () => {
      const m = (await create(params)) as { content: Array<{ type: string; text?: string }> };
      for (const b of m.content) if (b.type === "text") for (const fn of listeners) fn(b.text ?? "");
      return m;
    },
  };
  return s;
}
vi.mock("../../lib/anthropic.js", () => ({ anthropicClient: () => ({ messages: { create, stream } }) }));
const assistantFuelReport = vi.fn();
vi.mock("../fuel-spend/index.js", () => ({
  assistantFuelReport: (...a: unknown[]) => assistantFuelReport(...a),
  getFleetMpg: vi.fn(),
  getFleetMpgSeries: vi.fn(),
  MAX_REPORT_UNITS: 25,
  REPORT_PERIODS: ["last_month"],
}));
vi.mock("../fuel/index.js", () => ({ FUEL_EVENT_DROP: "drop" }));
// AIN-1: the page-backed reads are module capabilities now. The loop's tests need only one, `fuel_report`,
// wired to the mock above with a pass-through schema; the real capabilities' schemas and parsing are
// `assistantCapabilities.test.ts`'s.
const passthrough = await vi.hoisted(async () => (await import("zod")).z.object({}).passthrough());
vi.mock("./assistantCapabilities.js", () => {
  const fuel = { name: "fuel_report", description: "Fuel costs.", input: passthrough, run: (...a: unknown[]) => assistantFuelReport(...a) };
  return { ASSISTANT_CAPABILITIES: [fuel], assistantCapabilityFor: (n: string) => (n === "fuel_report" ? fuel : undefined) };
});
// D-AIN13: `query_data` is built per caller from their datasets; the mock records which it was built for
// and what it ran, so the loop's half (offer the caller's own, run the caller's own) is pinned here and the
// datasets' reads and refusals are `assistantQueryData.test.ts`'s.
const queryDataRun = vi.fn();
vi.mock("./assistantQueryData.js", () => ({
  queryDataCapabilityFor: (datasets: string[]) => ({
    name: "query_data",
    description: `Datasets: ${datasets.join(", ")}`,
    input: passthrough,
    run: (_a: unknown, _o: unknown, input: unknown) => queryDataRun(datasets, input),
  }),
}));
vi.mock("../idle/index.js", () => ({ assistantIdleReport: vi.fn() }));
vi.mock("../recruiting/index.js", () => ({ assistantRecruiting: vi.fn(), RECRUITING_WAITING: ["us", "them"] }));
vi.mock("../efs/index.js", () => ({ assistantCardHolds: vi.fn(), CARD_HOLD_STATUSES: ["Hold", "Fraud"] }));
const findDocuments = vi.fn();
vi.mock("../evidence/index.js", () => ({
  assistantDriverFiles: vi.fn(),
  DRIVER_FILE_STATES: ["expired", "expiring", "missing"],
  findDocumentsTool: { name: "find_documents", description: "Papers.", input_schema: { type: "object", properties: {} } },
  assistantFindDocuments: (...a: unknown[]) => findDocuments(...a),
}));
vi.mock("../maintenance/index.js", () => ({ assistantAnnualDue: vi.fn(), ANNUAL_DUE_KINDS: ["truck", "trailer"] }));
vi.mock("../ifta/index.js", () => ({ assistantIftaReport: vi.fn(), IFTA_QUARTER_PERIODS: ["this_quarter", "last_quarter"] }));
vi.mock("../fleetpal/index.js", () => ({ assistantMaintenanceCost: vi.fn(), MAX_MAINTENANCE_UNITS: 10 }));
vi.mock("../livemap/index.js", () => ({ assistantFleetNow: vi.fn(), FLEET_NOW_STATES: ["moving"], MAX_FLEET_NOW_TRUCKS: 25 }));
vi.mock("../loads/index.js", () => ({ assistantLoadsByTruck: vi.fn(), MAX_LOADS_TRUCKS: 25, MAX_LOADS_UNITS: 25 }));
vi.mock("../financial/index.js", () => ({
  assistantFinanceReport: vi.fn(),
  assistantIncomeStatement: vi.fn(),
  FINANCE_PERIODS: ["last_month"],
  MAX_FINANCE_TRUCKS: 25,
}));

const { askData } = await import("./askData.js");
const { ASSISTANT_TOOL_NAMES } = await import("@silvicom/shared");
const ALL = ASSISTANT_TOOL_NAMES;
const env = {} as never;
const LATE_OCT_31_CENTRAL = new Date("2026-11-01T03:00:00Z");
const usage = (o: Partial<Record<string, number>> = {}) => ({ input_tokens: 400, output_tokens: 100, cache_read_input_tokens: 3000, cache_creation_input_tokens: 0, ...o });
const msg = (content: unknown[], stop_reason = "end_turn", u = usage()) => ({ content, stop_reason, usage: u });
const rec = () => createSupabaseRecorder({ tables: { organizations: [{ operating_hours: { tz: "America/Chicago" } }] } });

beforeEach(() => {
  create.mockReset();
  assistantFuelReport.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("askData", () => {
  it("replays the conversation as alternating text turns before the question, and tells the model to re-read figures (R3a)", async () => {
    create.mockResolvedValueOnce(msg([{ type: "text", text: "In September, 6.1." }]));
    const history = [{ question: "mpg on 748 last month", answer: "Unit 748 ran 6.4 MPG in October." }];
    await askData(rec().client, env, "org-1", "and the month before?", ALL, LATE_OCT_31_CENTRAL, history);
    const req = create.mock.calls[0]![0];
    expect(req.messages).toEqual([
      { role: "user", content: "mpg on 748 last month" },
      { role: "assistant", content: "Unit 748 ran 6.4 MPG in October." },
      { role: "user", content: "and the month before?" },
    ]);
    expect(req.system[0].text).toMatch(/call a tool\s+again for every figure you state/);
  });

  it("records the API's own tool search, its pattern and the tools it returned, which the request never declared (§6 2026-11-11)", async () => {
    create.mockResolvedValueOnce(msg([
      { type: "server_tool_use", id: "srv1", name: "tool_search_tool_regex", input: { pattern: "fill|fuel|flag" } },
      { type: "tool_search_tool_result", tool_use_id: "srv1", content: { type: "tool_search_tool_search_result", tool_references: [{ type: "tool_reference", tool_name: "card_holds" }, { type: "tool_reference", tool_name: "count_signal" }] } },
      { type: "text", text: "No tool can answer that." },
    ]));
    const out = await askData(rec().client, env, "org-1", "which drivers have the most flagged fills?", ALL, LATE_OCT_31_CENTRAL);
    expect(out.searches).toEqual([{ input: { pattern: "fill|fuel|flag" }, found: ["card_holds", "count_signal"] }]);
    // A search is not one of OUR tools: it is never listed as a tool the answer called.
    expect(out.tools).toEqual([]);
  });

  it("without a conversation the question is the only message, as before R3a", async () => {
    create.mockResolvedValueOnce(msg([{ type: "text", text: "ok" }]));
    await askData(rec().client, env, "org-1", "mpg on 748", ALL, LATE_OCT_31_CENTRAL);
    expect(create.mock.calls[0]![0].messages).toEqual([{ role: "user", content: "mpg on 748" }]);
  });

  it("routes fuel_report to the Fuel Costs report and records each tool, its input, its failure and what every round spent", async () => {
    create
      .mockResolvedValueOnce(msg([{ type: "thinking", thinking: "", signature: "s" }, { type: "tool_use", id: "t1", name: "fuel_report", input: { units: ["748"], period: "last_month" } }], "tool_use", usage({ cache_read_input_tokens: 0, cache_creation_input_tokens: 3000 })))
      .mockResolvedValueOnce(msg([{ type: "tool_use", id: "t2", name: "fuel_report", input: { units: ["751"] } }], "tool_use"))
      .mockResolvedValueOnce(msg([{ type: "thinking", thinking: "", signature: "s2" }, { type: "text", text: "Unit 748 ran 6.4 MPG in October." }]));
    assistantFuelReport.mockResolvedValueOnce({ total: { mpg: 6.4 } }).mockRejectedValueOnce(new Error("statement timeout"));

    const out = await askData(rec().client, env, "org-1", "mpg on 748 last month", ALL, LATE_OCT_31_CENTRAL);

    expect(out.answer).toBe("Unit 748 ran 6.4 MPG in October.");
    expect(out.outcome).toBe("answered");
    expect(out.tools).toEqual([
      // AIN-0: each call carries its own run time, failed or not.
      { name: "fuel_report", input: { units: ["748"], period: "last_month" }, ms: expect.any(Number) },
      { name: "fuel_report", input: { units: ["751"] }, ms: expect.any(Number), error: "statement timeout" },
    ]);
    expect(out.usage).toMatchObject({ model: "claude-haiku-5-5", rounds: 3, inputTokens: 1200, cacheReadTokens: 6000, cacheWriteTokens: 3000, outputTokens: 300 });
    // 1,200 in × 0.1 + 6,000 read × 0.01 + 3,000 write × 0.125 + 300 out × 0.5 µ$
    expect(out.usage.costMicroUsd).toBeCloseTo(120 + 60 + 375 + 150, 6);
    expect(assistantFuelReport.mock.calls[0]!.slice(1)).toEqual(["org-1", { units: ["748"], period: "last_month" }]);
    // The failed tool goes back to the model marked as an error, not as data.
    const secondRound = create.mock.calls[2]![0].messages.at(-1).content;
    expect(secondRound[0]).toMatchObject({ tool_use_id: "t2", is_error: true });
  });

  // F21 R4b, D-AI8: the link holds vehicle ids the model must never see. It is lifted off the result
  // before the result is sent back, kept on the trace for the route, and a failed call gives none.
  it("lifts each tool's page link off its result before the model sees it, and returns the links in call order (R4b)", async () => {
    create
      .mockResolvedValueOnce(msg([{ type: "tool_use", id: "t1", name: "fuel_report", input: { units: ["748"] } }], "tool_use"))
      .mockResolvedValueOnce(msg([{ type: "tool_use", id: "t2", name: "fuel_report", input: { units: ["751"] } }], "tool_use"))
      .mockResolvedValueOnce(msg([{ type: "text", text: "6.4" }]));
    const link = { surfaceKey: "fuel.spend", query: { from: "2026-10-01", to: "2026-10-31", trucks: "v748-uuid" } };
    assistantFuelReport.mockResolvedValueOnce({ total: { mpg: 6.4 }, link }).mockRejectedValueOnce(new Error("statement timeout"));

    const out = await askData(rec().client, env, "org-1", "mpg on 748", ALL, LATE_OCT_31_CENTRAL);

    expect(out.links).toEqual([link]);
    const sent = create.mock.calls.at(-1)![0].messages.flatMap((m: { content: unknown }) => (Array.isArray(m.content) ? m.content : []));
    const toModel = sent.find((b: { tool_use_id?: string }) => b.tool_use_id === "t1");
    expect(JSON.parse(toModel.content)).toEqual({ total: { mpg: 6.4 } });
    expect(JSON.stringify(create.mock.calls.map((c) => c[0].messages))).not.toContain("v748-uuid");
  });

  it("drops a link that points anywhere but the tool's own page", async () => {
    create
      .mockResolvedValueOnce(msg([{ type: "tool_use", id: "t1", name: "fuel_report", input: {} }], "tool_use"))
      .mockResolvedValueOnce(msg([{ type: "text", text: "ok" }]));
    assistantFuelReport.mockResolvedValueOnce({ total: {}, link: { surfaceKey: "admin.settings.users", query: {} } });
    const out = await askData(rec().client, env, "org-1", "q", ALL, LATE_OCT_31_CENTRAL);
    expect(out.links).toEqual([]);
    expect(JSON.parse(create.mock.calls[1]![0].messages.at(-1).content[0].content)).toEqual({ total: {} });
  });

  it("asks Haiku 5.5 at medium effort with the tools and fixed prompt cached, and today's date after the breakpoint", async () => {
    create.mockResolvedValueOnce(msg([{ type: "text", text: "ok" }]));
    await askData(rec().client, env, "org-1", "q", ALL, LATE_OCT_31_CENTRAL);
    const req = create.mock.calls[0]![0];
    expect(req).toMatchObject({ model: "claude-haiku-5-5", max_tokens: 8000, output_config: { effort: "medium" }, cache_control: { type: "ephemeral" } });
    expect(req.system[0].cache_control).toEqual({ type: "ephemeral" });
    expect(req.system[0].text).not.toMatch(/Today is/);
    // 22:00 Central on 10/31 is still 10/31 for the carrier, though UTC has moved to 11/01.
    expect(req.system[1]).toEqual({ type: "text", text: "Today is 2026-10-31 (YYYY-MM-DD) in the carrier's timezone, America/Chicago." });
    expect(req.tools.map((t: { name: string }) => t.name)).toContain("fuel_report");
  });

  it("ends a refusal and a cut-off answer as what they are, never as an answer", async () => {
    create.mockResolvedValueOnce(msg([], "refusal"));
    expect(await askData(rec().client, env, "org-1", "q", ALL)).toMatchObject({ outcome: "refusal", answer: "I can't help with that question." });
    create.mockResolvedValueOnce(msg([{ type: "text", text: "| Unit | MPG |" }], "max_tokens"));
    const cut = await askData(rec().client, env, "org-1", "q", ALL);
    expect(cut.outcome).toBe("max_tokens");
    expect(cut.answer).toMatch(/^\| Unit \| MPG \|\n\n\(The answer was too long and was cut off/);
  });

  it("a model failure ends as `error` and keeps what the earlier rounds spent", async () => {
    create.mockResolvedValueOnce(msg([{ type: "tool_use", id: "t1", name: "fleet_roster", input: {} }], "tool_use")).mockRejectedValueOnce(new Error("overloaded"));
    const out = await askData(createSupabaseRecorder({ tables: { organizations: [], vehicles: { count: 3 }, drivers: { count: 2 }, trailers: { count: 1 } } }).client, env, "org-1", "q", ALL);
    expect(out).toMatchObject({ outcome: "error", usage: { rounds: 1, inputTokens: 400, outputTokens: 100 } });
  });

  it("shows the model only the caller's tools, refuses a call outside them, and strips never-shown fields (R5)", async () => {
    create
      .mockResolvedValueOnce(msg([{ type: "tool_use", id: "t1", name: "fleet_roster", input: {} }, { type: "tool_use", id: "t2", name: "fuel_report", input: {} }], "tool_use"))
      .mockResolvedValueOnce(msg([{ type: "text", text: "done" }]));
    assistantFuelReport.mockResolvedValueOnce({ total: { mpg: 6.4 }, driver: { name: "Ana", ssn: "123-45-6789", card_number: "7083001234567890" } });
    const out = await askData(rec().client, env, "org-1", "q", ["fuel_report"]);
    expect(create.mock.calls[0]![0].tools.map((t: { name: string }) => t.name)).toEqual(["fuel_report"]);
    expect(out.tools).toEqual([
      { name: "fleet_roster", input: {}, ms: expect.any(Number), error: "That tool is not available with this person's access." },
      { name: "fuel_report", input: {}, ms: expect.any(Number) },
    ]);
    const results = create.mock.calls[1]![0].messages.at(-1).content;
    expect(results[0]).toMatchObject({ tool_use_id: "t1", is_error: true });
    expect(JSON.parse(results[1].content)).toEqual({ total: { mpg: 6.4 }, driver: { name: "Ana" } });
  });

  it("stops at six rounds as `step_limit`", async () => {
    create.mockResolvedValue(msg([{ type: "tool_use", id: "t", name: "fleet_roster", input: {} }], "tool_use"));
    const out = await askData(createSupabaseRecorder({ tables: { organizations: [] } }).client, env, "org-1", "q", ALL);
    expect(out).toMatchObject({ outcome: "step_limit", usage: { rounds: 6 } });
  });

  it("tells the model the page the person is on, offers open_view with their pages, and marks its link to navigate, ids off the model's text (Step 5)", async () => {
    create
      .mockResolvedValueOnce(msg([{ type: "tool_use", id: "t1", name: "open_view", input: { view: "fuel_problems", filters: { states: ["open"], units: ["718"] } } }], "tool_use"))
      .mockResolvedValueOnce(msg([{ type: "text", text: "Opened the open fuel problems for 718." }]));
    const r = createSupabaseRecorder({ tables: { organizations: [{ operating_hours: { tz: "America/Chicago" } }], vehicles: [{ id: "v718-uuid", unit_number: "718", org_id: "org-1" }] } });
    const out = await askData(r.client, env, "org-1", "show me the open fuel problems for 718", ALL, LATE_OCT_31_CENTRAL, [], undefined, { views: ["fuel_problems"], page: "fuel.spend" });
    const first = create.mock.calls[0]![0];
    expect(first.system.at(-1).text).toBe("The person is looking at the Fuel costs page (/fuel-spend).");
    expect(first.tools.find((t: { name: string }) => t.name === "open_view").input_schema.properties.view.enum).toEqual(["fuel_problems"]);
    expect(out.links).toEqual([{ surfaceKey: "fuel.exceptions", query: { state: "open", trucks: "v718-uuid" }, navigate: true }]);
    expect(JSON.stringify(create.mock.calls.map((c) => c[0].messages))).not.toContain("v718-uuid");
  });

  it("offers query_data built from the caller's own datasets and runs it with exactly those (D-AIN13)", async () => {
    queryDataRun.mockReset().mockResolvedValue({ dataset: "fuel_fills", rows: [] });
    create
      .mockResolvedValueOnce(msg([{ type: "tool_use", id: "t1", name: "query_data", input: { dataset: "fuel_fills" } }], "tool_use"))
      .mockResolvedValueOnce(msg([{ type: "text", text: "None." }]));
    await askData(rec().client, env, "org-1", "q", ALL, LATE_OCT_31_CENTRAL, [], undefined, { datasets: ["fuel_fills"] });
    expect(create.mock.calls[0]![0].tools.find((t: { name: string }) => t.name === "query_data").description).toBe("Datasets: fuel_fills");
    expect(queryDataRun).toHaveBeenCalledWith(["fuel_fills"], { dataset: "fuel_fills" });
  });

  it("without datasets query_data is not offered, whatever the tool list says", async () => {
    create.mockResolvedValueOnce(msg([{ type: "text", text: "ok" }]));
    await askData(rec().client, env, "org-1", "q", ALL, LATE_OCT_31_CENTRAL, [], undefined, {});
    expect(create.mock.calls[0]![0].tools.map((t: { name: string }) => t.name)).not.toContain("query_data");
  });

  it("find_documents runs with the caller, and its papers come off as buttons before the model sees an id", async () => {
    const paper = { id: "doc-secret-id", label: "Vehicle registration", subject: "Truck 748", date: "2026-03-01" };
    findDocuments.mockReset().mockResolvedValue({ found: [{ for: "Truck 748", paper: "Vehicle registration" }], attach: [paper] });
    create
      .mockResolvedValueOnce(msg([{ type: "tool_use", id: "t1", name: "find_documents", input: { subject: "truck", names: ["748"] } }], "tool_use"))
      .mockResolvedValueOnce(msg([{ type: "text", text: "Here is 748's registration." }]));
    const caller = { role: "dispatcher", claim: null, grants: {} };
    const out = await askData(rec().client, env, "org-1", "748 registration", ALL, LATE_OCT_31_CENTRAL, [], undefined, { caller: caller as never });
    expect(findDocuments).toHaveBeenCalledWith(expect.anything(), "org-1", { subject: "truck", names: ["748"] }, caller);
    expect(out.documents).toEqual([paper]);
    expect(JSON.stringify(create.mock.calls.map((c) => c[0].messages))).not.toContain("doc-secret-id");
  });

  it("an unknown page is not described to the model, and without pages open_view is not offered", async () => {
    create.mockResolvedValueOnce(msg([{ type: "text", text: "ok" }]));
    await askData(rec().client, env, "org-1", "q", ALL, LATE_OCT_31_CENTRAL, [], undefined, { views: [], page: "nowhere" });
    const req = create.mock.calls[0]![0];
    expect(req.system).toHaveLength(2);
    expect(req.tools.map((t: { name: string }) => t.name)).not.toContain("open_view");
  });
});
