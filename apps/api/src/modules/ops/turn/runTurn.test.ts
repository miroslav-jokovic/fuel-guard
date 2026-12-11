import { afterEach, describe, expect, it, vi } from "vitest";
import { definePlaybook, OPS_HARNESS_WORDS, type OpsWorkerCard } from "@silvicom/shared";
import { z } from "zod";
import { DRIVER, opsRunnerWorld, T0, type WorldFacts } from "../../../testing/opsRunnerWorld.js";
import type { TurnClient } from "../../../lib/toolTurn.js";
import { runOne } from "../runner.js";
import type { OpsSuppressionReader, OpsWorkerRuntime } from "../runtime.js";

// ORC-W1's recorder tests (OPERATIONS-ORCHESTRATOR-PLAN §8 ORC-W1 "Proven by"), on the real runner and the memory
// store, with the model scripted. Each names the decision it proves.

const PRICE = { standard: { input: 4_000_000, output: 20_000_000, cacheRead: 200_000, cacheWrite: 5_000_000 }, long: { input: 4_000_000, output: 20_000_000, cacheRead: 200_000, cacheWrite: 5_000_000 }, longPromptFrom: Number.MAX_SAFE_INTEGER };
const MSG = "samsara_message_driver";

type Block = { type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: unknown };
let seq = 0;
const use = (name: string, input: unknown = {}): Block => ({ type: "tool_use", id: `tu_${++seq}`, name, input });
const reply = (content: Block[], stop?: string) => ({
  id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content,
  stop_reason: stop ?? (content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn"),
  usage: { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0, iterations: null },
});

/** The world's playbook with a worker: two read facts, one action tool, slots {truck} and {minutes}. */
function workerWorld(script: Array<ReturnType<typeof reply> | Error>, opts: { suppression?: OpsSuppressionReader; budget?: number; noClient?: boolean; confirmLegit?: OpsWorkerRuntime<WorldFacts>["confirmLegit"] } = {}) {
  const w = opsRunnerWorld(opts.suppression ? { suppression: opts.suppression } : {});
  const base = w.runtime.contract;
  const card: OpsWorkerCard<WorldFacts> = {
    ...definePlaybook({ ...base, version: 2 }),
    goal: "The truck stops idling.", prompt: { file: "prompt.v1.md", version: 1 },
    tools: { read: ["vehicle_now"], action: ["samsara.message_driver"] },
    effort: "medium", maxToolCalls: 8, recheckMin: { min: 10, max: 30 }, legitReasons: ["sleeper_cold"],
    slots: [{ name: "truck", fromFact: "vehicle_now.unit" }, { name: "minutes", fromFact: "vehicle_now.idle_minutes" }],
    channels: ["app", "sms"],
  };
  const worker: OpsWorkerRuntime<WorldFacts> = {
    card,
    ...(opts.confirmLegit ? { confirmLegit: opts.confirmLegit } : {}),
    system: () => ({ text: "You are the idling worker. Call decide last.", version: 1 }),
    opening: () => "Truck 412 is idling.",
    readTools: [{
      def: { key: "vehicle_now", description: "The truck now.", input: z.object({}).strict() as z.ZodType<Record<string, unknown>> },
      read: (f) => ({ facts: [
        { id: "vehicle_now.engine_idling", text: `engine idling: ${f.position.idle}`, observedAt: w.now().toISOString(), source: "vehicle_now", value: f.position.idle },
        { id: "vehicle_now.unit", text: "unit: 412", observedAt: w.now().toISOString(), source: "vehicle_now", value: "412" },
        { id: "vehicle_now.idle_minutes", text: "idle minutes: 25", observedAt: w.now().toISOString(), source: "vehicle_now", value: 25 },
      ] }),
    }],
    actionTools: [{
      key: "samsara.message_driver", description: "Message the driver.", input: z.object({ text: z.string() }).strict(), messageField: "text",
      plan: (input) => ({ stepKey: "x", capability: "samsara.message_driver", request: { text: input.text }, driverId: DRIVER }),
    }],
  };
  (w.runtime as { worker?: unknown }).worker = worker;
  const create = vi.fn(async () => {
    const r = script.shift();
    if (!r) throw new Error("the script ran out");
    if (r instanceof Error) throw r;
    return r;
  });
  w.deps.turn = { client: opts.noClient ? null : ({ beta: { messages: { create } } } as unknown as TurnClient), model: "claude-opus-5-5", prices: { "claude-opus-5-5": PRICE }, ...(opts.budget !== undefined ? { dailyBudgetMicroUsd: opts.budget } : {}) };
  w.store.addRun();
  const steps = (kind?: string) => w.store.steps.filter((s) => !kind || s.kind === kind);
  /** What the model was told back for its N-th request's last user message. */
  const toldAt = (n: number) => JSON.stringify((create.mock.calls[n] as unknown as [{ messages: unknown[] }])[0].messages.at(-1));
  return { ...w, create, steps, toldAt };
}

afterEach(() => vi.restoreAllMocks());

describe("ORC-W1 — a turn reads, acts through the runner's one action path, and decides (D-ORC62, D-ORC67)", () => {
  it("each round is a turn step with its usage, each tool a tool step, the action goes through the outbox, and decide waits", async () => {
    const w = workerWorld([
      reply([use("vehicle_now")]),
      reply([use(MSG, { text: "Truck {truck} has idled {minutes} min. Please shut it off if you can." })]),
      reply([use("decide", { outcome: "waiting", minutes: 15, summary: "Messaged; recheck." })]),
    ]);
    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(w.steps("turn")).toHaveLength(3);
    expect(w.steps("turn")[0]!.ai).toMatchObject({ model: "claude-opus-5-5", inputTokens: 1000, cacheReadTokens: 2000, outputTokens: 100, costMicroUsd: 4000 + 400 + 2000 });
    expect(w.steps("tool").map((s) => s.outcome)).toEqual(["done", "done"]);
    expect(w.calls).toEqual([expect.objectContaining({ capability: "samsara.message_driver", request: { text: "Truck 412 has idled 25 min. Please shut it off if you can." } })]);
    expect(w.store.actions).toHaveLength(1);
    expect(w.steps("decide")[0]!.detail).toMatchObject({ decision: { outcome: "waiting", minutes: 15 } });
    expect(w.steps("wait")).toHaveLength(1);
  });

  it("a worker's prepare adds facts once per turn, which its tools read; a prepare that throws leaves the run's facts (ORC-I1)", async () => {
    const w = workerWorld([reply([use("vehicle_now")]), reply([use("decide", { outcome: "escalate", reason: "x", summary: "y" })])]);
    const worker = (w.runtime as unknown as { worker: OpsWorkerRuntime<WorldFacts> }).worker;
    const prepare = vi.fn(async (f: WorldFacts) => ({ ...f, position: { ...f.position, idle: "prepared" as unknown as boolean } }));
    worker.prepare = prepare;
    await runOne(w.deps, await w.claim());
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(w.toldAt(1)).toContain("engine idling: prepared");

    const v = workerWorld([reply([use("vehicle_now")]), reply([use("decide", { outcome: "escalate", reason: "x", summary: "y" })])]);
    vi.spyOn(console, "error").mockImplementation(() => {});
    (v.runtime as unknown as { worker: OpsWorkerRuntime<WorldFacts> }).worker.prepare = async () => { throw new Error("boom"); };
    expect(await runOne(v.deps, await v.claim())).toBe("held");
    expect(v.toldAt(1)).toContain("engine idling: true");
  });

  it("a plan may name its action's variant (w_<capability>_<variant>); any other key is replaced, and one action per cycle still holds", async () => {
    const w = workerWorld([
      reply([use("vehicle_now")]),
      reply([use(MSG, { text: "Truck {truck} idled {minutes} min." })]),
      reply([use(MSG, { text: "Again." })]),
      reply([use("decide", { outcome: "waiting", minutes: 15, summary: "Messaged." })]),
    ]);
    const tool = (w.runtime as unknown as { worker: OpsWorkerRuntime<WorldFacts> }).worker.actionTools[0]!;
    const plan = tool.plan.bind(tool);
    tool.plan = (i, f, r) => ({ ...plan(i, f, r), stepKey: "w_message_driver_first" });
    await runOne(w.deps, await w.claim());
    expect(w.steps("act").map((s) => s.stepKey)).toEqual(["w_message_driver_first"]);
    expect(w.steps("tool").map((s) => s.holdReason)).toEqual([null, null, "already_done"]);

    const v = workerWorld([reply([use(MSG, { text: "Hi." })]), reply([use("decide", { outcome: "waiting", minutes: 15, summary: "x" })])]);
    const vt = (v.runtime as unknown as { worker: OpsWorkerRuntime<WorldFacts> }).worker.actionTools[0]!;
    const vplan = vt.plan.bind(vt);
    vt.plan = (i, f, r) => ({ ...vplan(i, f, r), stepKey: "something_else" });
    await runOne(v.deps, await v.claim());
    expect(v.steps("act").map((s) => s.stepKey)).toEqual(["w_message_driver"]);
  });

  it("a held run never prepares: the worker's reads cost nothing where the rails hold (D-ORC68)", async () => {
    const w = workerWorld([], { suppression: async () => ({ hold: "driving" }) });
    const prepare = vi.fn(async (f: WorldFacts) => f);
    (w.runtime as unknown as { worker: OpsWorkerRuntime<WorldFacts> }).worker.prepare = prepare;
    await runOne(w.deps, await w.claim());
    expect(prepare).not.toHaveBeenCalled();
    expect(w.create).not.toHaveBeenCalled();
  });

  it("the per-turn metric line is written (D-ORC77a)", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const w = workerWorld([reply([use("decide", { outcome: "escalate", reason: "Driver unreachable", summary: "Hand to dispatch." })])]);
    await runOne(w.deps, await w.claim());
    const lines = log.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith('{"opsMetric":"turn"'));
    expect(lines).toHaveLength(1); // one JSON object per line, nothing before it, so a CloudWatch JSON filter reads it
    expect(JSON.parse(lines[0]!)).toMatchObject({ opsMetric: "turn", turns: 1, playbook: "test_playbook", rounds: 1, toolCalls: 0, inputTokens: 1000, costMicroUsd: 6400, stopReason: "tool_use", fallback: 0, modelFallback: 0, toolErrors: 0, result: "decided" });
    log.mockRestore();
  });

  it("a turn the model never saw writes its line too, as a fallback, so the fallback rate counts it (O1)", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const w = workerWorld([]);
    w.deps.turn = { ...w.deps.turn!, dailyBudgetMicroUsd: 1 };
    w.store.turnCostSince = async () => 5;
    await runOne(w.deps, await w.claim());
    const line = log.mock.calls.map((c) => String(c[0])).find((l) => l.startsWith('{"opsMetric":"turn"'));
    expect(JSON.parse(line!)).toMatchObject({ turns: 1, rounds: 0, fallback: 1, budgetUsedPct: 500, result: "failed:budget" });
    log.mockRestore();
  });
});

