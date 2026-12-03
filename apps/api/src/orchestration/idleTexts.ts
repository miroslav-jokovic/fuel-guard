// src/orchestration/ — the sanctioned home of cross-module chains (P1.8). IDLE-TEXTS' gate over one minute's open
// stops (docs/plans/maintenance/IDLE-TEXTS-PLAN.md IT3, D-IT1–D-IT3): the gate (`idleTextDecision`) judges each
// one, and in Watch mode the text it WOULD send is recorded — nothing reaches a phone. Composed from each owner's
// exported interface; no table is named here.
//
// ORC-P2b (D-ORC45): the minute itself — stepping the stops, starting the `idling` playbook's runs, and deciding
// whose drivers they are — is the episode tier's (`idleEpisodeTier.ts`). It calls this gate only while the org
// has never handed idling to the playbook, and once it has, never again (Q-ORC18). So nothing here asks who the
// truck belongs to, and nothing counts the playbook's sends: the playbook cannot have sent anything to an org
// whose stops are still idle texts' (idlingHandover.test.ts, "never both").
import type { SupabaseClient } from "@supabase/supabase-js";
import { episodeDecision, IDLE_TEXT_FIRST_AT_MIN, idleTextDecision, idleTextMessage } from "@silvicom/shared";
import type { Env } from "../env.js";
import { readEpisodeTexts, recordEpisodeCheck, recordIdleText } from "../modules/idle/index.js";
import { getCarrierIdentity } from "../modules/org/index.js";
import type { IdleMinuteResult, Live } from "./idleEpisodeTier.js";
import { countingFacts, gatherIdleFacts, watchFacts } from "./idleTextsFacts.js";
import { sendIdleText } from "./idleTextsSend.js";

/**
 * IDLE-TEXTS' decision for each of the minute's open stops. Watch records the text it would send; On sends it,
 * after the live re-check (D-IT5), through the driver line — and judges the number's REAL consent (`watchFacts` is
 * Watch's only). On can be set only while the driver number is set up on the server (the switch's route refuses
 * it otherwise), and the line refuses a send when it is not, so a hand-edited "on" without a line records
 * failures, not texts.
 */
export async function judgeIdleStops(admin: SupabaseClient, env: Env, orgId: string, mode: "watch" | "on", mine: readonly Live[], now: Date, r: IdleMinuteResult): Promise<void> {
  const minutes = (l: Live) => (now.getTime() - Date.parse(l.episode.idle_since)) / 60_000;
  const texts = await readEpisodeTexts(admin, orgId, mine.map((l) => l.episode.id));
  const sentOf = (l: Live) => (texts.get(l.episode.id) ?? []).map((t) => ({ kind: t.kind, at: t.at }));
  const due = mine.filter((l) => minutes(l) >= IDLE_TEXT_FIRST_AT_MIN);
  const facts = await gatherIdleFacts(admin, env, orgId, due.map((l) => ({ ...l, textsSent: sentOf(l) })), now);
  const carrier = due.length > 0 ? await carrierName(admin, orgId) : "";

  for (const l of mine) {
    const sent = texts.get(l.episode.id) ?? [];
    const f = facts.get(l.episode.id);
    const judged = f ? (mode === "on" ? f.facts : watchFacts(f.facts)) : null;
    let answer = idleTextDecision(judged ?? countingFacts(l, sentOf(l), now));
    // A failed text spent its kind but reached nobody: the stop is not "Texted" on its account.
    let decided = sent.filter((t) => t.mode !== "failed").length;
    if ("send" in answer && f) {
      const body = idleTextMessage(carrier, f.truck?.unitNumber ?? "", minutes(l), answer.send);
      if (mode === "on" && f.facts.driver?.phone) {
        const out = await sendIdleText(
          admin,
          env,
          orgId,
          { episodeId: l.episode.id, startedAt: { lat: l.episode.started_lat, lng: l.episode.started_lng }, samsaraVehicleId: f.truck?.samsaraVehicleId ?? null, driverId: f.driverId, phone: f.facts.driver.phone, kind: answer.send, body },
          now,
        );
        if (out.kind === "held") {
          answer = { hold: out.hold };
          if (out.hold === "stopped_before_text") r.stoppedBeforeText += 1;
        } else if (out.kind === "failed") {
          answer = { hold: "send_failed" };
          if (out.recorded) r.failed += 1;
        } else if (out.recorded) {
          decided += 1;
          r.texted += 1;
        }
      } else {
        // The number is kept only when it really agreed (0677: null in Watch while no consent exists).
        const phone = f.facts.driver?.consent === "agreed" ? f.facts.driver.phone : null;
        if (await recordIdleText(admin, orgId, { episodeId: l.episode.id, driverId: f.driverId, kind: answer.send, mode: "watch", phone, body, now: now.toISOString() })) {
          decided += 1;
          r.wouldText += 1;
        }
      }
    }
    const { decision, holdReason } = episodeDecision(answer, decided, mode);
    await recordEpisodeCheck(admin, orgId, l.episode.id, {
      now: now.toISOString(),
      idleMinutes: minutes(l),
      decision,
      holdReason,
      samsaraDriverId: f?.samsaraDriverId ?? null,
      driverId: f?.driverId ?? null,
      incidentUrl: f?.incidentUrl ?? l.episode.samsara_incident_url,
    });
    r.checked += 1;
  }
}

async function carrierName(admin: SupabaseClient, orgId: string): Promise<string> {
  const c = await getCarrierIdentity(admin, orgId);
  return "name" in c ? c.name : "";
}
