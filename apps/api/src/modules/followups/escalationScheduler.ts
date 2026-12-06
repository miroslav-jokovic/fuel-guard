/**
 * The escalation ladder's clock (OPERATIONS-ORCHESTRATOR-PLAN D-ORC22, ORC-C3): once a minute, in the
 * `general` lane (`schedulers.ts`, docs/WORKER-DEPLOYMENT.md — one process fleet-wide holds the lane, so a
 * rung is never taken by two at once; the door and the dedupe key would make it harmless if it were).
 *
 * A minute because rungs are minutes (`{ afterMin }`) and the cheapest tick is one query: the orgs with an
 * open playbook case. Today no playbook opens cases (ORC-P1 is Watch and opens none), so the tick reads an
 * empty answer and does nothing else — and idling declares no rungs (`escalation: []`) until P2.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { effectiveEscalation, escalationDedupeKey, escalationRelations, followUpAlertAudience, followUpEntityType, FOLLOW_UP_OWNER_SIGNED_IN_DAYS, ownerFirst, type OpsEscalationRung } from "@silvicom/shared";
import type { Env } from "../../env.js";
import { getSupabaseAdmin } from "../../lib/supabaseAdmin.js";
import { readAlertAudience, sendAlerts } from "../messaging/index.js";
import { readPlaybookEscalation, readRunsForCases } from "../ops/index.js";
import { orgTimezone } from "../org/index.js";
import { climbLadders, type LadderDeps, type LadderOwner, type RungAlert } from "./escalation.js";

export const LADDER_TICK_MS = 60_000;
const FIRST_TICK_MS = 45_000;

/**
 * The orgs with at least one open playbook case — the one cross-org read, a scheduler's sweep over tenants.
 *
 * Distinct org ids, asked one at a time: "the first org after the last one found" (`org_id > last`, ordered,
 * one row), until none is left — a loose index scan, one indexed probe per carrier. PostgREST has no
 * DISTINCT, and the read it replaces (2026-12-03) took up to 5,000 raw CASE rows and de-duplicated them here:
 * a carrier whose cases all sat past row 5,000 was silently never ticked, and which rows came back was
 * unordered. Probes are bounded by the carriers on the platform, not by their cases.
 */
export async function orgsWithOpenPlaybookCases(admin: SupabaseClient): Promise<string[]> {
  const out: string[] = [];
  for (;;) {
    let q = admin.from("follow_ups").select("org_id").neq("status", "closed").like("rule_key", "play:%");
    if (out.length > 0) q = q.gt("org_id", out[out.length - 1]!);
    const { data, error } = await q.order("org_id", { ascending: true }).limit(1);
    if (error) throw new Error(`follow_ups ladder orgs: ${error.message}`);
    const next = ((data ?? []) as { org_id: string }[])[0]?.org_id;
    if (!next) return out;
    out.push(next);
  }
}

/**
 * Rings one rung through messaging's one sender: the rung's role and the on-call list as relations (followUpAlerts.ts),
 * reaching whoever can open the case's own desk — and the on-call desk for an urgent one — and linking to that desk
 * (ORC-K6b, the C4 reach ruling (a)). Before, every rung was gated on Maintenance's screen, so an on-call safety
 * manager without it heard nothing and the link opened a page they could not.
 */
export function ringRung(admin: SupabaseClient, env: Env, now: () => Date = () => new Date()): LadderDeps["ring"] {
  return async (orgId: string, a: RungAlert) => {
    const [audience, zone] = await Promise.all([readAlertAudience(admin, env, orgId, "follow_up_urgent"), orgTimezone(admin, orgId)]);
    const sent = await sendAlerts(
      admin,
      env,
      orgId,
      "follow_up_urgent",
      [
        {
          dedupeKey: escalationDedupeKey(a.caseId, a.level),
          line: a.line,
          severity: "critical",
          entityType: followUpEntityType(a.category),
          entityId: a.caseId,
          // D-ORC117: the owner rung names one person (`truck_dispatcher`) and not the role; the on-call list stands.
          relations: a.owner ? { ...escalationRelations(a.toRole, a.severity, audience.directory.members), escalation_role: [], truck_dispatcher: a.owner } : escalationRelations(a.toRole, a.severity, audience.directory.members),
          audience: followUpAlertAudience(a.category, a.severity),
        },
      ],
      { zone, now: now() },
      // Q-ORC21: whoever the rung would text without a confirmed number is told by push and email instead,
      // and a rung whose text reached nobody pulls the next rung forward (`nextRung` rule 5b).
      { textFallback: true },
    );
    return { textReachedNobody: sent.textsAsked > 0 && sent.textsUnreachable === sent.textsAsked };
  };
}

