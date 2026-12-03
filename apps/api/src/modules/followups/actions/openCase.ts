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
 * Every query is org-scoped (`openOrAttachCase`): the API reads with the service role, which bypasses RLS.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { openCaseAction, openCaseRuleKey, policyPrincipal } from "@silvicom/shared";
import type { OpsActionExecutor, OpsExecution } from "../../ops/index.js";
import { openOrAttachCase } from "../cases.js";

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
      const policy = policyPrincipal(i.playbookKey);
      // `policy:idling@3` names the version too (D-ORC39); the playbook is what must match.
      if (principal !== undefined && principal.split("@")[0] !== policy) {
        return { kind: "failed", error: `followups.open_case: the run acts as ${principal}, but the case is ${policy}'s` };
      }
      try {
        const out = await openOrAttachCase(
          admin,
          {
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
            at: new Date(Date.parse(i.at)).toISOString(),
            windowDays: i.windowDays,
          },
          now(),
        );
        return { kind: "succeeded", result: { caseId: out.caseId, how: out.how, idempotencyKey } };
      } catch (e) {
        // A write may have landed before the error (a re-open, then its attach): "unknown" is recorded
        // unverified and never repeated, rather than claimed failed (D-ORC15).
        return { kind: "unknown", error: e instanceof Error ? e.message : String(e) };
      }
    },
  };
}