describe("ORC-W1 — the harness (D-ORC51): each check refuses in order and the model is told which", () => {
  it("a tool not on the card, then a figure outside a slot (D-ORC70), then already done this cycle", async () => {
    const w = workerWorld([
      reply([use("efs_card_hold", {})]),
      reply([use("vehicle_now")]),
      reply([use(MSG, { text: "You have idled 25 minutes." })]),
      reply([use(MSG, { text: "Truck {truck}: please shut the engine off." })]),
      reply([use(MSG, { text: "Truck {truck} again." })]),
      reply([use("decide", { outcome: "waiting", minutes: 15, summary: "s" })]),
    ]);
    await runOne(w.deps, await w.claim());
    expect(w.steps("tool").map((s) => [s.outcome, s.holdReason])).toEqual([["held", "tool_not_on_card"], ["done", null], ["held", "frame_failed"], ["done", null], ["held", "already_done"]]);
    expect(w.toldAt(1)).toContain(OPS_HARNESS_WORDS.tool_not_on_card);
    expect(w.toldAt(3)).toContain("A figure is in your own words");
    expect(w.toldAt(5)).toContain(OPS_HARNESS_WORDS.already_done);
    expect(w.calls).toHaveLength(1);
  });

  it("a slot whose fact was not read, and a link, fail the frame", async () => {
    const w = workerWorld([
      reply([use(MSG, { text: "Truck {truck}, please shut off." })]),
      reply([use("vehicle_now")]),
      reply([use(MSG, { text: "Truck {truck}: see silvicom.com" })]),
      reply([use("decide", { outcome: "escalate", reason: "r", summary: "s" })]),
    ]);
    await runOne(w.deps, await w.claim());
    expect(w.steps("tool").filter((s) => s.outcome === "held").map((s) => s.holdReason)).toEqual(["frame_failed", "frame_failed"]);
    expect(w.toldAt(1)).toContain("read vehicle_now first");
    expect(w.toldAt(3)).toContain("A link is in the message");
    expect(w.calls).toEqual([]);
  });

  it("a driver whose duty status is not known is refused as driving, before the frame is judged (D-ORC71)", async () => {
    const w = workerWorld([
      reply([use("vehicle_now")]),
      reply([use(MSG, { text: "Idled {minutes} minutes 25" })]),
      reply([use("decide", { outcome: "waiting", minutes: 15, summary: "s" })]),
    ], { suppression: async () => ({ hold: "duty_unknown" }) });
    // The runner's own suppression holds the code rule's plan first, so the turn is never woken (D-ORC68) …
    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(w.create).not.toHaveBeenCalled();
    // … and when suppression appears only DURING the turn, the harness refuses with the driving check, not the frame.
    let asked = 0;
    const w2 = workerWorld([
      reply([use("vehicle_now")]),
      reply([use(MSG, { text: "Idled {minutes} minutes 25" })]),
      reply([use("decide", { outcome: "waiting", minutes: 15, summary: "s" })]),
    ], { suppression: async () => (asked++ === 0 ? null : { hold: "duty_unknown" }) });
    await runOne(w2.deps, await w2.claim());
    expect(w2.steps("tool").map((s) => s.holdReason)).toEqual([null, "driving"]);
    expect(w2.toldAt(2)).toContain(OPS_HARNESS_WORDS.driving);
    expect(w2.calls).toEqual([]);
  });

  it("live clock and ELD log disagreeing DURING the turn is refused as duty_disagree, nothing sent (D-ORC118, 12-05 16:28)", async () => {
    let asked = 0;
    const w = workerWorld([
      reply([use("vehicle_now")]),
      reply([use(MSG, { text: "Truck {truck}, please shut off." })]),
      reply([use("decide", { outcome: "waiting", minutes: 15, summary: "s" })]),
    ], { suppression: async () => (asked++ === 0 ? null : { hold: "duty_disagree", detail: { live: "on_duty", eld: "off_duty" } }) });
    await runOne(w.deps, await w.claim());
    expect(w.steps("tool").map((s) => s.holdReason)).toEqual([null, "duty_disagree"]);
    expect(w.toldAt(2)).toContain(OPS_HARNESS_WORDS.duty_disagree);
    expect(w.calls).toEqual([]);
  });

  it("a switch thrown mid-turn refuses the next action as switched off", async () => {
    const w = workerWorld([
      reply([use("vehicle_now")]),
      reply([use(MSG, { text: "Truck {truck}, please shut off." })]),
      reply([use("decide", { outcome: "waiting", minutes: 15, summary: "s" })]),
    ]);
    const read = w.store.readSwitches.bind(w.store);
    let n = 0;
    w.store.readSwitches = async (o, k) => (++n >= 2 ? { ...(await read(o, k)), globalDisabled: true } : read(o, k));
    await runOne(w.deps, await w.claim());
    expect(w.steps("tool").map((s) => s.holdReason)).toEqual([null, "switched_off"]);
    expect(w.calls).toEqual([]);
  });
});

