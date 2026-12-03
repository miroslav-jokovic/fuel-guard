import { Router } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  FOLLOW_UP_CATEGORIES,
  OPERATIONS_SURFACE,
  dayRangeInstants,
  opsBreaker,
  todayInZone,
  type OperationsConnector,
  type OperationsOverview,
  type OpsSourceFreshness,
  type SamsaraFeedPulse,
} from "@silvicom/shared";
import { requireAuth, requireOrg } from "../../../middleware/auth.js";
import { requireSurface } from "../../../middleware/requireSurface.js";
import { asyncHandler } from "../../../lib/http.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import { countOpenByColour } from "../../followups/index.js";
import { OPS_RUNNER_INTERVAL_MS, readPlaybookOverview, type AnyPlaybookRuntime } from "../../ops/index.js";
import { orgTimezone } from "../../org/index.js";

/**
 * `GET /api/operations/overview` — the Operations page (OPERATIONS-ORCHESTRATOR-PLAN D-ORC28, ORC-R2). The wire
 * contract and what each figure means: `operationsOverviewContract.ts`.
 *
 * A reader of three owners, writer of none, which is what `insights` is for: the engine's per-playbook figures
 * through ops' index (`readPlaybookOverview`), the open cases' colours through followups' (`countOpenByColour`),
 * and the data feeds through the orchestration seam that also feeds the runner its breaker (`feedConnectors`,
 * opsRails.ts). The playbooks are the ones the runner loads, handed in as `/api/ops` is handed them, so a check
 * appears here exactly when it has runs (D-ORC1: no module here imports a playbook).
 *
 * Gated on the screen (`ops.overview`; Q-ORC7: admin, fleet and safety managers from the start). Every read
 * names the caller's org. A figure that fails fails the request: the page then says it could not load, rather than
 * showing a zero that reads as "nothing happened" (the same rule the briefing's figures keep, D-ORC25).
 */

type Contract = Pick<AnyPlaybookRuntime["contract"], "key" | "version" | "label" | "caseCategory" | "facts">;
export interface OverviewFeed {
  pulse: SamsaraFeedPulse;
  freshness: OpsSourceFreshness;
}
export interface OperationsOverviewDeps {
  contracts(): readonly Contract[];
  connectors(orgId: string, now: Date): Promise<readonly OverviewFeed[]>;
}

/** The feeds the loaded checks read, in the pulse's order (worst first), each with the engine's breaker. */
function connectorsOf(feeds: readonly OverviewFeed[], contracts: readonly Contract[], now: Date): OperationsConnector[] {
  return feeds.flatMap(({ pulse, freshness }) => {
    const readBy = contracts.filter((c) => c.facts.some((f) => f.source === freshness.source)).map((c) => c.key);
    if (readBy.length === 0) return [];
    return [{
      source: freshness.source,
      feed: pulse.id,
      label: pulse.label,
      state: pulse.state,
      ageMinutes: pulse.ageMinutes,
      targetMinutes: pulse.targetMinutes,
      lastSuccessAt: freshness.lastSuccessAt,
      lead: pulse.lead,
      breakerOpen: opsBreaker(freshness, now, OPS_RUNNER_INTERVAL_MS).open,
      readBy,
    }];
  });
}

export async function readOperationsOverview(admin: SupabaseClient, deps: OperationsOverviewDeps, orgId: string, now: Date): Promise<OperationsOverview> {
  const contracts = deps.contracts();
  const zone = await orgTimezone(admin, orgId);
  const day = todayInZone(now, zone);
  const since = dayRangeInstants(day, day, zone).start;
  const [engine, colours, feeds] = await Promise.all([
    readPlaybookOverview(admin, orgId, contracts.map((c) => c.key), since),
    countOpenByColour(admin, orgId, now.getTime()),
    deps.connectors(orgId, now),
  ]);
  return {
    day,
    global: engine.global,
    orgCap: engine.orgCap,
    playbooks: contracts.map((c) => {
      const p = engine.playbooks.get(c.key)!;
      return {
        key: c.key,
        version: c.version,
        label: c.label,
        caseCategory: c.caseCategory,
        mode: p.mode,
        pilot: { vehicles: p.pilotVehicles, all: p.pilotAll },
        holdout: { vehicles: p.holdoutVehicles },
        today: p.today,
        awaitingConfirm: p.awaitingConfirm,
        harmBreaker: p.harmBreaker,
        sources: [...new Set(c.facts.map((f) => f.source))],
      };
    }),
    cases: FOLLOW_UP_CATEGORIES.map((category) => ({ category, colours: colours[category] })),
    connectors: connectorsOf(feeds, contracts, now),
  };
}

export function operationsRouter(deps: OperationsOverviewDeps): Router {
  const router = Router();
  router.use(requireAuth, requireOrg, requireSurface(OPERATIONS_SURFACE));
  router.get(
    "/overview",
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      res.json(await readOperationsOverview(admin, deps, req.auth!.orgId!, new Date()));
    }),
  );
  return router;
}
