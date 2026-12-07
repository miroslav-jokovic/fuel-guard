import { beforeEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import { createPinia } from "pinia";
import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { followUpsToQuery, type FollowUpLine } from "@silvicom/shared";

/**
 * Follow-ups opens newest activity first (WARNING-DESK-PLAN D-WD18, owner 2026-11-27; contract §5.3):
 * on release day a high-severity 3:31 PM line sat above the 6:23 PM warnings and the desk read as four hours
 * behind. Sort and the Severity filter live in the URL (D-US2).
 */
const line = (id: string, o: Partial<FollowUpLine> = {}): FollowUpLine => ({
  id, ruleKey: "safety_other", ruleLabel: "Repeated driving events", windowDays: 7,
  category: "safety", severity: "normal", status: "new", outcome: null, subjectKind: "driver", subjectName: `Driver ${id}`, inRoster: true,
  truck: null, trailer: null, driver: { id: null, name: `Driver ${id}`, phone: null, source: "samsara" },
  warningCount: 3, firstAt: "2026-11-25T12:00:00Z", lastAt: "2026-11-27T12:00:00Z", contactedAt: null, closedAt: null, mine: false,
  looksFixed: false, warnedAgain: false, version: 1,
  assignee: null, dueAt: null, callBackDue: false, cantReach: false, snoozedUntil: null, snoozeReason: null, snoozed: false, outcomeCode: null, personKey: null,
    colour: "yellow", colourReason: "waiting", source: null, runId: null, escalationLevel: 0, escalatedAt: null, closedByPolicy: null, ...o,
});

const lines = [
  line("red-light", { ruleKey: "safety_serious", ruleLabel: "Serious driving event", severity: "high", lastAt: "2026-11-27T21:31:36Z", personKey: "driver:ana" }),
  line("following", { lastAt: "2026-11-28T00:23:57Z", personKey: "driver:ana", truck: { id: "v848", number: "848" } }),
  line("braking", { lastAt: "2026-11-28T00:14:23Z", looksFixed: true, status: "called", personKey: "driver:bo", truck: { id: "v1848", number: "1848" } }),
];

/** The API's answer for the desk under test (D-ORC41): the shop's desk unless a test says otherwise. */
const COUNTS = { maintenance: 0, idling: 0, safety: 3, compliance: 0, route: 0 };
const shopDesk = () => ({ lines, desk: "maintenance", categories: ["maintenance"], onCall: null as number | null, counts: COUNTS, closedLimit: 200 });
let listData = shopDesk();
/** What the page asked for: its desk and tab. */
const asked: { desk: string; category: string }[] = [];
vi.mock("@/features/followUps/useFollowUps", () => ({
  useFollowUpsQuery: (desk: { value: string }, category: { value: string }) => {
    asked.push({ desk: desk.value, category: category.value });
    return { data: ref(listData), isLoading: ref(false), isError: ref(false), isFetching: ref(false), refetch: vi.fn() };
  },
  // Follow-ups › Idling (IDLE-TEXTS IT4): one held stop and one the gate would text.
  useIdleEpisodesQuery: () => ({
    data: ref({
      mode: "watch",
      truncated: false,
      episodes: [
        { id: "i1", unit: "816", driverName: "Ana Diaz", driverPhone: null, state: "IL", lat: 42, lng: -88, idleSince: "2026-12-01T18:00:00Z", endedAt: null, endReason: null, idleMinutes: 40, decision: "held", holdReason: "at_stop", samsaraIncidentUrl: null, texts: [] },
        { id: "i2", unit: "731", driverName: "Bo Lee", driverPhone: null, state: "IN", lat: 41, lng: -87, idleSince: "2026-12-01T17:00:00Z", endedAt: null, endReason: null, idleMinutes: 65, decision: "would_text", holdReason: "not_due", samsaraIncidentUrl: null, texts: [{ kind: "first", mode: "watch", at: "2026-12-01T17:20:00Z", body: "x" }] },
      ],
    }),
    // Read at 18:00: 731's text (would-be, 17:20) is 40 minutes old and the truck still idles.
    dataUpdatedAt: ref(Date.parse("2026-12-01T18:00:00Z")),
    isLoading: ref(false), isError: ref(false), isFetching: ref(false), refetch: vi.fn(),
  }),
}));
// The Trucks filter's menu: the fleet, by unit number.
vi.mock("@/composables/useVehicles", () => ({
  useVehiclesQuery: () => ({ data: ref([{ id: "v848", unit_number: "848" }, { id: "v1848", unit_number: "1848" }]) }),
}));
// An office admin.
const session = { can: () => true, canView: () => true, canManage: true, role: "admin", sections: null, surfaces: null as Record<string, boolean> | null };
vi.mock("@/stores/session", () => ({ useSessionStore: () => session }));
// DataTable swaps to cards below 768px and jsdom has no matchMedia, so the breakpoints are stubbed: a
// window above `md` (a table) but under the 1280 px where the open line docks as a column
// (`SIDE_COLUMN_DOCKED`), so a line opens in the drawer these Back tests are about.
vi.mock("@vueuse/core", async (orig) => ({ ...((await orig()) as object), useMediaQuery: (q: string) => ref(!q.includes("1280px")) }));

import FollowUpsPage from "./FollowUpsPage.vue";
import FollowUpDrawer from "@/features/followUps/FollowUpDrawer.vue";
import FollowUpGroupDrawer from "@/features/followUps/FollowUpGroupDrawer.vue";

async function mountAt(url: string, desk?: "maintenance" | "safety" | "dispatch") {
  const router: Router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/:desk/follow-ups", component: { template: "<div/>" }, meta: { title: "Follow-ups" } }],
  });
  await router.push(url);
  await router.isReady();
  const w = mount(FollowUpsPage, { props: desk ? { desk } : {}, global: { plugins: [router, createPinia()], stubs: { FollowUpDrawer: true, FollowUpGroupDrawer: true } } });
  await flushPromises();
  const order = () => w.findAll("tbody tr").map((tr) => tr.text());
  return { w, router, order, query: () => router.currentRoute.value.query };
}

