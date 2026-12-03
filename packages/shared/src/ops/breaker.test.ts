import { describe, expect, it } from "vitest";
import { opsBreaker } from "./breaker.js";

const NOW = new Date("2026-12-03T15:00:00Z");
const TICK = 30_000;
const feed = (lastSuccessAt: string | null, targetMs: number | null = 10 * 60_000) => ({ source: "samsara_positions" as const, label: "Live truck positions", lastSuccessAt, targetMs });

describe("opsBreaker (D-ORC36)", () => {
  it("opens only when the source was older than its bound on two ticks in a row, and says when", () => {
    expect(opsBreaker(feed("2026-12-03T14:50:00Z"), NOW, TICK).open).toBe(false); // stale on this tick only
    expect(opsBreaker(feed("2026-12-03T14:49:30Z"), NOW, TICK)).toEqual({ source: "samsara_positions", label: "Live truck positions", open: true, openedAt: "2026-12-03T15:00:00.000Z" });
  });

  it("closes on the first fresh read, never opens on a switched-off feed, and is open on one that never delivered", () => {
    expect(opsBreaker(feed("2026-12-03T14:59:00Z"), NOW, TICK).open).toBe(false);
    expect(opsBreaker(feed(null, null), NOW, TICK).open).toBe(false);
    expect(opsBreaker(feed(null), NOW, TICK)).toMatchObject({ open: true, openedAt: null });
  });
});