/** What the ladder needs of a playbook's declaration: its key and its rungs (`PlaybookContract.escalation`, D-ORC20). */
export interface LadderPlaybook {
  key: string;
  escalation: readonly OpsEscalationRung[];
}

/**
 * What the ladder reads from the engine, through lane K's readers (ORC-K4a) — `followups` never names an
 * `ops_*` table (D-ARC3). The ladder in force is `effectiveEscalation(declared, the owner's minutes)`: the
 * same function the settings route refuses minutes with, so the owner's page and the ladder cannot disagree.
 * The declarations are the ones the runner loads (`opsPlaybooks(env)`, orchestration/opsRegistry.ts), handed
 * in, never a second list: a playbook the runner does not run opens no case and needs no ladder.
 */
export function engineReads(admin: SupabaseClient, playbooks: readonly LadderPlaybook[], owners: LadderOwners = {}, now: () => Date = () => new Date()): Pick<LadderDeps, "ladderOf" | "runsOf" | "ownerOf"> {
  const declared = new Map(playbooks.map((p) => [p.key, p.escalation]));
  return {
    ladderOf: async (orgId, key) => {
      const rungs = declared.get(key);
      if (!rungs) return null;
      const ladder = effectiveEscalation(rungs, await readPlaybookEscalation(admin, orgId, key));
      // D-ORC117: a playbook that names its case's owner takes its first rung in two (`ownerFirst`).
      return owners[key] ? { ...ladder, rungs: ownerFirst(ladder.rungs) } : ladder;
    },
    runsOf: (orgId, runIds) => readRunsForCases(admin, orgId, runIds),
    ownerOf: async (orgId, key, run) => {
      const find = owners[key];
      if (!find) return { kind: "role", via: "no_owner_rule" };
      if (!run?.vehicleId) return { kind: "role", via: "no_truck" };
      const owner = await find(admin, orgId, run.vehicleId);
      if (owner.kind === "role") return owner;
      return (await signedInSince(admin, owner.userId, now().getTime() - FOLLOW_UP_OWNER_SIGNED_IN_DAYS * 86_400_000)) ? owner : { kind: "role", via: "login_idle" };
    },
  };
}

/**
 * Who owns a playbook's case, by its run's truck (D-ORC117), per playbook key. Handed in by the registry that
 * loads the playbooks (orchestration/opsRegistry.ts), because the answer crosses modules (idling's reads loads
 * and McLeod's dispatchers): `followups` imports none of them.
 */
export type LadderOwners = Readonly<Record<string, (admin: SupabaseClient, orgId: string, vehicleId: string) => Promise<LadderOwner>>>;

/**
 * Has this login signed in since `sinceMs`? Read from the sign-in record Supabase keeps (`last_sign_in_at`, D-ORC117:
 * "no new list"). A read that fails or a user that is gone answers no: the role is told at once, so an unreadable
 * record never leaves a case with one unreachable person.
 */
async function signedInSince(admin: SupabaseClient, userId: string, sinceMs: number): Promise<boolean> {
  const { data, error } = await admin.auth.admin.getUserById(userId);
  if (error || !data?.user) {
    console.warn("[follow-up-ladder] could not read a sign-in record; the role is told", { userId, error: error?.message });
    return false;
  }
  const at = data.user.last_sign_in_at ? Date.parse(data.user.last_sign_in_at) : NaN;
  return Number.isFinite(at) && at >= sinceMs;
}

/** The scheduler entry, started by `startFollowUpLadder` (orchestration/opsRegistry.ts) with the runner's playbooks. */
export function startFollowUpLadderScheduler(env: Env, playbooks: readonly LadderPlaybook[], owners: LadderOwners = {}): void {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return;
  let running = false;
  const tick = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      const admin = getSupabaseAdmin(env);
      const deps: LadderDeps = { ...engineReads(admin, playbooks, owners), ring: ringRung(admin, env) };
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
