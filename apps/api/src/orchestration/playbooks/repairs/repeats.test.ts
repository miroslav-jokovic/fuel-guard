import { describe, expect, it } from "vitest";
import { linkIfRepeat, systemsOfEvents, type RepeatDeps } from "./repeats.js";

// RW-R5 slice 3 (D-RW81): the repeat rule over a closed case's own signals.
const NOW = new Date("2026-12-11T12:00:00.000Z");
const ev = (facts: Record<string, unknown>, kind: "opened" | "signal" = "opened") => ({ kind, payload: { signal: { facts } } });

describe("systemsOfEvents", () => {
  it("reads the recorded systems first; older lamp codes and tire hand-offs through the table; an old DVIR names nothing", () => {
    expect(systemsOfEvents([ev({ vmrsSystems: ["013"] }), ev({ codes: [{ module: 0 }] }, "signal")])).toEqual(["013", "045"]);
    expect(systemsOfEvents([ev({ kind: "truck_low_pressure" })])).toEqual(["017"]);
    expect(systemsOfEvents([ev({ defect: "Brakes soft" })])).toEqual([]);
    expect(systemsOfEvents([{ kind: "note", payload: { signal: { facts: { vmrsSystems: ["013"] } } } } as never])).toEqual([]);
  });
});

describe("linkIfRepeat", () => {
  const deps = (prior: Awaited<ReturnType<RepeatDeps["readRecentRepair"]>>, asked: unknown[][] = []): RepeatDeps => ({
    readRecentRepair: async (...a) => (asked.push(["read", ...a]), prior),
    linkRepeat: async (...a) => (asked.push(["link", ...a]), { id: "new", linked: true }),
  });
  const truck = { kind: "truck" as const, vehicleId: "v-1" };

  it("asks for a repair closed in the last 30 days, and links on the shared system", async () => {
    const asked: unknown[][] = [];
    expect(await linkIfRepeat(deps({ id: "old", events: [ev({ vmrsSystems: ["017"] })] }, asked), "org", "policy:repairs", truck, "new", ["017"], NOW)).toBe("linked");
    expect(asked).toEqual([["read", "org", truck, "2026-11-11T12:00:00.000Z"], ["link", "org", "policy:repairs", "new", "old", "017"]]);
  });

  it("⚠ two different problems link nothing; no recent repair links nothing; the case itself is no prior", async () => {
    expect(await linkIfRepeat(deps({ id: "old", events: [ev({ vmrsSystems: ["013"] })] }), "org", "p", truck, "new", ["017"], NOW)).toBe("different");
    expect(await linkIfRepeat(deps(null), "org", "p", truck, "new", ["017"], NOW)).toBe("none");
    expect(await linkIfRepeat(deps({ id: "new", events: [] }), "org", "p", truck, "new", ["017"], NOW)).toBe("none");
  });

  it("either side naming no system links on the unit alone", async () => {
    const asked: unknown[][] = [];
    expect(await linkIfRepeat(deps({ id: "old", events: [ev({ defect: "x" })] }, asked), "org", "p", truck, "new", ["017"], NOW)).toBe("linked");
    expect(asked.at(-1)).toEqual(["link", "org", "p", "new", "old", null]);
  });
});
