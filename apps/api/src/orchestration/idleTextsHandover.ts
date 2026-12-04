// D-ORC45, built in ORC-I1 (v2 §5: "an I1 deliverable"): may IDLE-TEXTS still send for this org, and must it keep
// stepping the episodes the idling worker starts its runs from. The rule is the shared `idleTextsHandedOver`; this
// file reads its two facts through the engine's exported store, so no table is named here (orchestration/, P1.8).
//
// ── READ ONCE, THEN STICKY ─────────────────────────────────────────────────────────────────────────────
// The minute tick asks every minute. The org's own setting is one cheap read. "Has the worker ever acted here" is a
// count over the org's steps, which only have an (org, created_at) index, so it is counted once per process per org
// and again at most hourly while the answer is no. Once an org is handed over it stays so in memory: the rule is
// one-way, and the setting is read every minute anyway, so the hour can only matter when someone switches idling
// above watch and back within one minute, after it acted in that minute.
import { idlingPlaybook, idleTextsHandedOver, orgPlaybookMode } from "@silvicom/shared";
import type { OpsStore } from "../modules/ops/index.js";

/** The idling playbook recorded nothing before ORC-P1 went live (its first run: 2026-12-03 21:35 UTC). */
const P1_FIRST_DAY = "2026-12-03T00:00:00Z";
const RECOUNT_MS = 3_600_000;

export interface IdleTextsHandover {
  /** IDLE-TEXTS sends nothing and records no text for this org (`handed_to_playbook`). */
  handedOver: boolean;
  /** The idling worker is off for the org (its row, the org cap or the platform switch): only then may the episodes stop. */
  playbookOff: boolean;
}

const handed = new Set<string>();
const counted = new Map<string, number>();
/** Tests only: forget what this process learned, as a restart does. */
export const __resetHandoverMemory = () => {
  handed.clear();
  counted.clear();
};

export async function readIdleTextsHandover(store: OpsStore, orgId: string, now: Date): Promise<IdleTextsHandover> {
  try {
    const sw = await store.readSwitches(orgId, idlingPlaybook.key);
    const playbookOff = sw.globalDisabled || orgPlaybookMode(sw.playbookMode, sw.orgCap) === "off";
    if (handed.has(orgId)) return { handedOver: true, playbookOff };
    let everActed = false;
    const last = counted.get(orgId);
    if (!idleTextsHandedOver({ playbookMode: sw.playbookMode, everActed: false }) && (last === undefined || now.getTime() - last >= RECOUNT_MS)) {
      everActed = (await store.countSteps(orgId, idlingPlaybook.key, ["acted", "awaiting_confirm"], P1_FIRST_DAY, null)) > 0;
      counted.set(orgId, now.getTime());
    }
    const handedOver = idleTextsHandedOver({ playbookMode: sw.playbookMode, everActed });
    if (handedOver) handed.add(orgId);
    return { handedOver, playbookOff };
  } catch (e) {
    // Fail closed both ways: a minute we cannot tell sends nothing, and keeps the worker's episodes stepping.
    console.error(`[idle-texts] handover read failed for org ${orgId}:`, e instanceof Error ? e.message : e);
    return { handedOver: true, playbookOff: false };
  }
}
