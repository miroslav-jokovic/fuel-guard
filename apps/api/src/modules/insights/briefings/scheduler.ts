import type { SupabaseClient } from "@supabase/supabase-js";
import { BRIEFING_KINDS, briefingDue, organizationTimezone, todayInZone, wallClockInZone } from "@silvicom/shared";
import type { Env } from "../../../env.js";
import { anthropicClient } from "../../../lib/anthropic.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { writeBriefingProse } from "./prose.js";
import { runBriefing, type BriefingRunDeps } from "./run.js";
import type { BriefingWorker } from "./figures.js";

/**
 * The `ops-briefings` scheduler (OPERATIONS-ORCHESTRATOR-PLAN ORC-R1; docs/WORKER-DEPLOYMENT.md).
 *
 * Lane `general`, registered once in `SCHEDULERS`, so exactly one process fleet-wide runs it (the lane's
 * lease, D-RLY2) — on AWS that is the `worker` container. Every hour, for every carrier: is a briefing
 * due on THAT carrier's clock (07:00–11:59, Mondays for the weekly — `briefingDue`)? Then `runBriefing`,
 * which stops at once for a period somebody already received, so eleven of the day's twelve ticks after
 * a success cost one ledger read per carrier and kind.
 *
 * No variable switches it on or off: each briefing has the carrier's own switch on Settings › Notifications
 * (`briefing_settings`, 0727 — OFF until an admin turns it on, owner ruling 2026-12-06), and the carrier's
 * notifications switch (`organizations.notifications_enabled`) silences all of them; the platform's AI switch (no `ANTHROPIC_API_KEY`, D-AIN11) leaves the
 * figures and sends the plain text.
 *
 * Vendor calls: none but the model, at most one per distinct view per carrier per day. Bound: the
 * number of carriers × 2.
 */
export const BRIEFING_TICK_MS = 60 * 60_000;
const FIRST_TICK_MS = 11 * 60_000;

export async function runDueBriefings(admin: SupabaseClient, env: Env, deps: BriefingRunDeps, now: Date = new Date()): Promise<void> {
  const { data, error } = await admin.from("organizations").select("id, operating_hours, notifications_enabled");
  if (error) throw new Error(`organizations: ${error.message}`);
  for (const org of (data ?? []) as { id: string; operating_hours: object | null; notifications_enabled: boolean | null }[]) {
    if (org.notifications_enabled === false) continue;
    const zone = organizationTimezone(org.operating_hours);
    const today = todayInZone(now, zone);
    const clock = wallClockInZone(now, zone);
    for (const kind of BRIEFING_KINDS) {
      if (!briefingDue(kind, clock, today)) continue;
      try {
        const r = await runBriefing(admin, env, org.id, kind, deps, now);
        if (r.status === "sent") console.log(`[briefings] org ${org.id}: ${kind} ${r.periodLabel} — ${r.sent} sent, ${r.failed} failed`);
        else if (r.status === "no_recipients") console.warn(`[briefings] org ${org.id}: ${kind} has nobody to go to (Settings › Notifications)`);
      } catch (e) {
        console.error(`[briefings] org ${org.id}: ${kind} run failed — ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
}

/** `workers` is the runner's own list of AI workers (orchestration/opsRegistry.ts), so this module imports no playbook. */
export function startBriefingScheduler(env: Env, workers: () => readonly BriefingWorker[] = () => []): void {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return;
  const deps: BriefingRunDeps = {
    writeProse: (kind, facts) => writeBriefingProse(env.ANTHROPIC_API_KEY ? anthropicClient(env) : null, kind, facts),
    workers,
  };
  let running = false;
  const run = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      await runDueBriefings(getSupabaseAdmin(env), env, deps);
    } catch (e) {
      console.error(`[briefings] tick failed — ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      running = false;
    }
  };
  setTimeout(() => void run(), FIRST_TICK_MS);
  setInterval(() => void run(), BRIEFING_TICK_MS);
  console.log("[briefings] operations briefing scheduler enabled");
}
