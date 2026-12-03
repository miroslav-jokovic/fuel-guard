// The orchestrator runner's test world (ORC-K3, lifted out of the runner's own tests by ORC-K6 so the engine rails'
// tests run the same playbook, registry and memory store rather than a second copy).
// One playbook, three driver messages, one money action and lane C's case action; every executor answers
// `succeeded` unless a test hands it something else with `setNext`.
import { vi } from "vitest";
import { z } from "zod";
import { buildActionRegistry, defineAction, definePlaybook, type ActionContract, type OpsHarmFacts, type OpsRunOutcome } from "@silvicom/shared";
import type { AuditEntry } from "../lib/audit.js";
import { createOpsMemoryStore, type OpsMemoryStore } from "./opsMemoryStore.js";
import type { OpsRunnerDeps } from "../modules/ops/runner.js";
import type { AnyPlaybookRuntime, OpsActionExecutor, OpsDeferralOf, OpsExecution, OpsPlannedAction, OpsSourceHealthReader, OpsSuppressionReader, PlaybookRuntime } from "../modules/ops/runtime.js";

export const T0 = new Date("2026-12-03T15:00:00Z");
export const DRIVER = "00000000-0000-4000-8000-00000000d001";

const action = (key: string, risk: "reversible" | "money", over: Partial<ActionContract> = {}) =>
  defineAction({
    key, module: key.split(".")[0]!, target: "samsara.driver", intent: "message", input: z.object({}), risk,
    // A driver message waits for a person in confirm, as lane M's do (D-ORC39); money needs two.
    approval: risk === "money" ? "second_approver" : "user_confirm", idempotency: "required", timeoutMs: 1_000, auditAction: `ops.${key}`, sectionRequired: "fuel",
    ...over,
  });
const REGISTRY = buildActionRegistry([
  action("samsara.message_driver", "reversible"),
  action("samsara.second_message", "reversible"),
  action("efs.card_hold", "money"),
  // Lane C's case action: reaches no driver, and asks no person — the case IS the person's checkpoint (D-ORC40).
  action("followups.open_case", "reversible", { target: "followups.case", intent: "open", approval: "none", sectionRequired: "maintenance" }),
]);

export interface WorldFacts {
  position: { idle: boolean };
  fixed: boolean;
  /** Under the playbook's threshold yet: the "not yet" hold (ORC-K3b). */
  counting: boolean;
}

export interface WorldCall {
  capability: string;
  key: string;
  principal: string | undefined;
  approvedBy: string | null | undefined;
  request: Record<string, unknown>;
}

export function opsRunnerWorld(
  opts: {
    observedAt?: string | null;
    plan?: OpsPlannedAction[];
    idle?: boolean;
    harmFacts?: OpsHarmFacts;
    suppression?: OpsSuppressionReader;
    deferralOf?: OpsDeferralOf;
    sourceHealth?: OpsSourceHealthReader;
    maxDeferMin?: number;
  } = {},
) {
  let now = T0;
  const store: OpsMemoryStore = createOpsMemoryStore(() => now);
  const facts: WorldFacts = { position: { idle: opts.idle ?? true }, fixed: false, counting: false };
  const gate = vi.fn((f: WorldFacts) => (!f.position.idle ? ({ hold: "not_idle" } as const) : f.counting ? ({ hold: "counting" } as const) : ({ act: true } as const)));
  const contract = definePlaybook<WorldFacts, "not_idle" | "counting">({
    key: "test_playbook", label: "Test playbook", version: 1, signals: ["idle_episodes"], facts: [{ key: "position", maxAgeMs: 2 * 60_000, source: "samsara_positions" }],
    holdReasons: ["not_idle", "counting"], recheckHolds: ["counting"], holdRecheckMin: 1, gate,
    actions: ["samsara.message_driver", "samsara.second_message", "efs.card_hold", "followups.open_case"],
    recheckAfterMin: 15, maxAttempts: 3, escalation: [], caseCategory: "maintenance", severityOf: () => "normal",
    weeklyReport: { metrics: [] }, limits: { perDriverPerDay: 2, perOrgPerDay: 50 },
    ...(opts.maxDeferMin !== undefined ? { maxDeferMin: opts.maxDeferMin } : {}),
  });
  const plan = opts.plan ?? [{ stepKey: "message_driver", capability: "samsara.message_driver", request: { text: "engine idling" }, driverId: DRIVER }];
  const runtime: PlaybookRuntime<WorldFacts, "not_idle" | "counting"> = {
    contract,
    // Fresh as of each read unless the test pins a sample time (D-ORC6 is about the SAMPLE, not the fetch).
    gather: async (_org, _run, at) => ({ facts: { ...facts }, observedAt: { position: opts.observedAt === undefined ? at.toISOString() : opts.observedAt } }),
    resolved: (f): OpsRunOutcome | null => (f.fixed ? "fixed" : null),
    plan: () => plan,
    ...(opts.harmFacts ? { harmFacts: () => opts.harmFacts! } : {}),
  };
  const calls: WorldCall[] = [];
  let next: ((capability: string) => Promise<OpsExecution>) | null = null;
  const executor = (capability: string): OpsActionExecutor => ({
    execute: async (a) => {
      calls.push({ capability, key: a.idempotencyKey, principal: a.principal, approvedBy: a.approvedBy, request: a.request });
      return next ? next(capability) : { kind: "succeeded", result: { providerId: "msg-1" } };
    },
  });
  const audits: AuditEntry[] = [];
  const deps: OpsRunnerDeps = {
    store,
    playbooks: new Map([[contract.key, runtime as AnyPlaybookRuntime]]),
    executors: Object.fromEntries(Object.keys(REGISTRY).map((k) => [k, executor(k)])),
    registry: REGISTRY,
    audit: async (e) => (audits.push(e), true),
    dayStart: async () => "2026-12-03T06:00:00.000Z",
    worker: "runner-a",
    now: () => now,
    ...(opts.suppression ? { suppression: opts.suppression } : {}),
    ...(opts.deferralOf ? { deferralOf: opts.deferralOf } : {}),
    ...(opts.sourceHealth ? { sourceHealth: opts.sourceHealth, breakerCases: new Set<string>() } : {}),
  };
  // One run per claim, so a test walks several runs in order.
  const claim = async () => (await store.claimRuns(deps.worker, 1, 300))[0]!;
  return {
    store, deps, facts, gate, calls, audits, claim, runtime,
    now: () => now,
    setNext: (f: ((capability: string) => Promise<OpsExecution>) | null) => (next = f),
    advance: (min: number) => (now = new Date(now.getTime() + min * 60_000)),
  };
}
