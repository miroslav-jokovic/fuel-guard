import {
  formatDisplayDateTime,
  type OpsHarmKind,
  type OpsMode,
  type OpsPlaybookSettingsView,
  type OpsReviewItem,
  type OpsReviewVerdict,
} from "@silvicom/shared";

/**
 * The office's words for the orchestrator's settings and review screens (OPERATIONS-ORCHESTRATOR-PLAN ORC-R2b;
 * D-ORC31, D-ORC50). Presentation only: every fact these describe — the modes, the harm kinds — is lane K's,
 * read from `@silvicom/shared`, and each map is typed against its source so a new mode or kind is a compile
 * error here, not a raw key on screen.
 */

/** The switch's words (D-ORC50): `watch` is Shadow, `act` is On; `confirm` is a v1 mode no position names. */
export const OPS_MODE_WORDS: Record<OpsMode, { label: string; means: string }> = {
  off: { label: "Off", means: "Does nothing at all." },
  watch: { label: "Shadow", means: "Runs every check and records what it would do. Nothing is sent and no case is opened." },
  confirm: { label: "Confirm", means: "Prepares each action for a person to confirm before anything is sent." },
  act: { label: "On", means: "Acts on its own, within its limits." },
};

export const OPS_VERDICT_WORDS: Record<OpsReviewVerdict, string> = {
  real: "Real",
  not_real: "Not real",
  cannot_tell: "Can't tell",
};

export const OPS_HARM_WORDS: Record<OpsHarmKind, string> = {
  after_opt_out: "Sent after the driver opted out",
  quiet_hours: "Sent outside allowed hours",
  driving: "Sent while the driver was driving",
  wrong_driver: "Sent to the wrong driver",
  in_shop: "Sent while the truck was in the shop",
  duplicate: "Sent twice",
  limit_exceeded: "Sent past a daily limit",
  wrong_content: "The message said the wrong thing",
  dispute_upheld: "The driver disputed it and was right",
};

export const OPS_WHY_WORDS: Record<OpsReviewItem["why"], { label: string; tone: "neutral" | "danger" | "caution" }> = {
  sampled: { label: "Sampled", tone: "neutral" },
  harm_flagged: { label: "Flagged as harmful", tone: "danger" },
  disputed: { label: "Driver disputed", tone: "caution" },
};

/** "stale_position" → "Stale position"; "idleMinutes" → "Idle minutes". A key's own words, never invented. */
export function keyWords(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_.-]+/g, " ")
    .trim()
    .toLowerCase();
  return words ? words[0]!.toUpperCase() + words.slice(1) : key;
}

/** A playbook's name on screen. The contract declares no label (finding for lane K), so it is its key's words. */
export const playbookName = (key: string): string => keyWords(key);

/** What the decision was: what the check did, or would have done, or why it held. */
export function decisionWords(item: Pick<OpsReviewItem, "decision" | "outcome" | "holdReason">): string {
  if (item.decision === "hold") return item.holdReason ? `Held: ${keyWords(item.holdReason)}` : "Held";
  if (item.outcome === "acted") return "Acted: the action was sent";
  if (item.outcome === "awaiting_confirm") return "Prepared the action for a person to confirm";
  if (item.outcome === "would_act") return "Would have acted (in Shadow nothing is sent)";
  return keyWords(item.outcome);
}

/** Only a send can be harmful (0703 `ops_record_review` refuses a harm on a decision that sent nothing). */
export const decisionSent = (item: Pick<OpsReviewItem, "outcome">): boolean => item.outcome === "acted";

export interface FactLine {
  label: string;
  value: string;
}

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const MAX_DEPTH = 3;
const MAX_LINES = 60;

function scalarWords(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "string") return ISO_INSTANT.test(v) ? formatDisplayDateTime(v) : v === "" ? "—" : v;
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100);
  return String(v);
}

/**
 * What the playbook saw (`detail.facts`, D-ORC31), as label/value lines: each key in its own words, nested
 * objects as "Parent · child", a list of plain values joined and a list of records counted, times in the
 * product's one date format.
 *
 * GENERIC, and deliberately so. The facts are each playbook's own shape, and no playbook declares how its facts
 * read (lane K/P finding, ORC-R2b log). Writing idling's words here would put one playbook's knowledge in the
 * page, a second home for its facts; this reads every playbook the same way and invents nothing. It is replaced
 * by the playbook's own summary once the contract carries one.
 */
export function factLines(facts: unknown): FactLine[] {
  const out: FactLine[] = [];
  const walk = (v: unknown, path: string[], depth: number) => {
    if (out.length >= MAX_LINES) return;
    const label = path.map(keyWords).join(" · ") || "Facts";
    if (Array.isArray(v)) {
      const plain = v.every((x) => x === null || typeof x !== "object");
      out.push({ label, value: v.length === 0 ? "None" : plain ? v.map(scalarWords).join(", ") : `${v.length} ${v.length === 1 ? "record" : "records"}` });
      return;
    }
    if (v !== null && typeof v === "object") {
      if (depth >= MAX_DEPTH) {
        out.push({ label, value: `${Object.keys(v).length} more facts` });
        return;
      }
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) walk(x, [...path, k], depth + 1);
      return;
    }
    out.push({ label, value: scalarWords(v) });
  };
  walk(facts, [], 0);
  return out;
}

/** Which trucks a worker reaches (D-ORC64): the whole fleet, its pilot list, or — with an empty list — none. */
export function vehicleListWords(s: Pick<OpsPlaybookSettingsView["settings"], "pilotAll" | "pilotVehicleIds">): string {
  if (s.pilotAll) return "Every truck";
  const n = s.pilotVehicleIds.length;
  return n === 0 ? "No trucks yet" : `${n} ${n === 1 ? "truck" : "trucks"}`;
}

const dollars = (micro: number): string => `$${(micro / 1_000_000).toFixed(2)}`;

/**
 * Q-ORC36's "budget used today": this worker's model turns and the one daily ceiling every worker shares (D-ORC53),
 * with the others' spend named when there is any, since it is the SHARED total that stops a turn.
 */
export function aiTodayWords(a: NonNullable<OpsPlaybookSettingsView["aiToday"]>): string {
  const others = a.orgMicroUsd - a.playbookMicroUsd;
  const shared = others > 0 ? ` (${dollars(a.orgMicroUsd)} with the other automations)` : "";
  return `${dollars(a.playbookMicroUsd)} of ${dollars(a.ceilingMicroUsd)} today${shared}`;
}

/**
 * D-ORC58's week on the Automations row (ORC-R5b): the six figures the briefing email states, over the seven carrier
 * days the API read with `readWorkerWeeks` — the email's own reader, so the row and the email count alike.
 */
export function weekWords(w: NonNullable<OpsPlaybookSettingsView["week"]>): string {
  const turns = `${w.fallbackTurns} ${w.fallbackTurns === 1 ? "turn" : "turns"} by the fixed rule`;
  return `${w.closedAlone} closed on its own · ${w.closedLegit} needed no action · ${w.escalated} escalated · ${w.reopened} reopened · ${turns} · AI ${dollars(w.aiCostMicroUsd)}`;
}
