// The idling worker's system prompt (ORC-I1, D-ORC48): `prompt.v3.md` with the ruled policy filled in from its
// constants (`idlingPolicy`, D-ORC69), so the file holds words and the code holds the figures. The version is the
// card's (`IDLING_WORKER_PROMPT`); `lint:agent-fixtures` holds the card to the newest prompt file here.
import { readFileSync } from "node:fs";
import { IDLING_WORKER_PROMPT, idlingPolicy } from "@silvicom/shared";

const TEMPLATE = readFileSync(new URL("./prompt.v3.md", import.meta.url), "utf8");

/** The policy as the model reads it: the figures in one list, then each legitimate reason with its key. */
export function policyText(): string {
  const p = idlingPolicy();
  return [
    `- First message when the truck has idled ${p.first_message_at_min} min; a second at ${p.second_message_at_min} min.`,
    `- Escalate when it is still idling ${p.escalate_after_message_min} min after a message.`,
    `- At most ${p.max_messages_per_driver_day} idle messages to one driver in a day.`,
    `- Comfort band: ${p.comfort_band_f.low}–${p.comfort_band_f.high} °F outside air. Sleeper-cold mark: below ${p.sleeper_cold_below_f} °F.`,
    "- The only reasons idling is legitimate (key — when it holds):",
    ...p.legit_reasons.map((r) => `  - \`${r.key}\` — ${r.when}`),
  ].join("\n");
}

export function idlingSystemPrompt(): { text: string; version: number } {
  return { text: TEMPLATE.replace("{{policy}}", policyText()), version: IDLING_WORKER_PROMPT.version };
}
