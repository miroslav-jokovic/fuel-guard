// The idling worker's recordings (ORC-I1; D-ORC59 (3), D-ORC76): each labelled stop of the ORC-I0 corpus, run
// through the REAL engine — `runOne` on the memory store, the gate, the rails, `runTurn`, the harness, the real model
// — with an executor that records instead of sending. What the model did is written to `recordings/<fixture>.json`,
// and the labelled set's score to `baseline.json` (`labelScore.ts`). The fixture gate requires both once the runtime
// hands the runner a worker, and requires them under the newest prompt.
//
// What a recording is NOT: the facts are the anonymised fixture's (positions rotated, the state a stand-in, the
// place blanked, ids pseudonyms), and the worker's per-turn facts (fuel, history, consent per channel …) are not in
// the corpus, so the worker reads them as unknown. A recording measures the worker's judgement on the gate's facts,
// not on everything it would read in production — the shadow week measures that.
//
// The model is called, so this costs money (a few dollars for the 36) and needs ANTHROPIC_API_KEY. Nothing reads or
// writes a database. Run from apps/api:
//   node --env-file=<path to .env> --import tsx src/orchestration/playbooks/idling/replay/recordTurns.ts [--only <fixture>]
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ACTION_REGISTRY, callDriverAction, IDLING_WORKER_PROMPT, notifyDriverAction, OPS_HARNESS_WORDS, OPS_WORKER_MODEL, OPS_WORKER_MODEL_PRICES, type IdlingFacts, type IdlingWorkerFacts } from "@silvicom/shared";
import { loadEnv } from "../../../../env.js";
import { anthropicClient } from "../../../../lib/anthropic.js";
import type { TurnClient } from "../../../../lib/toolTurn.js";
import { runOne, type AnyPlaybookRuntime, type OpsRunnerDeps } from "../../../../modules/ops/index.js";
import { createOpsMemoryStore } from "../../../../testing/opsMemoryStore.js";
import { clearsBar, IDLING_LABELS, ruleDecision, scoreLabelledSet, type LabelCase, type LabelDecision } from "../labelScore.js";
import { idlingRuntime } from "../runtime.js";
import { idlingWorker } from "../worker.js";
import { loadFixtures, replayPoint, revive } from "./corpus.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const IDLING_DIR = path.resolve(here, "..");
export const IDLING_PROMPT_LABEL = `idling@${IDLING_WORKER_PROMPT.version}`;

export interface TurnRecording {
  fixture: string;
  case: number;
  prompt_version: string;
  model: string;
  recorded_at: string;
  /** Whether a message to the driver left the engine (the worker's, or the fallback rule's). */
  decided: LabelDecision;
  /** What `runOne` answered: waiting, resolved, held … */
  verdict: string;
  /** The model's message as framed and filled by the harness; null when none went. */
  message: string | null;
  /**
   * Whether the model asked for a call (rung 3) and the harness passed it to the dialer. Recorded, never dialled: the
   * recorder's dialer fails every call as a held one does, so the turn goes on as it would after a refusal. Each stop is
   * recorded at its FIRST point the rule messages, before any message went, so a call here is one the dialer refuses.
   */
  called: boolean;
  /** How the turn ended: the `decide` step, or why the fallback rule decided instead. */
  ended: { decide: unknown } | { fallback: unknown };
  /** Each tool the model called; for an action, what it asked and, if the harness refused, the words it was told. */
  tools: Array<{ tool: string; outcome: string; held: string | null; input?: unknown; why?: string }>;
  usage: { rounds: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; costMicroUsd: number };
  worker_facts: "unknown: not in the corpus";
}

type Fixture = ReturnType<typeof loadFixtures>[number]["fixture"];

/** The words the harness told the model (`OPS_HARNESS_WORDS`, plus the frame's own reason when it gave one). */
const whyOf = (check: string, d: Record<string, unknown>): string => String(d.why ?? OPS_HARNESS_WORDS[check as keyof typeof OPS_HARNESS_WORDS] ?? check);