// D-ORC118, the owner's wrong fact #4 of 12-05 (anonymised): gathered 4 s after the sample, acted 2 min 5 s later.
describe("D-ORC118 — the truck's position is read again from its live-map row right before an action", () => {
  const at = (ms: number) => new Date(T0.getTime() + ms).toISOString();
  const USED = { lat: 39.1, lng: -94.6, sampledAt: at(-4_000) };
  /** The world on idling's own fact bound (30 min), so only the re-read can catch the slow turn — as on 12-05. */
  function positioned(script: Parameters<typeof workerWorld>[0], live: () => { lat: number; lng: number; sampledAt: string } | null) {
    const w = workerWorld(script);
    const rt = w.runtime as unknown as { contract: { facts: unknown }; usedPosition: () => typeof USED };
    rt.contract = { ...w.runtime.contract, facts: [{ key: "position", maxAgeMs: 30 * 60_000, source: "samsara_positions" }] };
    rt.usedPosition = () => USED;
    w.deps.position = vi.fn(async () => live());
    const impl = w.create.getMockImplementation()!;
    w.create.mockImplementation(async (...a: unknown[]) => (w.create.mock.calls.length === 2 && w.advance(125 / 60), impl(...(a as []))));
    return w;
  }
  const script = () => [reply([use("vehicle_now")]), reply([use(MSG, { text: "Truck {truck}, please shut off." })]), reply([use("decide", { outcome: "waiting", minutes: 15, summary: "s" })])];

  it("20:33:21 — the row still says 20:31:16 when the AI turn acts: held position_stale, nothing sent", async () => {
    const w = positioned(script(), () => USED);
    await runOne(w.deps, await w.claim());
    expect(w.steps("verify").at(-1)!.detail).toMatchObject({ positionNow: USED });
    expect(w.steps("tool").map((s) => s.holdReason)).toEqual([null, "position_stale"]);
    expect(w.toldAt(2)).toContain(OPS_HARNESS_WORDS.position_stale);
    expect(w.calls).toEqual([]);
  });

  it("a fresh row in the same place lets it act, and the act's tool step carries the row it was checked on", async () => {
    const w = positioned(script(), () => ({ lat: 39.1003, lng: -94.6, sampledAt: w.now().toISOString() }));
    await runOne(w.deps, await w.claim());
    const tool = w.steps("tool").at(-1)!;
    expect(tool.outcome).toBe("done");
    expect(tool.detail).toMatchObject({ positionNow: { lat: 39.1003, sampledAt: at(125_000) } });
    expect(w.calls).toHaveLength(1);
  });

  it("a fresh row 400 m away is position_changed; no row at all is position_stale", async () => {
    // Still there when gathered; 400 m on by the time the turn acts.
    let m = 0;
    const moved = positioned(script(), () => ({ lat: m++ === 0 ? 39.1 : 39.1036, lng: -94.6, sampledAt: moved.now().toISOString() }));
    await runOne(moved.deps, await moved.claim());
    expect(moved.steps("tool").map((s) => s.holdReason)).toEqual([null, "position_changed"]);
    let n = 0;
    const gone = positioned(script(), () => (n++ === 0 ? USED : null));
    await runOne(gone.deps, await gone.claim());
    expect(gone.steps("tool").map((s) => s.holdReason)).toEqual([null, "position_stale"]);
    expect([...moved.calls, ...gone.calls]).toEqual([]);
  });

  it("the code rule's path re-reads too: a row already stale at the act waits, verify held, no turn and no send", async () => {
    const w = positioned(script(), () => ({ ...USED, sampledAt: at(-130_000) }));
    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(w.steps("verify").at(-1)).toMatchObject({ outcome: "held", holdReason: "position_stale" });
    expect(w.create).not.toHaveBeenCalled();
    expect(w.calls).toEqual([]);
  });
});

