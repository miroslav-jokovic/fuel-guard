/**
 * `followups.open_case` — the effect of the capability declared in shared (followUpCaseAction.ts): a playbook's
 * case opened, attached to or re-opened through `openOrAttachCase`, the one door of D-ORC8
 * (OPERATIONS-ORCHESTRATOR-PLAN D-ORC40; ORC-C4).
 *
 * ── WATCH NEVER OPENS A CASE ───────────────────────────────────────────────────────────────────────
 * Nothing in this file reads a mode, on purpose. The runner reads it before every action (ORC-K3): in Watch it
 * records `would_act` and never calls an executor; only `confirm` (once a person released it, or without one
 * once ORC-K6 runs approval-`none` actions directly) and `act` reach `execute`. A second copy of the mode rule
 * here would be the shortcut D-ORC40 rejected. Proved against the real runner by openCase.test.ts's
 * "in Watch the run records would_act, the executor is never called, and follow_ups is never touched".
 *
 * ── IDEMPOTENCY ────────────────────────────────────────────────────────────────────────────────────
 * The runner writes the key (`run:<run>:<step>:<attempt>`) on the outbox row before the call and never calls
 * a `sent` action again (D-ORC14, D-ORC15). Below it, the case itself is once-only: one open case per problem
 * (0653's unique index), and the same run's signal for the same moment is not counted twice (`cases.ts`). The
 * key is returned in the result, so the action row says which case its key opened.
 *
 * ── WHO IT ACTS AS ─────────────────────────────────────────────────────────────────────────────────
 * The playbook named in the input, as `policy:<key>` (AI-NATIVE §10) — the principal a re-open is written
 * under (0695's door). When the runner passes the principal (D-ORC39, ORC-K6) it must be that same playbook;
 * a request naming another playbook is refused, never written under the wrong name.
 *
 * ── A DRIVER'S STOP (Q-ORC22) ──────────────────────────────────────────────────────────────────────
 * The second input shape: a STOP on the driver line opens one case per driver per stopped category
 * (followUpStopCase.ts), called by `orchestration/driverStopCases.ts` with the inbound text's id as its key. No
 * playbook decided it, so no runner and no mode gate it, and no principal may name it: a runner asking for a STOP
 * case is refused. Nothing re-opens one (`policy: null`), so a person's close stands.
 *
 * Every query is org-scoped (`openOrAttachCase`): the API reads with the service role, which bypasses RLS.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  driverStopCaseCategory,
  driverStopRuleKey,
  openCaseAction,
  openCaseRuleKey,
  policyPrincipal,
  type OpenDriverStopCaseInput,
  type OpenPlaybookCaseInput,
} from "@silvicom/shared";
import type { OpsActionExecutor, OpsExecution } from "../../ops/index.js";
import { openOrAttachCase, type PlaybookSignal } from "../cases.js";

/** What the runner hands an executor, plus the principal ORC-K6 adds (D-ORC39); absent until then. */
export type OpenCaseCall = Parameters<OpsActionExecutor["execute"]>[0] & { principal?: string };

export interface OpenCaseExecutor extends OpsActionExecutor {
  execute(a: OpenCaseCall): Promise<OpsExecution>;
}

/** The executor the runner registers under `followups.open_case` (orchestration/opsRegistry.ts). */
export function openCaseExecutor(admin: SupabaseClient, now: () => number = Date.now): OpenCaseExecutor {
  return {
    async execute({ orgId, idempotencyKey, request, principal }) {
      const parsed = openCaseAction.input.safeParse(request);
      if (!parsed.success) return { kind: "failed", error: `followups.open_case: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}` };
      const i = parsed.data;
      let signal: PlaybookSignal;
      if ("driverStop" in i) {
        if (principal !== undefined) return { kind: "failed", error: `followups.open_case: a driver's STOP case is the driver line's, never ${principal}'s` };
        signal = driverStopSignal(orgId, i);
      } else {
        const policy = policyPrincipal(i.playbookKey);
        // `policy:idling@3` names the version too (D-ORC39); the playbook is what must match.
        if (principal !== undefined && principal.split("@")[0] !== policy) {
          return { kind: "failed", error: `followups.open_case: the run acts as ${principal}, but the case is ${policy}'s` };
        }
        signal = playbookSignal(orgId, i, policy);
      }
      try {
        const out = await openOrAttachCase(admin, signal, now());
        return { kind: "succeeded", result: { caseId: out.caseId, how: out.how, idempotencyKey } };
      } catch (e) {
        // A write may have landed before the error (a re-open, then its attach): "unknown" is recorded
        // unverified and never repeated, rather than claimed failed (D-ORC15).
        return { kind: "unknown", error: e instanceof Error ? e.message : String(e) };
      }
    },
  };
}

const iso = (at: string) => new Date(Date.parse(at)).toISOString();

function playbookSignal(orgId: string, i: OpenPlaybookCaseInput, policy: string): PlaybookSignal {
  return {
    orgId,
    ruleKey: openCaseRuleKey(i),
    policy,
    category: i.category,
    severity: i.severity,
    subjectKind: i.subjectKind,
    subjectKey: i.subjectKey,
    subjectName: i.subjectName,
    source: i.source,
    runId: i.runId,
    at: iso(i.at),
    windowDays: i.windowDays,
  };
}

/**
 * Q-ORC22: everything but the driver and the moment is derived from the stopped category. `normal`: nothing is
 * broken this minute — the driver can still be called and still gets the app — but somebody should talk to them.
 */
function driverStopSignal(orgId: string, i: OpenDriverStopCaseInput): PlaybookSignal {
  const stopped = i.driverStop.stoppedCategory;
  return {
    orgId,
    ruleKey: driverStopRuleKey(stopped),
    policy: null,
    category: driverStopCaseCategory(stopped),
    severity: "normal",
    subjectKind: "driver",
    subjectKey: i.subjectKey,
    subjectName: i.subjectName,
    source: null,
    runId: null,
    at: iso(i.at),
    windowDays: 1,
  };
}
