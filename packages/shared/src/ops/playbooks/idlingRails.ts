import { STOPPED_SPEED_MPH } from "../../livemap.js";
import { canSendSmsInZones, smsZonesFor } from "../../smsQuietHours.js";
import type { OpsHarmFacts } from "../harm.js";
import type { IdlingFacts } from "./idling.js";

/**
 * What the engine's rails need to know about one cycle of the `idling` playbook, from the facts it ALREADY
 * gathered (OPERATIONS-ORCHESTRATOR-PLAN §4b; step ORC-P2b). Two projections, both pure:
 *
 * ── HARM (D-ORC33, ORC-K5) ──────────────────────────────────────────────────────────────────────────
 * `idlingHarmFacts` hands the machine harm checker the five driver facts it cannot know itself. A fact the
 * playbook did not read stays `undefined`, which the checker counts UNCHECKED — and promotion refuses
 * `confirm → act` on any unchecked send — so nothing here may default a missing fact to "fine":
 * - `optedOut`: the driver's `idling` category opt-out (lane M's `driverMessageOptOuts`, read in the facts).
 * - `outsideWindow`: D-ORC37's 9 am–8 pm, in the zones of the state the truck stands in — the gate's own window
 *   (`canSendSmsInZones` over `smsZonesFor`), for the app and SMS alike.
 * - `driving`: the driver's ELD duty status is `driving`, or the newest sample shows the truck rolling above the
 *   live map's stopped speed (D-ORC35's two readings).
 * - `hosDriverId`: the driver HOS seats on THIS truck, as our roster id — the facts name that driver only when
 *   HOS says they are on the truck, so HOS showing nobody (or someone else) reads `null`, a fact, not a gap.
 * - `inShop`: lane C's `vehicleInShop`, read for the stop's truck.
 *
 * ── THE DECISION'S FACTS, WITHOUT THE CLOCK (D-ORC43, ORC-K6b) ──────────────────────────────────────
 * The runner hashes what `idlingDecisionFacts` returns to tell whether a waiting hold's facts CHANGED. Idling's
 * facts carry the read's own time — the gate's `now`, the minutes idled so far, each sample's `sampledAt`, HOS's
 * `fetchedAt` — so hashed whole they change every minute and every re-check writes a verify row: 83 rows for one
 * hour at a dock, where 10 say everything (idling.test.ts, "an hour at the dock writes a verify row on every
 * re-check while the facts carry the clock, and ten as built"). Those four are dropped here
 * and nothing else is: a fact that changes the decision (a new text, the duty status, the air, the consent, the
 * read state) still changes the hash, and the time that passed shows in the hold reason when it matters
 * (`counting` → a send). Reviewers still see the whole facts (D-ORC31).
 */
export function idlingHarmFacts(f: IdlingFacts): OpsHarmFacts {
  const g = f.gate;
  const out: OpsHarmFacts = {};
  if (f.optedOut !== null) out.optedOut = f.optedOut;
  if (f.inShop !== null) out.inShop = f.inShop;
  if (!g) return out;
  out.outsideWindow = !canSendSmsInZones(g.now, smsZonesFor(g.episode.state));
  if (g.hos) {
    const rolling = g.episode.latest.speedMph !== null && g.episode.latest.speedMph > STOPPED_SPEED_MPH;
    out.driving = g.hos.dutyStatus === "driving" || rolling;
    out.hosDriverId = g.hos.onThisTruck ? f.driverId : null;
  }
  return out;
}

export function idlingDecisionFacts(f: IdlingFacts): unknown {
  const g = f.gate;
  return {
    ...f,
    idleMinutes: null,
    position: null,
    gate: g && {
      ...g,
      now: null,
      episode: { ...g.episode, latest: { ...g.episode.latest, sampledAt: null } },
      hos: g.hos && { ...g.hos, fetchedAt: null },
    },
  };
}