describe("ORC-W1 — closing needs evidence (D-ORC69)", () => {
  it("resolved without a fact read after the last action is refused; with one it closes", async () => {
    const w = workerWorld([
      reply([use("vehicle_now")]),
      reply([use(MSG, { text: "Truck {truck}, please shut off." })]),
      reply([use("decide", { outcome: "resolved", factIds: ["vehicle_now.engine_idling"], summary: "off" })]),
      reply([use("vehicle_now")]),
      reply([use("decide", { outcome: "resolved", factIds: ["vehicle_now.engine_idling"], summary: "off" })]),
    ]);
    expect(await runOne(w.deps, await w.claim())).toBe("resolved");
    expect(w.toldAt(3)).toContain("resolved needs a fact read after your last action");
    expect(w.store.runs[0]).toMatchObject({ state: "resolved" });
  });

  it("a turn an answer woke must cite a fact OBSERVED after the run's last act, not one merely read later (ORC-W2)", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const w = workerWorld([
      reply([use("vehicle_now")]),
      reply([use(MSG, { text: "Truck {truck}, please shut off." })]),
      reply([use("decide", { outcome: "waiting", minutes: 15, summary: "texted; waiting" })]),
      // Woken 2 minutes later by the driver's reply: the truck's last sample is from before the text.
      reply([use("vehicle_now")]),
      reply([use("decide", { outcome: "resolved", factIds: ["vehicle_now.engine_idling"], summary: "off" })]),
      reply([use("decide", { outcome: "waiting", minutes: 10, summary: "driver says leaving soon; recheck" })]),
    ]);
    const run = w.store.runs[0]!;
    await runOne(w.deps, await w.claim());
    const actedAt = w.now().toISOString();
    const tool = (w.runtime as unknown as { worker: OpsWorkerRuntime<WorldFacts> }).worker.readTools[0]!;
    const read = tool.read.bind(tool);
    tool.read = (f) => ({ facts: read(f).facts.map((x) => ({ ...x, observedAt: actedAt })) }); // sampled at, not after, the text
    w.advance(2);
    w.store.answers.push({ eventId: "11111111-2222-4333-8444-555555555555", runId: run.id, kind: "replied" });
    await w.store.wakeFromEvents(new Date(w.now().getTime() - 600_000).toISOString(), [{ kind: "replied" }]);
    expect(w.calls).toHaveLength(1);
    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(w.toldAt(5)).toContain(`observed after this problem's last action (${actedAt})`);
    expect(w.steps("decide").map((s) => s.detail?.summary)).toEqual(["texted; waiting", "driver says leaving soon; recheck"]);
    log.mockRestore();
  });

  it("legit needs a reason from the card's list and facts it read; a fact it never read is refused", async () => {
    const w = workerWorld([
      reply([use("decide", { outcome: "legit", reason: "dpf_regen", factIds: ["vehicle_now.unit"], summary: "s" })]),
      reply([use("vehicle_now")]),
      reply([use("decide", { outcome: "legit", reason: "dpf_regen", factIds: ["vehicle_now.unit"], summary: "s" })]),
    ]);
    // Twice invalid = a failed turn: the fallback rule decides (D-ORC47, D-ORC54).
    await runOne(w.deps, await w.claim());
    expect(w.toldAt(1)).toContain("Cite only facts you read in this turn");
    expect(w.steps("fallback")[0]!.detail).toMatchObject({ reason: "decide_invalid" });
  });

  it("D-RW79: a legit close the worker's record does not show is refused with its words; shown, it counts", async () => {
    const asked: string[] = [];
    const refuse = async (reason: string) => (asked.push(reason), "not on the record; hand it to a person");
    const w = workerWorld([
      reply([use("vehicle_now")]),
      reply([use("decide", { outcome: "legit", reason: "sleeper_cold", factIds: ["vehicle_now.unit"], summary: "s" })]),
      reply([use("decide", { outcome: "legit", reason: "sleeper_cold", factIds: ["vehicle_now.unit"], summary: "s" })]),
    ], { confirmLegit: refuse });
    await runOne(w.deps, await w.claim());
    expect(asked).toEqual(["sleeper_cold", "sleeper_cold"]);
    expect(w.toldAt(2)).toContain("not on the record; hand it to a person");
    expect(w.steps("fallback")[0]!.detail).toMatchObject({ reason: "decide_invalid" });

    const ok = workerWorld([
      reply([use("vehicle_now")]),
      reply([use("decide", { outcome: "legit", reason: "sleeper_cold", factIds: ["vehicle_now.unit"], summary: "s" })]),
    ], { confirmLegit: async () => null });
    await runOne(ok.deps, await ok.claim());
    expect(ok.steps("fallback")).toEqual([]);
    expect(ok.steps("decide")).toHaveLength(1);
  });
});

