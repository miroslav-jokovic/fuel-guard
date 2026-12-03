/**
 * The escalation ladder's clock (OPERATIONS-ORCHESTRATOR-PLAN D-ORC22, ORC-C3): once a minute, in the
 * `general` lane (`schedulers.ts`, docs/WORKER-DEPLOYMENT.md — one process fleet-wide holds the lane, so a
 * rung is never taken by two at once; the door and the dedupe key would make it harmless if it were).
 *
 * A minute because rungs are minutes (`{ afterMin }`) and the cheapest tick is one query: the orgs with an
 * open playbook case. Today no playbook opens cases (ORC-P1 is Watch and opens none), so the tick reads an
 * empty answer and does nothing else.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { escalationDedupeKey, escalationRelations, type CaseColourRun, type LadderInForce } from "@silvicom/shared";
import type { Env } from "../../env.js";
import { getSupabaseAdmin } from "../../lib/supabaseAdmin.js";
import { readAlertAudience, sendAlerts } from "../messaging/index.js";
import { orgTimezone } from "../org/index.js";
import { climbLadders, type LadderDeps, type RungAlert } from "./escalation.js";

export const LADDER_TICK_MS = 60_000;
const FIRST_TICK_MS = 45_000;

/** The orgs with at least one open playbook case — the one cross-org read, a scheduler's sweep over tenants. */
export async function orgsWithOpenPlaybookCases(admin: SupabaseClient): Promise<string[]> {
  const { data, error } = await admin.from("follow_ups").select("org_id").neq("status", "closed").like("rule_key", "play:%").limit(5000);
  if (error) throw new Error(`follow_ups ladder orgs: ${error.message}`);
  return [...new Set(((data ?? []) as { org_id: string }[]).map((r) => r.org_id))];
}

/** Rings one rung through messaging's one sender: the rung's role and the on-call list as relations (followUpAlerts.ts). */
export function ringRung(admin: SupabaseClient, env: Env, now: () => Date = () => new Date()): LadderDeps["ring"] {
  return async (orgId: string, a: RungAlert) => {
    const [audience, zone] = await Promise.all([readAlertAudience(admin, env, orgId, "follow_up_urgent"), orgTimezone(admin, orgId)]);
    await sendAlerts(
      admin,
      env,
      orgId,
      "follow_up_urgent",
      [
        {
          dedupeKey: escalationDedupeKey(a.caseId, a.level),
          line: a.line,
          severity: "critical",
          entityType: "follow_up",
          entityId: a.caseId,
          relations: escalationRelations(a.toRole, a.severity, audience.directory.members),
        },
      ],
      { zone, now: now() },
    );
  };
}

/**
 * What the ladder reads from the engine. ⚠ Until lane K's readers are on main (ORC-K4a:
 * `readPlaybookEscalation`, `readRunsForCases` from `modules/ops`), no playbook has a ladder here and no case
 * has its run: `followups` never reads an `ops_*` table itself (D-ARC3). With no playbook opening cases
 * today, that is the whole behaviour either way.
 */
export function engineReads(_admin: SupabaseClient): Pick<LadderDeps, "ladderOf" | "runsOf"> {
  return {
    ladderOf: async (): Promise<LadderInForce | null> => null,
    runsOf: async (): Promise<ReadonlyMap<string, CaseColourRun>> => new Map(),
  };
}

export function startFollowUpLadderScheduler(env: Env): void {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return;
  let running = false;
  const tick = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      const admin = getSupabaseAdmin(env);
      const deps: LadderDeps = { ...engineReads(admin), ring: ringRung(admin, env) };
      for (const orgId of await orgsWithOpenPlaybookCases(admin)) {
        try {
          const r = await climbLadders(admin, orgId, new Date(), deps);
          if (r.climbed > 0 || r.failed > 0) console.log(`[follow-up-ladder] org ${orgId}: ${r.climbed} rung(s) taken, ${r.rang} alert(s), ${r.failed} failed`);
        } catch (e) {
          console.error(`[follow-up-ladder] org ${orgId} failed —`, e instanceof Error ? e.message : e);
        }
      }
    } catch (e) {
      console.error("[follow-up-ladder] tick failed —", e instanceof Error ? e.message : e);
    } finally {
      running = false;
    }
  };
  setTimeout(() => void tick(), FIRST_TICK_MS);
  setInterval(() => void tick(), LADDER_TICK_MS);
  console.log("[follow-up-ladder] enabled — playbook cases climb their escalation ladder every minute");
}
