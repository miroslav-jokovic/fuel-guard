// The road worker's system prompt (RW-R3, D-ORC48): `prompt.v1.md` with the four outcomes filled in from their
// constants (`REPAIRS_OUTCOMES`), so the file holds words and the code holds the list. The version is the card's
// (`REPAIRS_WORKER_PROMPT`).
import { readFileSync } from "node:fs";
import { REPAIRS_HANDOFF_KEYS, REPAIRS_HANDOFF_OUTCOMES, REPAIRS_OUTCOMES, REPAIRS_WORKER_PROMPT, type RepairsOutcome } from "@silvicom/shared";

const TEMPLATE = readFileSync(new URL(`./${REPAIRS_WORKER_PROMPT.file}`, import.meta.url), "utf8");

/** What each outcome means, and what follows it. Keys are exactly `REPAIRS_OUTCOMES`. */
export const REPAIRS_OUTCOME_WORDS: Readonly<Record<RepairsOutcome, string>> = {
  can_wait: "the unit can keep working safely until the shop sees it on its next visit; the shop gets it on record and the driver is told.",
  shop_now: "it needs a shop today, before the next load if it can still move there. You choose a shop nearby_shops lists and draft its work order; a person prices and approves it.",
  tow: "it must not move under its own power. A person arranges and approves the tow; you never order one.",
  not_a_repair: "the signal is not a repair: a sensor reading right after a tire job, a lamp that cleared on its own, or the same problem already on an open work order.",
};

export function outcomesText(): string {
  return REPAIRS_OUTCOMES.map((o) => {
    // RW-R5 slice 4 (D-RW80): a hand-off's reason starts with its KEY — `tow_needed` for a tow — from the one map.
    const key = (REPAIRS_HANDOFF_OUTCOMES as readonly string[]).includes(o) ? REPAIRS_HANDOFF_KEYS[o as keyof typeof REPAIRS_HANDOFF_KEYS] : null;
    const how = key ? `decide \`escalate\`, reason starting with \`${key}\`` : "decide `legit` with it";
    return `- \`${o}\` (${how}) — ${REPAIRS_OUTCOME_WORDS[o]}`;
  }).join("\n");
}

export function repairsSystemPrompt(): { text: string; version: number } {
  return { text: TEMPLATE.replace("{{outcomes}}", outcomesText()), version: REPAIRS_WORKER_PROMPT.version };
}