describe("FollowUpsPage — newest activity first", () => {
  it("opens with the line warned most recently on top, the high-severity one from earlier last", async () => {
    const { order } = await mountAt("/shop/follow-ups?view=all");
    const rows = order();
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain("Driver following");
    expect(rows[1]).toContain("Driver braking");
    expect(rows[2]).toContain("Driver red-light");
  });

  it("lets a header in the URL override the opening order", async () => {
    const { order } = await mountAt("/shop/follow-ups?view=all&sort=lastAt&dir=asc");
    expect(order()[0]).toContain("Driver red-light");
  });

  it("narrows to one severity from the URL", async () => {
    const { order } = await mountAt("/shop/follow-ups?view=all&severity=high");
    expect(order()).toHaveLength(1);
    expect(order()[0]).toContain("Driver red-light");
  });

  it("narrows to one truck by its id, so 848 is not 1848 too (Q-SB5)", async () => {
    const { order } = await mountAt(`/shop/follow-ups?${new URLSearchParams(followUpsToQuery({ vehicleIds: ["v848"], allOpen: true }))}`);
    expect(order()).toHaveLength(1);
    expect(order()[0]).toContain("Driver following");
  });
});

/**
 * The open line is a step in the reader's history (WARNING-DESK-V2-PLAN D-WD32): on a phone, and in an
 * installed window, the system Back is the way out of a line, so it must close the line — not leave the
 * page, which is what `useQueryState`'s replace did. In jsdom the layout measures 0 px, so this is the one
 * pane: the drawer.
 */
describe("the open line and the Back button (D-WD32)", () => {
  it("opens a clicked line as a new step, so Back closes it and the list stays", async () => {
    const { w, router, query } = await mountAt("/shop/follow-ups?view=all&severity=high");
    await w.get("tbody tr").trigger("click");
    await flushPromises();
    expect(query().open).toBe("red-light");
    router.back();
    await flushPromises();
    await new Promise((r) => setTimeout(r, 0));
    await flushPromises();
    expect(query()).toEqual({ view: "all", severity: "high" });
  });

  it("closes a line opened here by going back, so ✕ and Back leave the same history", async () => {
    const { w, router } = await mountAt("/shop/follow-ups?view=all");
    const back = vi.spyOn(router, "back");
    await w.get("tbody tr").trigger("click");
    await flushPromises();
    w.findComponent(FollowUpDrawer).vm.$emit("close");
    expect(back).toHaveBeenCalledTimes(1);
  });

  it("closes a line that arrived open (the bell's link) in place — there is no step of ours to go back to", async () => {
    const { w, router, query } = await mountAt("/shop/follow-ups?view=all&open=braking");
    const back = vi.spyOn(router, "back");
    w.findComponent(FollowUpDrawer).vm.$emit("close");
    await flushPromises();
    expect(back).not.toHaveBeenCalled();
    expect(query().open).toBeUndefined();
  });
});

