import { describe, expect, it, vi } from "vitest";
import { idleMessageTemplateKey, idlingDecision, idlingWorkerCard, notifyDriverAction, type IdlingFacts, type IdlingWorkerFacts } from "@silvicom/shared";
import type { OpsRunRow } from "../../../modules/ops/index.js";
import { IDLING_LABELS } from "./labelScore.js";
import { loadFixtures, replayPoint, revive } from "./replay/corpus.js";
import { idlingMessageId } from "./runtime.js";
import { idlingNotifyTool, idlingWorker } from "./worker.js";
import { idlingStepKind } from "./world.js";

// ORC-I1: the idling worker as the engine runs it, over a real (anonymised) stop the rule would message.

const byName = new Map(loadFixtures().map((c) => [c.fixture.name, c.fixture]));
const sendPoint = byName.get(IDLING_LABELS.cases[0]!.fixture)!.input.points.find((p) => replayPoint(p).startsWith("send:"))!;
const raw = sendPoint.facts as unknown as IdlingFacts;
const facts: IdlingFacts = { ...raw, gate: revive(raw.gate) };
const run = { id: "11111111-2222-4333-8444-555555555555", org_id: "org-1", vehicle_id: "veh-1" } as OpsRunRow;
const kind = (() => {
  const d = idlingDecision(facts);
  if (!("send" in d)) throw new Error("the labelled point must be one the rule messages");
  return d.send;
})();

describe("the idling worker runtime (ORC-I1)", () => {
  it("offers the card's read tools and one action, notify_driver", () => {
    const w = idlingWorker(async () => ({}) as IdlingWorkerFacts);
    expect(w.card).toBe(idlingWorkerCard);
    expect(w.readTools.map((t) => t.def.key)).toEqual(idlingWorkerCard.tools.read);
    expect(w.actionTools.map((t) => t.key)).toEqual([notifyDriverAction.key]);
    expect(w.system().version).toBe(idlingWorkerCard.prompt.version);
  });

  it("plans the model's message as the kind the rule says is due, with that kind's message id and category", () => {
    const p = idlingNotifyTool.plan({ text: "Please turn the engine off." }, facts, run);
    expect(p.stepKey).toBe(`w_notify_driver_${kind}`);
    expect(idlingStepKind(p.stepKey)).toBe(kind);
    expect(p).toMatchObject({ capability: notifyDriverAction.key, driverId: facts.driverId });
    // The rule's id for the same kind: a fallback after a crash mid-turn finds the message there and sends nothing.
    expect(p.request).toMatchObject({ text: "Please turn the engine off.", messageId: idlingMessageId(run.id, kind), runId: run.id, templateKey: idleMessageTemplateKey(kind) });
  });

  it("asks the model for the body only, nothing else", () => {
    expect(idlingNotifyTool.input.safeParse({ text: "x" }).success).toBe(true);
    expect(idlingNotifyTool.input.safeParse({ text: "x", driverId: "another" }).success).toBe(false);
    expect(idlingNotifyTool.messageField).toBe("text");
  });

  it("adds the worker's facts once per turn for the run's truck, driver and stop; a closed stop reads nothing", async () => {
    const extra = { gatheredAt: "2026-12-04T12:00:00Z", fuel: null, hasOptimizedIdle: null, trailer: null, consent: null, history: null } satisfies IdlingWorkerFacts;
    const gather = vi.fn(async () => extra);
    const w = idlingWorker(gather);
    const now = new Date("2026-12-04T12:00:00Z");
    const out = await w.prepare!(facts, run, now);
    expect(out.worker).toEqual(extra);
    expect(gather).toHaveBeenCalledWith("org-1", { vehicleId: "veh-1", driverId: facts.driverId, idleSince: facts.gate!.episode.idleSince, at: { lat: facts.gate!.episode.latest.lat, lng: facts.gate!.episode.latest.lng } }, now);
    const closed = { ...facts, open: false, gate: null };
    expect(await w.prepare!(closed, run, now)).toBe(closed);
    expect(gather).toHaveBeenCalledTimes(1);
  });
});
