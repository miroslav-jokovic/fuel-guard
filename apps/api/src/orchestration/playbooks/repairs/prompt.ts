// The road worker's system prompt (RW-R3, D-ORC48): `prompt.v1.md` with the four outcomes filled in from their
// constants (`REPAIRS_OUTCOMES`), so the file holds words and the code holds the list. The version is the card's
// (`REPAIRS_WORKER_PROMPT`).
import { readFileSync } from "node:fs";
import { REPAIRS_HANDOFF_OUTCOMES, REPAIRS_OUTCOMES, REPAIRS_WORKER_PROMPT, type RepairsOutcome } from "@silvicom/shared";

const TEMPLATE = readFileSync(new URL(`./${REPAIRS_WORKER_PROMPT.file}`, import.meta.url), "utf8");

/** What each outcome means, and what follows it. Keys are exactly `REPAIRS_OUTCOMES`. */
export const REPAIRS_OUTCOME_WORDS: Readonly<Record<RepairsOutcome, string>> = {
  can_wait: "the unit can keep working safely until the shop sees it on its next visit; the shop gets it on record and the driver is told.",
  shop_now: "it needs a shop today, before the next load if it can still move there. A person picks the shop for now.",
  tow: "it must not move under its own power. A person arranges the tow; a tow is always approved by a person.",
  not_a_repair: "the signal is not a repair: a sensor reading right after a tire job, a lamp that cleared on its own, or the same problem already on an open work order.",
};

export function outcomesText(): string {
  return REPAIRS_OUTCOMES.map((o) => {
    const how = (REPAIRS_HANDOFF_OUTCOMES as readonly string[]).includes(o) ? "decide `escalate`, reason starting with it" : "decide `legit` with it";
    return `- \`${o}\` (${how}) — ${REPAIRS_OUTCOME_WORDS[o]}`;
  }).join("\n");
}

export function repairsSystemPrompt(): { text: string; version: number } {
  return { text: TEMPLATE.replace("{{outcomes}}", outcomesText()), version: REPAIRS_WORKER_PROMPT.version };
}