/** C2: the desk's views (D-WD27), one call per driver (D-WD26), several lines at once (D-WD30). */
describe("the desk's views (C2)", () => {
  it("opens on Today: what needs a call first, then what to confirm, and says each group's count", async () => {
    const { w, order } = await mountAt("/shop/follow-ups");
    expect(order().map((r) => r.split(" ")[0])).toEqual(["Serious", "Repeated"]);
    expect(order()[0]).toContain("Needs a call");
    expect(order()[1]).toContain("Confirm & close");
    expect(w.get("[data-test='today-summary']").text()).toMatch(/Needs a call 1.*Call back 0.*Confirm & close 1/);
  });

  it("groups By driver into one row per person, and opens that person's lines together", async () => {
    const { w, order, query } = await mountAt("/shop/follow-ups?view=driver");
    expect(order()).toHaveLength(2);
    expect(order()[0]).toContain("2 lines");
    await w.get("tbody tr").trigger("click");
    await flushPromises();
    expect(query().person).toBe("driver:ana");
    const drawer = w.findAllComponents(FollowUpGroupDrawer).find((d) => d.props("open"));
    expect(drawer?.props("lines").map((l: FollowUpLine) => l.id)).toEqual(["following", "red-light"]);
  });

  it("records one act for the ticked lines", async () => {
    const { w } = await mountAt("/shop/follow-ups?view=all");
    const boxes = w.findAll("tbody input[type='checkbox']");
    await boxes[0]!.setValue(true);
    await boxes[2]!.setValue(true);
    await w.get("[data-test='bulk-record']").trigger("click");
    await flushPromises();
    const drawer = w.findAllComponents(FollowUpGroupDrawer).find((d) => d.props("open"));
    expect(drawer?.props("lines")).toHaveLength(2);
  });
});

describe("FollowUpsPage — one desk per section (OPERATIONS-ORCHESTRATOR-PLAN D-ORC41, ORC-C4)", () => {
  beforeEach(() => {
    listData = shopDesk();
    asked.length = 0;
  });

  it("asks the API for its own desk, and offers the categories the API gave it", async () => {
    listData = { ...shopDesk(), desk: "safety", categories: ["safety", "compliance"] };
    const { w } = await mountAt("/safety/follow-ups?category=compliance", "safety");
    expect(asked.at(-1)).toEqual({ desk: "safety", category: "compliance" });
    expect(w.findAll("[role=tab]").map((t) => t.text().replace(/\d+/g, "").trim())).toEqual(["All", "Safety", "Compliance"]);
  });

  it("offers an on-call role the other desks' urgent cases as one more tab, with their count", async () => {
    listData = { ...shopDesk(), desk: "safety", categories: ["safety", "compliance"], onCall: 2 };
    const { w } = await mountAt("/safety/follow-ups?category=on_call", "safety");
    expect(asked.at(-1)).toEqual({ desk: "safety", category: "on_call" });
    expect(w.get("[role=tab][aria-selected=true]").text()).toContain("On call · urgent");
    expect(w.get("[role=tab][aria-selected=true]").text()).toContain("2");
  });

  it("shows Route's desk without tabs — All and Route would be one list said twice", async () => {
    listData = { ...shopDesk(), desk: "dispatch", categories: ["route"] };
    const { w } = await mountAt("/loads/follow-ups", "dispatch");
    expect(asked.at(-1)).toEqual({ desk: "dispatch", category: "all" });
    expect(w.findAll("[role=tab]")).toHaveLength(0);
  });
});

