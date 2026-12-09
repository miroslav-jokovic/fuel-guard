// The `fleetpal.*` executors (REPAIR-WORKER-PLAN D-RW8, D-RW24; RW-F1, lane F). Here, in orchestration/, for
// `notifyDriverExecutor.ts`'s reason: the runner's words (`OpsExecution`) are `ops`'s, the writes are `fleetpal`'s,
// and neither module imports the other (`lint:boundaries`). This file only translates; every rule — the approved-
// order gate, lookup-first, write-once — is `fleetpal/write`'s.
//
// ── REGISTERED, NOT SENDING ─────────────────────────────────────────────────────────────────────────────────────
// RW-F1w (D-RW51) registers `fleetpal.open_work_order` in `opsExecutors` (opsRegistry.ts) over the ports in
// `fleetpalWritePorts.ts`. The `repair_work_orders` playbook is in Watch until a person raises it, so Shadow asks
// `precheck` and never `execute`; no FleetPal write is sent before RB1 + RB8 + the owner's look at each request (RW-F0).
import { FLEETPAL_ORDER_WRITE_ACTIONS, fleetpalWriteRequestSchema, type FleetpalOrderWriteAction } from "@silvicom/shared";
import {
  gateFleetpalIssue,
  proveApproval,
  runFleetpalIssue,
  runFleetpalWrite,
  type FleetpalIssueDeps,
  type FleetpalWriteDeps,
  type FleetpalWriteOutcome,
} from "../modules/fleetpal/index.js";
import type { OpsActionExecutor, OpsExecution } from "../modules/ops/index.js";

/**
 * A FleetPal write outcome in the runner's words (D-ORC15, D-ORC38):
 * - `done` → `succeeded`, with every FleetPal id found or written (the run records them, D-RW8);
 * - `refused` (nothing sent) → `failed`, which the runner reads as "reached nobody";
 * - `retry_later` (nothing sent) → `deferred` to its time, no attempt spent;
 * - `unconfirmed` (a write may have landed) → `unknown`: recorded `unverified`, never resent.
 */
export function opsExecutionOfFleetpalWrite(out: FleetpalWriteOutcome): OpsExecution {
  switch (out.kind) {
    case "done":
      return { kind: "succeeded", result: { ...out.ids, wrote: out.wrote, approvedBy: out.approvedBy, approvedVersion: out.approvedVersion } };
    case "refused":
      return { kind: "failed", error: out.reason };
    case "retry_later":
      return { kind: "deferred", until: out.until, reason: out.reason };
    case "unconfirmed":
      return { kind: "unknown", error: out.detail };
  }
}

/** One executor per order-written `fleetpal.*` action, all through the one gate. `fleetpal.create_issue` is the case's (below). */
export function fleetpalWriteExecutors(deps: FleetpalWriteDeps): Readonly<Record<FleetpalOrderWriteAction, OpsActionExecutor>> {
  const out = {} as Record<FleetpalOrderWriteAction, OpsActionExecutor>;
  for (const action of FLEETPAL_ORDER_WRITE_ACTIONS) {
    out[action] = {
      execute: async (a) => opsExecutionOfFleetpalWrite(await runFleetpalWrite(deps, action, { orgId: a.orgId, request: a.request })),
      // D-ORC110: Shadow asks the same gate without writing — the order exists, is approved, and the org is connected.
      precheck: async (a) => {
        const parsed = fleetpalWriteRequestSchema.safeParse(a.request);
        if (!parsed.success) return "bad_request";
        const order = await deps.orders.read(a.orgId, parsed.data.repairWorkOrderId);
        if (!order) return "order_not_found";
        if (order.status !== "approved" && order.status !== "in_fleetpal") return `order_not_approved: ${order.status}`;
        // The same proof the write asks (D-RW41), read-only: Shadow measures `on`'s policy, not a shorter one.
        const approval = await proveApproval(deps, a.orgId, parsed.data);
        if (!approval.ok) return approval.reason;
        return (await deps.writerFor(a.orgId)) ? null : "fleetpal_not_connected";
      },
    };
  }
  return out;
}

/**
 * `fleetpal.create_issue` (D-RW55): written from a breakdown case, through `fleetpal/write/issue.ts`'s gate. Its
 * `breakdowns` port is lane R's after 0753 (MAIN adapts it); until then this runs in tests against a recorder.
 */
export function fleetpalIssueExecutor(deps: FleetpalIssueDeps): OpsActionExecutor {
  return {
    execute: async (a) => opsExecutionOfFleetpalWrite(await runFleetpalIssue(deps, { orgId: a.orgId, request: a.request })),
    // D-ORC110: Shadow asks the write's own gate — the case, its approval proof, the org's connection — and writes nothing.
    precheck: async (a) => {
      const gate = await gateFleetpalIssue(deps, a.orgId, a.request);
      if (!gate.ok) return gate.reason;
      return (await deps.writerFor(a.orgId)) ? null : "fleetpal_not_connected";
    },
  };
}
