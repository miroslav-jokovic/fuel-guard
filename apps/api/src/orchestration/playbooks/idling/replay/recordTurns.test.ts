import { describe, expect, it, vi } from "vitest";
import type { TurnClient } from "../../../../lib/toolTurn.js";
import { IDLING_LABELS } from "../labelScore.js";
import { loadFixtures } from "./corpus.js";
import { IDLING_PROMPT_LABEL, recordStop } from "./recordTurns.js";

// The recorder drives the REAL engine (runOne → rails → runTurn → harness) over a labelled stop, with the model
// scripted here so the test spends nothing. The recordings themselves are made with the real model (recordings/).

const label = IDLING_LABELS.cases[0]!;
const fx = loadFixtures().find((c) => c.fixture.name === label.fixture)!.fixture;
let n = 0;
const reply = (name: string, input: unknown) => ({
  id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", stop_reason: "tool_use",
  content: [{ type: "tool_use", id: `tu_${++n}`, name, input }],
  usage: { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, iterations: null },
});
const scripted = (replies: unknown[]) => ({ beta: { messages: { create: vi.fn(async () => replies.shift()) } } }) as unknown as TurnClient;
const decide = (outcome: string, extra: Record<string, unknown>) => reply("decide", { outcome, summary: "s", minutes: null, reason: null, factIds: null, ...extra });

describe("recordStop (ORC-I1 recordings)", () => {
  it("records a message the harness framed: slots filled, nothing sent but a record", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const r = await recordStop(fx, label, scripted([reply("vehicle_now", {}), reply("messaging_notify_driver", { text: "Truck {truck} has idled {minutes} min; please turn it off if you can." }), decide("waiting", { minutes: 15 })]));
    expect(r).toMatchObject({ prompt_version: IDLING_PROMPT_LABEL, decided: "message", verdict: "waiting", ended: { decide: { outcome: "waiting", minutes: 15 } } });
    expect(r.message).toMatch(/^Truck \S+ has idled \d+ min; please turn it off if you can\.$/);
    expect(r.tools.map((t) => [t.tool, t.outcome])).toEqual([["vehicle_now", "done"], ["messaging_notify_driver", "done"]]);
  });

  it("records a harness refusal with the words the model was told, and a stop left alone", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const r = await recordStop(fx, label, scripted([reply("messaging_notify_driver", { text: "Truck 412 idles." }), decide("escalate", { reason: "unsure" })]));
    expect(r.decided).toBe("leave");
    expect(r.tools[0]).toMatchObject({ held: "frame_failed", input: { text: "Truck 412 idles." }, why: expect.stringContaining("A figure is in your own words") });
  });

  it("records a turn that could not finish as the fallback rule's decision, and says so", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await recordStop(fx, label, { beta: { messages: { create: vi.fn(async () => { throw Object.assign(new Error("400 bad"), { status: 400 }); }) } } } as unknown as TurnClient);
    expect(r.ended).toHaveProperty("fallback");
    expect(r.decided).toBe("message");
  });
});