describe("FollowUpsPage — idling cases on dispatch's desk, idle stops on the shop's (IDLE-TEXTS IT4, D-IT11, D-ORC92)", () => {
  beforeEach(() => {
    listData = shopDesk();
    asked.length = 0;
  });
  const stopRows = (w: Awaited<ReturnType<typeof mountAt>>["w"]) => w.get("[data-test=idle-stops]").findAll("tbody tr").map((tr) => tr.text());

  it("gives the shop's desk ONE Idle stops tab, the stops alone: no case list, and the desk asked for its All", async () => {
    const { w } = await mountAt("/shop/follow-ups?category=idle_stops");
    expect(w.findAll("[role=tab]").filter((t) => t.text().startsWith("Idle stops"))).toHaveLength(1);
    expect(w.findAll("[role=tab]").filter((t) => t.text().startsWith("Idling"))).toHaveLength(0);
    expect(asked.at(-1)).toEqual({ desk: "maintenance", category: "all" });
    expect(w.find("[data-follow-up-list]").exists()).toBe(false);
    expect(w.find("[data-test=idle-stops]").exists()).toBe(true);
  });

  it("opens the stops from a link written before D-ORC92 (`/shop/follow-ups?category=idling`)", async () => {
    const { w } = await mountAt("/shop/follow-ups?category=idling");
    expect(w.find("[data-test=idle-stops]").exists()).toBe(true);
    expect(asked.at(-1)).toEqual({ desk: "maintenance", category: "all" });
  });

  it("lists idle stops with the gate's decision and reason, and says Watch sends nothing", async () => {
    const { w } = await mountAt("/shop/follow-ups?category=idle_stops");
    expect(w.text()).toContain("Idle stops");
    expect(w.find("[data-test=idle-mode-note]").text()).toContain("nothing is sent to drivers");
    const rows = stopRows(w);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain("Truck 816");
    expect(rows[0]).toContain("Waiting at a pickup or delivery");
    expect(rows[1]).toContain("Would text");
  });

  it("counts the stops by decision above the list, as the desk counts its lines", async () => {
    const { w } = await mountAt("/shop/follow-ups?category=idling");
    expect(w.get("[data-test=idle-summary]").text()).toMatch(/Would text 1.*Held 1/);
    expect(w.text()).toContain("Still idling");
  });

  it("colours the whole row in the badge's colours instead of a badge, red when the text did not work", async () => {
    const { w } = await mountAt("/shop/follow-ups?category=idling");
    const rowOf = (unit: string) => w.findAll("tr, [data-card]").find((r) => r.text().includes(`Truck ${unit}`))!;
    // 731: still idling 40 min after the (would-be) text at 17:20 — red, and the reason in words.
    expect(rowOf("731").classes()).toContain("bg-danger-50/60");
    expect(rowOf("731").text()).toContain("Still idling 30+ min after the text would have gone");
    // 816: held at a delivery — Held's orange, as its badge was.
    expect(rowOf("816").classes()).toContain("bg-caution-50/60");
    // The counts are the key, each in its rows' colour; no badge is left in a row.
    expect(w.get("[data-test=idle-overdue]").text()).toBe("Still idling 30+ min after the text 1");
    expect(w.get("[data-test=idle-overdue]").classes()).toContain("bg-danger-50");
    expect(rowOf("731").findAll(".ring-inset")).toHaveLength(0);
  });

  it("lists idling CASES on dispatch's desk like any category, with no stops beneath them", async () => {
    listData = { ...shopDesk(), desk: "dispatch", categories: ["route", "idling"] };
    const { w } = await mountAt("/loads/follow-ups?category=idling", "dispatch");
    expect(asked.at(-1)).toEqual({ desk: "dispatch", category: "idling" });
    expect(w.find("[data-follow-up-list]").exists()).toBe(true);
    expect(w.find("[data-test=idle-stops]").exists()).toBe(false);
  });

  it("never offers the Idle stops tab on dispatch's desk — `/api/idle/episodes` asks the shop's screen", async () => {
    listData = { ...shopDesk(), desk: "dispatch", categories: ["route", "idling"] };
    const { w } = await mountAt("/loads/follow-ups?category=idle_stops", "dispatch");
    expect(asked.at(-1)?.category).toBe("all");
    expect(w.findAll("[role=tab]").filter((t) => t.text().startsWith("Idle stops"))).toHaveLength(0);
    expect(w.find("[data-test=idle-stops]").exists()).toBe(false);
  });
});
