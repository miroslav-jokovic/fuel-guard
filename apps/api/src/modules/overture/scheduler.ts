/**
 * The Overture load on a timer (RW-S1a, REPAIR-SEARCH-PLAN §5.3): "is there a newer published release than the one
 * loaded?" — and if so, load it.
 *
 * **Default OFF** (`OVERTURE_LOAD_HOURS=0`): the repair workers ship switched off (REPAIR-WORKER-PLAN §0), and a
 * deployment turns this on by setting the cadence. 24 is the intended value: Overture releases monthly, so a daily
 * check finds a new extract within a day of the workflow publishing it, and a check that finds nothing costs two
 * unauthenticated GitHub API calls (60 an hour per IP).
 *
 * ── WHY A SCHEDULER AND NOT A QUEUE JOB (a correction to §5.3) ───────────────────────────────────────────────────
 * §5.3 planned a queue kind (`overture_places_load`, cap 1). A job row cannot hold it: `jobs.org_id` is NOT NULL
 * (schema.generated.sql, table jobs), and Overture's tables are global — open data that belongs to no carrier. Giving
 * the load to one carrier's org would be the "value under the wrong owner" CLAUDE.md calls a workaround. Global
 * refreshes already run as a lane scheduler with an in-flight guard: `posted-prices` (Pilot's public price table into
 * the global `fuel_prices_posted`) is the precedent followed here. The lane lease (0506) keeps it to one process.
 */
import type { Env } from "../../env.js";
import { getSupabaseAdmin } from "../../lib/supabaseAdmin.js";
import { runOvertureLoad } from "./load.js";

/** Start the periodic Overture load. Returns a stop() for tests and shutdown. */
export function startOvertureScheduler(env: Env): () => void {
  if (!env.OVERTURE_LOAD_HOURS || !env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    console.log("[overture] scheduler disabled (OVERTURE_LOAD_HOURS=0 or Supabase unset)");
    return () => {};
  }
  // The fork override `lib/releaseVersion.ts` honours, read the same way; unset, it is this repository.
  const repository = process.env.GITHUB_REPOSITORY?.trim() || undefined;
  let inFlight = false;
  const tick = async () => {
    if (inFlight) return; // a slow load never overlaps the next check
    inFlight = true;
    try {
      const r = await runOvertureLoad(getSupabaseAdmin(env), fetch, repository);
      if (r.outcome === "loaded") {
        console.log(`[overture] loaded ${r.release}: ${r.places} places, ${r.localities} localities (was ${r.previous ?? "none"}; dropped ${r.dropped ?? "none"})`);
      } else if (r.outcome === "failed") {
        console.error(`[overture] load FAILED${r.release ? ` for ${r.release}` : ""}: ${r.error}`);
      } else {
        console.log(`[overture] ${r.outcome === "up_to_date" ? `up to date (${r.current})` : "no extract published yet"}`);
      }
    } finally {
      inFlight = false;
    }
  };
  // First check 10 minutes after boot (after the lane's other boot work), then on cadence.
  const boot = setTimeout(tick, 10 * 60_000);
  const timer = setInterval(tick, env.OVERTURE_LOAD_HOURS * 3_600_000);
  timer.unref?.();
  boot.unref?.();
  console.log(`[overture] scheduler on: every ${env.OVERTURE_LOAD_HOURS}h`);
  return () => {
    clearTimeout(boot);
    clearInterval(timer);
  };
}