describe("ORC-W1 — automation never depends on the AI (D-ORC54, D-ORC67, D-ORC68)", () => {
  it("budget reached → a fallback step, the code rule acts, and the model is never asked", async () => {
    const w = workerWorld([], { budget: 0 });
    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(w.create).not.toHaveBeenCalled();
    expect(w.steps("fallback")[0]!.detail).toMatchObject({ reason: "budget", acted: false });
    expect(w.calls.map((c) => c.capability)).toEqual(["samsara.message_driver"]);
  });

  it("today's turns count against the budget: the turn after the ceiling falls back", async () => {
    const w = workerWorld([reply([use("decide", { outcome: "escalate", reason: "r", summary: "s" })])], { budget: 6400 });
    await runOne(w.deps, await w.claim());
    expect(await w.store.turnCostSince(w.store.runs[0]!.org_id, "2026-12-03T06:00:00.000Z")).toBe(6400);
    w.store.addRun({ subject_id: "truck-2" });
    await runOne(w.deps, await w.claim());
    expect(w.steps("fallback").map((s) => s.detail?.reason)).toEqual(["budget"]);
  });

  it("no API key, an API error and a refusal each fall back to the code rule", async () => {
    for (const [script, reason, opts] of [[[], "no_api_key", { noClient: true }], [[new Error("529")], "api_error", {}], [[reply([{ type: "text", text: "" }], "refusal")], "refusal", {}]] as const) {
      const w = workerWorld([...script] as Array<ReturnType<typeof reply> | Error>, opts);
      expect(await runOne(w.deps, await w.claim())).toBe("waiting");
      expect(w.steps("fallback")[0]!.detail).toMatchObject({ reason });
      expect(w.calls).toHaveLength(1);
    }
  });

  it("a turn that acted and then failed waits; the code rule does not act a second time", async () => {
    const w = workerWorld([reply([use("vehicle_now")]), reply([use(MSG, { text: "Truck {truck}, please shut off." })]), new Error("timeout")]);
    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(w.calls).toHaveLength(1);
    expect(w.steps("fallback")[0]!.detail).toMatchObject({ reason: "api_error", acted: true });
  });

  it("a held run never calls the model (D-ORC68)", async () => {
    const w = workerWorld([]);
    w.facts.position.idle = false; // the gate holds `not_idle`
    expect(await runOne(w.deps, await w.claim())).toBe("held");
    w.store.addRun({ subject_id: "truck-2" });
    w.facts.position.idle = true;
    w.facts.counting = true; // "not yet"
    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(w.create).not.toHaveBeenCalled();
    expect(w.steps("turn")).toEqual([]);
  });
});

