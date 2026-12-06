import { describe, expect, it } from "vitest";
import { keyWords, OPS_MODE_WORDS } from "./opsWords";

describe("the settings screen's words (ORC-R2b)", () => {
  it("names the switch's positions as the office says them: Off, Shadow, On (D-ORC50)", () => {
    expect([OPS_MODE_WORDS.off.label, OPS_MODE_WORDS.watch.label, OPS_MODE_WORDS.act.label]).toEqual(["Off", "Shadow", "On"]);
  });

  it("names a key in its own words, never invented", () => {
    expect(keyWords("stale_position")).toBe("Stale position");
    expect(keyWords("idleMinutes")).toBe("Idle minutes");
  });
});
