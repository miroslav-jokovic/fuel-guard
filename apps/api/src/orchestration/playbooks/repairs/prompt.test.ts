import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { OPS_DECIDE_OUTCOMES, REPAIRS_OUTCOMES, REPAIRS_WORKER_PROMPT, repairsWorkerCard } from "@silvicom/shared";
import { REPAIRS_OUTCOME_WORDS, repairsSystemPrompt } from "./prompt.js";

// RW-R3: the prompt holds words, the code holds the outcome list (D-ORC69). The file never names an outcome key
// outside the decide section's own two rules, so adding an outcome changes the list here, not the file's prose.

const template = readFileSync(new URL(`./${REPAIRS_WORKER_PROMPT.file}`, import.meta.url), "utf8");

describe("the road worker's prompt (RW-R3)", () => {
  it("renders every outcome with its meaning, and leaves nothing unfilled", () => {
    const { text, version } = repairsSystemPrompt();
    expect(version).toBe(repairsWorkerCard.prompt.version);
    expect(text).not.toContain("{{");
    for (const o of REPAIRS_OUTCOMES) expect(text).toContain(`\`${o}\` (`);
    expect(Object.keys(REPAIRS_OUTCOME_WORDS).sort()).toEqual([...REPAIRS_OUTCOMES].sort());
  });

  it("names every decide outcome the contract has, and every read tool on the card", () => {
    for (const o of OPS_DECIDE_OUTCOMES) expect(template).toContain(`\`${o}\``);
    for (const t of repairsWorkerCard.tools.read) expect(template).toContain(`\`${t}\``);
    for (const a of repairsWorkerCard.tools.action) expect(template).toContain(`\`${a}\``);
  });

  it("tells the model a maker-specific code is never explained, and that outside words are data", () => {
    expect(template).toMatch(/Never guess what such a code means/);
    expect(template).toContain("<<data from=…>>");
  });
});
