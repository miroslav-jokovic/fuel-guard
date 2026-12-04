import { describe, expect, it } from "vitest";
import { deskTabItems, deskTabOf } from "./deskTabs";

/** One desk's tabs (D-ORC41, Q-ORC12; ORC-C4): the categories the API gave, and On call only when it counted it. */
const counts = { maintenance: 2, idling: 3, safety: 1, compliance: 0, route: 4 };

describe("a desk's tabs", () => {
  it("reads the URL's category on this desk, and anything this desk does not list as All", () => {
    expect(deskTabOf("dispatch", "idling")).toBe("idling");
    expect(deskTabOf("maintenance", "idle_stops")).toBe("idle_stops");
    expect(deskTabOf("dispatch", "idle_stops")).toBe("all");
    expect(deskTabOf("maintenance", "safety")).toBe("all");
    expect(deskTabOf("maintenance", "on_call")).toBe("all");
    expect(deskTabOf("safety", "on_call")).toBe("on_call");
    expect(deskTabOf("dispatch", null)).toBe("all");
  });

  it("opens the stops a link written before D-ORC92 named (`/shop/follow-ups?category=idling`)", () => {
    expect(deskTabOf("maintenance", "idling")).toBe("idle_stops");
  });

  it("is All with the desk's own total and each category the API gave: idling cases on dispatch's desk (D-ORC92)", () => {
    const items = deskTabItems({ desk: "dispatch", categories: ["route", "idling"], counts, onCall: null });
    expect(items.map((t) => [t.value, t.label, t.badge])).toEqual([["all", "All", 7], ["route", "Route", 4], ["idling", "Idling", 3]]);
  });

  it("gives the shop's desk an Idle stops tab with no count, since the stops are not cases (D-ORC92)", () => {
    const items = deskTabItems({ desk: "maintenance", categories: ["maintenance"], counts, onCall: null });
    expect(items.map((t) => [t.value, t.label, t.badge])).toEqual([["all", "All", 2], ["maintenance", "Maintenance", 2], ["idle_stops", "Idle stops", undefined]]);
  });

  it("adds On call with every other desk's urgent count only when the API counted it for this caller", () => {
    expect(deskTabItems({ desk: "safety", categories: ["safety", "compliance"], counts, onCall: 2 }).at(-1)).toEqual({ value: "on_call", label: "On call · urgent", badge: 2 });
    expect(deskTabItems({ desk: "safety", categories: ["safety", "compliance"], counts, onCall: 0 }).at(-1)?.value).toBe("on_call");
    expect(deskTabItems({ desk: "safety", categories: ["safety", "compliance"], counts, onCall: null }).map((t) => t.value)).toEqual(["all", "safety", "compliance"]);
  });

  it("offers All alone before the first answer, so nothing the API may refuse is shown", () => {
    expect(deskTabItems(undefined)).toEqual([{ value: "all", label: "All", badge: undefined }]);
  });
});