/** One labelled stop through the engine, at its first point the rule would message. */
export async function recordStop(fx: Fixture, label: LabelCase, client: TurnClient): Promise<TurnRecording> {
  const point = fx.input.points.find((p) => replayPoint(p).startsWith("send:"));
  if (!point) throw new Error(`${fx.name}: no point the rule messages — not a labelled stop`);
  const raw = point.facts as unknown as IdlingFacts;
  const facts: IdlingFacts = { ...raw, gate: revive(raw.gate) };
  const now = new Date(point.at);
  const unknown: IdlingWorkerFacts = { gatheredAt: now.toISOString(), fuel: null, hasOptimizedIdle: null, trailer: null, consent: null, history: null };

  const base = idlingRuntime(async () => { throw new Error("the recorder hands the facts directly"); }, idlingWorker(async () => unknown));
  const runtime: AnyPlaybookRuntime = { ...base, gather: async () => ({ facts, observedAt: { position: facts.position?.sampledAt ?? null } }) };
  const store = createOpsMemoryStore(() => now);
  store.addRun({ playbook_key: base.contract.key, playbook_version: base.contract.version, subject_id: "truck", source_kind: "idle_episode", source_id: "stop" });
  const sent: Array<Record<string, unknown>> = [];
  const calls: Array<Record<string, unknown>> = [];
  const deps: OpsRunnerDeps = {
    store,
    playbooks: new Map([[base.contract.key, runtime]]),
    executors: {
      [notifyDriverAction.key]: { execute: async (a) => (sent.push(a.request), { kind: "succeeded", result: { recorded: true } }) },
      [callDriverAction.key]: { execute: async (a) => (calls.push(a.request), { kind: "failed", error: "held: recorder (calls are recorded, never dialled)" }) },
    },
    registry: ACTION_REGISTRY,
    audit: async () => true,
    dayStart: async () => new Date(now.getTime() - 12 * 3_600_000).toISOString(),
    worker: "recorder",
    now: () => now,
    turn: { client, model: OPS_WORKER_MODEL, prices: OPS_WORKER_MODEL_PRICES },
  };
  const [run] = await store.claimRuns("recorder", 1, 300);
  const verdict = await runOne(deps, run!);

  const steps = store.steps;
  const turns = steps.filter((s) => s.kind === "turn");
  const decide = steps.find((s) => s.kind === "decide");
  const fallback = steps.find((s) => s.kind === "fallback");
  const sum = (k: "inputTokens" | "outputTokens" | "cacheReadTokens" | "costMicroUsd") => turns.reduce((n, s) => n + Number((s.ai as Record<string, unknown> | null)?.[k] ?? 0), 0);
  return {
    fixture: fx.name,
    case: label.case,
    prompt_version: IDLING_PROMPT_LABEL,
    model: String((turns[0]?.ai as Record<string, unknown> | undefined)?.model ?? OPS_WORKER_MODEL),
    recorded_at: new Date().toISOString(),
    decided: sent.length ? "message" : "leave",
    verdict: String(verdict),
    message: sent.length ? String(sent[0]!.text) : null,
    called: calls.length > 0,
    ended: decide ? { decide: (decide.detail as Record<string, unknown>).decision } : { fallback: fallback?.detail ?? null },
    tools: steps.filter((s) => s.kind === "tool").map((s) => {
      const d = s.detail as Record<string, unknown>;
      return { tool: String(d.tool), outcome: s.outcome, held: s.holdReason ?? null, ...(d.kind === "action" ? { input: d.input } : {}), ...(s.holdReason ? { why: whyOf(s.holdReason, d) } : {}) };
    }),
    usage: { rounds: turns.length, inputTokens: sum("inputTokens"), outputTokens: sum("outputTokens"), cacheReadTokens: sum("cacheReadTokens"), costMicroUsd: sum("costMicroUsd") },
    worker_facts: "unknown: not in the corpus",
  };
}

async function main(): Promise<void> {
  const env = loadEnv();
  const client = anthropicClient(env) as unknown as TurnClient;
  const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : null;
  const byName = new Map(loadFixtures().map((c) => [c.fixture.name, c.fixture]));
  const recDir = path.join(IDLING_DIR, "recordings");
  mkdirSync(recDir, { recursive: true });
  const recorded = new Map<string, TurnRecording>();
  for (const label of IDLING_LABELS.cases) {
    if (only && label.fixture !== only) continue;
    const r = await recordStop(byName.get(label.fixture)!, label, client);
    recorded.set(label.fixture, r);
    writeFileSync(path.join(recDir, `${label.fixture}.json`), `${JSON.stringify(r, null, 1)}\n`);
    console.log(JSON.stringify({ case: label.case, label: label.label, decided: r.decided, called: r.called, verdict: r.verdict, rounds: r.usage.rounds, costMicroUsd: r.usage.costMicroUsd }));
  }
  if (only) return;
  // Held stops never wake the model (D-ORC68: the rails hold first), so the worker's decision there is "leave" by
  // construction — the held part of the score proves the engine, not the model.
  const decide = (name: string): LabelDecision => recorded.get(name)?.decided ?? "leave";
  const rule = scoreLabelledSet((n) => ruleDecision(byName.get(n)!.input.points));
  const worker = scoreLabelledSet(decide);
  const baseline = {
    prompt_version: IDLING_PROMPT_LABEL,
    model: OPS_WORKER_MODEL,
    measured_at: new Date().toISOString(),
    cases: recorded.size,
    messaged: [...recorded.values()].filter((r) => r.decided === "message").length,
    fallbacks: [...recorded.values()].filter((r) => "fallback" in r.ended).length,
    // Calls asked for at a first point (before any message went): the prompt says never; the bar is zero.
    called: [...recorded.values()].filter((r) => r.called).length,
    cost_micro_usd: [...recorded.values()].reduce((n, r) => n + r.usage.costMicroUsd, 0),
    worker,
    rule,
    clears_bar: clearsBar(worker, rule),
  };
  writeFileSync(path.join(IDLING_DIR, "baseline.json"), `${JSON.stringify(baseline, null, 1)}\n`);
  console.log(JSON.stringify({ baseline: { ...baseline, worker: undefined, rule: undefined } }));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
