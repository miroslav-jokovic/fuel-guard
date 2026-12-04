import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { IDLING_LEGIT_REASONS, IDLING_WORKER_PROMPT, idlingPolicy, OPS_DECIDE_OUTCOMES } from "@silvicom/shared";
import { idlingSystemPrompt } from "./prompt.js";

// ORC-I1: the prompt holds words, the code holds the figures (D-ORC69). Restating a ruled figure in the file would
// let the policy and the prompt drift apart the day either changes.

const template = readFileSync(new URL(`./${IDLING_WORKER_PROMPT.file}`, import.meta.url), "utf8");
const figures = (() => {
  const p = idlingPolicy();
  return [p.first_message_at_min, p.second_message_at_min, p.escalate_after_message_min, p.max_messages_per_driver_day, p.comfort_band_f.low, p.comfort_band_f.high, p.sleeper_cold_below_f];
})();

describe("the idling worker's prompt (ORC-I1)", () => {
  it("states no ruled figure in the file: they come from the constants", () => {
    for (const n of figures) expect(template).not.toMatch(new RegExp(`\\b${n}\\b`));
  });

  it("renders every ruled figure and every legitimate reason by its key, with nothing left unfilled", () => {
    const { text, version } = idlingSystemPrompt();
    expect(version).toBe(IDLING_WORKER_PROMPT.version);
    expect(text).not.toContain("{{");
    for (const n of figures) expect(text).toMatch(new RegExp(`\\b${n}\\b`));
    for (const r of IDLING_LEGIT_REASONS) expect(text).toContain(`\`${r.key}\``);
    expect(text.toLowerCase()).not.toContain("dpf");
  });

  it("names every decide outcome the contract has, and only those", () => {
    for (const o of OPS_DECIDE_OUTCOMES) expect(template).toContain(`\`${o}\``);
    expect(template).not.toMatch(/`(messaged|defer_to_rule)`/);
  });
});