describe("ORC-W1 — Shadow and replay (D-ORC110, D-ORC4)", () => {
  it("Shadow never calls an executor, runs every check, and records what the executor's doors would have said", async () => {
    const w = workerWorld([
      reply([use("vehicle_now")]),
      reply([use(MSG, { text: "Truck {truck}, please shut off." })]),
      reply([use("decide", { outcome: "waiting", minutes: 15, summary: "s" })]),
    ]);
    w.store.switches.playbookMode = "watch";
    w.deps.executors["samsara.message_driver"]!.precheck = async () => "no_consent";
    await runOne(w.deps, await w.claim());
    expect(w.calls).toEqual([]);
    expect(w.store.actions).toEqual([]);
    expect(w.steps("act")[0]).toMatchObject({ outcome: "would_act", detail: { wouldStop: "no_consent" } });
    expect(w.toldAt(2)).toContain("Recorded, not sent");
  });

  it("Shadow records where the text would have gone when the executor says (D-ORC118), beside why it would have stopped", async () => {
    const w = workerWorld([reply([use("vehicle_now")]), reply([use(MSG, { text: "Truck {truck}, please shut off." })]), reply([use("decide", { outcome: "waiting", minutes: 15, summary: "s" })])]);
    w.store.switches.playbookMode = "watch";
    const target = { driverId: "d-1", driverName: "Amy Able", to: "+13125550100", hosVehicle: "T-12" };
    w.deps.executors["samsara.message_driver"]!.precheck = async () => ({ wouldStop: null, target });
    await runOne(w.deps, await w.claim());
    expect(w.calls).toEqual([]);
    expect(w.steps("act")[0]).toMatchObject({ outcome: "would_act", detail: { wouldStop: null, target } });
  });

  it("a driver-facing executor that cannot say is recorded unchecked in Shadow, never as fine", async () => {
    const w = workerWorld([reply([use("vehicle_now")]), reply([use(MSG, { text: "Truck {truck}, please shut off." })]), reply([use("decide", { outcome: "waiting", minutes: 15, summary: "s" })])]);
    w.store.switches.playbookMode = "watch";
    await runOne(w.deps, await w.claim());
    expect(w.steps("act")[0]!.detail).toMatchObject({ wouldStop: "unchecked" });
  });

  it("a crash mid-turn replays no action: the re-claimed turn asks the model again, and the send is found, not repeated", async () => {
    const turn = () => [reply([use("vehicle_now")]), reply([use(MSG, { text: "Truck {truck}, please shut off." })]), reply([use("decide", { outcome: "waiting", minutes: 15, summary: "s" })])];
    const w = workerWorld([...turn(), ...turn()]);
    w.store.crashOn("settleRun");
    await expect(runOne(w.deps, await w.claim())).rejects.toThrow("process died");
    w.store.expireLease(w.store.runs[0]!.id);
    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(w.calls).toHaveLength(1);
    expect(w.store.actions).toHaveLength(1);
    expect(w.steps("turn")).toHaveLength(6); // both wakes are on the record, each under its own claim
  });

  // Audit 2026-12-04 should-fix: "#3008 undercounts spend when a turn crashes after the model call — record spend
  // straight after the call". `runToolTurn` hands each round to `onRound` before any tool runs, and `onRound` writes the
  // `turn` step that carries the round's cost (0715 `ops_record_turn`), so a death anywhere after the answer arrives
  // finds the money already counted — and the re-claim's new answers are counted again, because they were paid again.
  it("a process that dies right after the model answered has already counted that round's spend, and the re-claim's rounds count again", async () => {
    const turn = () => [reply([use("vehicle_now")]), reply([use("decide", { outcome: "escalate", reason: "x", summary: "y" })])];
    const w = workerWorld([...turn(), ...turn()]);
    const record = w.store.recordStep.bind(w.store);
    let died = false;
    w.store.recordStep = async (s) => {
      if (s.kind === "decide" && !died) {
        died = true; // the last answer arrived and was paid for; the process dies writing what it decided
        throw new Error("process died in recordStep");
      }
      return record(s);
    };
    await expect(runOne(w.deps, await w.claim())).rejects.toThrow("process died");
    const since = new Date(0).toISOString();
    const one = w.steps("turn")[0]!.ai as { costMicroUsd: number };
    expect(w.steps("turn")).toHaveLength(2);
    expect(one.costMicroUsd).toBeGreaterThan(0);
    expect(await w.store.turnCostSince(w.store.runs[0]!.org_id, since)).toBe(2 * one.costMicroUsd);

    w.store.expireLease(w.store.runs[0]!.id);
    await runOne(w.deps, await w.claim());
    expect(w.steps("turn")).toHaveLength(4);
    expect(await w.store.turnCostSince(w.store.runs[0]!.org_id, since)).toBe(4 * one.costMicroUsd);
  });
});
