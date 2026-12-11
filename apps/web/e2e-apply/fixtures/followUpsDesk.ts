import type { Page } from "@playwright/test";
import { ORIGIN } from "../stubApi";

/**
 * The follow-up desk, stubbed, for `followUps.viewports.spec.ts` (WARNING-DESK-V2-PLAN D-WD38). Lane C's own
 * fixture file (§4.1): `stubApi.ts` is every spec's and is not edited for one page.
 *
 * Raw JSON, as the API answers. The signed-in session is `assistantDock.spec.ts`'s: the app only decodes its
 * token, the API verifies it. Twelve lines, so the list is long enough to scroll on a phone and to page on
 * a desk; every one actable, so an open line shows its footer.
 *
 * ORC-C4 (D-ORC41): the list answer names its desk and, for an on-call role, the other desks' urgent count;
 * `?category=on_call` answers the one urgent maintenance case, read-only to a safety manager, and
 * `?category=idling` the idling playbook's case — on dispatch's desk since D-ORC92 — and `/api/idle/episodes` the
 * watched stops, which the shop's desk shows under its own Idle stops tab.
 */
const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const exp = Math.floor(Date.now() / 1000) + 365 * 86400;
export type DeskRole = "admin" | "safety_manager";
function sessionFor(role: DeskRole) {
  const access = `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url({ sub: `u-${role}`, email: `${role}@e2e.test`, org_id: "org-e2e", user_role: role, exp })}.e2e`;
  return {
    access_token: access, refresh_token: "e2e-refresh", token_type: "bearer", expires_in: 365 * 86400, expires_at: exp,
    user: { id: `u-${role}`, email: `${role}@e2e.test`, aud: "authenticated", app_metadata: { provider: "email" }, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" },
  };
}

export const RUN_ID = "00000000-0000-4000-8000-0000000002a0";
export const LINE_IDS = Array.from({ length: 12 }, (_, i) => `00000000-0000-4000-8000-0000000000${String(i + 10)}`);

const line = (id: string, i: number) => ({
  id, ruleKey: i % 2 ? "atis" : "safety_other", ruleLabel: i % 2 ? "Trailer tire losing air (ATIS lamp)" : "Repeated driving events", windowDays: 7,
  category: i % 2 ? "maintenance" : "safety", severity: i === 0 ? "high" : "normal", status: "new", outcome: null,
  subjectKind: i % 2 ? "trailer" : "driver", subjectName: i % 2 ? `R53597${i}` : `Driver ${i}`, inRoster: true,
  truck: { id: null, number: String(1200 + i) }, trailer: i % 2 ? { id: null, number: `R53597${i}` } : null,
  driver: { id: null, name: `MIKE JOHNSON ${i % 4}`, phone: "+15555550123", source: "samsara" },
  warningCount: 3 + i, firstAt: "2026-11-27T10:00:00Z", lastAt: new Date(Date.parse("2026-11-28T20:00:00Z") - i * 3_600_000).toISOString(),
  contactedAt: null, closedAt: null, mine: false, looksFixed: false, warnedAgain: false, version: 1,
  assignee: null, dueAt: null, callBackDue: false, cantReach: false, snoozedUntil: null, snoozeReason: null, snoozed: false, outcomeCode: null,
  // Four drivers, three lines each, so By driver has one call that covers several problems (D-WD26).
  personKey: `samsara:driver-${i % 4}`,
  // The case (ORC-C2b, D-ORC9). The first line is a playbook's case whose run ran out of attempts, so it is
  // red for that and took its first rung at once (ORC-C3, `followUps.case.spec.ts`); the rest are Samsara
  // rule lines, waiting.
  ...(i === 0
    ? { colour: "red", colourReason: "attempts_exhausted", source: { kind: "idle_episode", id: "00000000-0000-4000-8000-0000000002e0" }, runId: RUN_ID, escalationLevel: 1, escalatedAt: "2026-11-28T19:30:00Z" }
    : { colour: "yellow", colourReason: "waiting", source: null, runId: null, escalationLevel: 0, escalatedAt: null }),
  closedByPolicy: null,
});
const LINES = LINE_IDS.map(line);

/** The shop's one URGENT case, which an on-call safety manager sees under On call (Q-ORC12). */
export const URGENT_ID = "00000000-0000-4000-8000-0000000000e9";
const URGENT = {
  ...line(URGENT_ID, 1), ruleKey: "lamp_stop", ruleLabel: "Stop lamp on", category: "maintenance", severity: "urgent", subjectKind: "truck",
  subjectName: "1299", trailer: null, truck: { id: null, number: "1299" }, colour: "red", colourReason: "critical", personKey: "samsara:driver-9",
};
/**
 * The idling playbook's case (`play:idling`), titled from its rule key as the API does. Its run is the AI worker's
 * (`WORKER_RUN`, ORC-C5), which handed it to a person: red `worker_escalated`, rung 1 taken at once.
 */
export const IDLING_ID = "00000000-0000-4000-8000-0000000000e8";
export const WORKER_RUN_ID = "00000000-0000-4000-8000-0000000002a2";
const IDLING = {
  ...line(IDLING_ID, 1), ruleKey: "play:idling", ruleLabel: "Automatic check · idling", category: "idling", subjectKind: "truck",
  subjectName: "1207", trailer: null, truck: { id: null, number: "1207" }, personKey: "samsara:driver-7",
  colour: "red", colourReason: "worker_escalated", source: { kind: "idle_episode", id: "00000000-0000-4000-8000-0000000006a1" }, runId: WORKER_RUN_ID,
  escalationLevel: 1, escalatedAt: "2026-11-28T19:31:00Z",
};
/**
 * An idling case whose driver cannot be texted (ORC-C5b; D-ORC56, D-ORC92): its run texted once, then the driver
 * opted out of idle messages, so the run is held `opted_out` and the case is RED `needs_call` — a dispatcher calls.
 */
export const NEEDS_CALL_ID = "00000000-0000-4000-8000-0000000000e6";
const NEEDS_CALL_RUN_ID = "00000000-0000-4000-8000-0000000002a3";
const NEEDS_CALL = {
  ...line(NEEDS_CALL_ID, 3), ruleKey: "play:idling", ruleLabel: "Automatic check · idling", category: "idling", subjectKind: "truck",
  subjectName: "1215", trailer: null, truck: { id: null, number: "1215" }, personKey: "samsara:driver-3",
  colour: "red", colourReason: "needs_call", source: { kind: "idle_episode", id: "00000000-0000-4000-8000-0000000006a2" }, runId: NEEDS_CALL_RUN_ID,
};
/**
 * A SAFETY case whose run holds a text for a person (Q-ORC23): the safety desk's managers decide it. Its run is
 * `HELD_RUN`, waiting in `awaiting_confirm` on one `messaging.message_driver` action.
 */
export const HELD_ID = "00000000-0000-4000-8000-0000000000e7";
export const HELD_ACTION = "00000000-0000-4000-8000-0000000005a1";
const HELD = {
  ...line(HELD_ID, 2), ruleKey: "play:seatbelt", ruleLabel: "Automatic check · seatbelt", category: "safety", colour: "yellow", colourReason: "waiting",
  runId: "00000000-0000-4000-8000-0000000002a1",
};
/**
 * A shop's bills handed to a person (lane B audit B#3, 0770): the bills worker's case on truck 1203, which a second
 * bill that day joined — so its drawer lists both, one card each, and the refused file says it was not kept.
 */
export const BILLS_ID = "00000000-0000-4000-8000-0000000000e5";
export const BILL_IDS = ["00000000-0000-4000-8000-0000000007b1", "00000000-0000-4000-8000-0000000007b2"];
const BILLS_LINE = {
  ...line(BILLS_ID, 3), ruleKey: "play:repair_bills", ruleLabel: "Automatic check · repair bills", category: "maintenance",
  subjectKind: "truck", subjectName: "1203", trailer: null, colour: "yellow", colourReason: "waiting", runId: null,
};
const BILLS = [
  { id: BILL_IDS[0], fileName: "INV-48213.pdf", mailbox: "bills@example.test", receivedAt: "2026-12-10T14:05:00Z",
    reason: "No open work order for this truck at this shop", invoiceNumber: "48213", total: "$1,284.62", vendorName: "Example Truck Repair", hasFile: true },
  { id: BILL_IDS[1], fileName: "image001.png", mailbox: "bills@example.test", receivedAt: "2026-12-10T16:40:00Z",
    reason: "The file could not be opened as a bill (too small, too many pages, locked, or not a PDF or photo)",
    invoiceNumber: null, total: null, vendorName: null, hasFile: false },
];

const DESK_CATEGORIES: Record<string, string[]> = { maintenance: ["maintenance"], safety: ["safety", "compliance"], dispatch: ["route", "idling"] };

/** One watched idle stop (IDLE-TEXTS IT4), as `/api/idle/episodes` answers. */
const STOPS = {
  mode: "watch", truncated: false,
  episodes: [
    { id: "00000000-0000-4000-8000-0000000006a1", unit: "1207", driverName: "MIKE JOHNSON 7", driverPhone: null, state: "IL", lat: 42, lng: -88,
      idleSince: "2026-11-28T18:00:00Z", endedAt: null, endReason: null, idleMinutes: 40, decision: "would_text", holdReason: null, samsaraIncidentUrl: null, texts: [] },
  ],
};

function list(url: URL, role: DeskRole) {
  const desk = url.searchParams.get("desk") ?? "maintenance";
  const category = url.searchParams.get("category") ?? "all";
  const lines = category === "on_call" ? [URGENT] : category === "idling" ? [IDLING, NEEDS_CALL] : LINES;
  const categories = role === "safety_manager" ? (desk === "safety" ? DESK_CATEGORIES.safety! : []) : DESK_CATEGORIES[desk]!;
  // Q-ORC12: the on-call roles see the other desks' urgent cases on the safety desk.
  const onCall = desk === "safety" ? 1 : null;
  return { lines, desk, categories, onCall, counts: { maintenance: 6, idling: 1, safety: 6, compliance: 0, route: 0 }, closedLimit: 200 };
}

const warning = (i: number) => ({
  id: `00000000-0000-4000-8000-0000000001${String(i + 10)}`, source: "atis", label: "ATIS lamp on 34 min",
  happenedAt: new Date(Date.parse("2026-11-28T18:00:00Z") - i * 7_200_000).toISOString(), endedAt: null, stillActive: false,
  unitName: "R535973", driverName: null, samsaraUrl: "https://cloud.samsara.com/o/1/fleet/x", videoEventId: null, coachingState: null, routeMap: false,
});

function detail(id: string, role: DeskRole) {
  const l = [...LINES, URGENT, IDLING, HELD, NEEDS_CALL, BILLS_LINE].find((x) => x.id === id) ?? LINES[0]!;
  return {
    line: l,
    script: { say: "Samsara shows the tire-pressure lamp on your trailer keeps coming on. A tire may be losing air.", ask: "At your next stop, can you check the trailer tires and tell me which one is low?" },
    // A safety manager reads another desk's urgent case and acts on none of it (D-ORC41).
    canAct: !(role === "safety_manager" && l.category !== "safety" && l.category !== "compliance"),
    warnings: [0, 1, 2, 3, 4].map(warning),
    actions: [],
    history: [],
    communications: id === LINE_IDS[0] ? MESSAGES : [],
    bills: id === BILLS_ID ? BILLS : [],
    run: id === LINE_IDS[0] ? RUN : id === HELD_ID ? HELD_RUN : id === IDLING_ID ? WORKER_RUN : id === NEEDS_CALL_ID ? NEEDS_CALL_RUN : null,
    holdLabels: id === LINE_IDS[0] || id === IDLING_ID ? { counting: "Counting the idle minutes" } : {},
  };
}

/**
 * The run working the first case (ORC-K4a's timeline, as `GET /api/follow-ups/:id` sends it): it noticed the
 * stop, counted for three minutes, texted, and on its last attempt was held `attempts_exhausted`.
 */
const step = (n: number, kind: string, outcome: string, holdReason: string | null, at: string) => ({
  id: `00000000-0000-4000-8000-0000000004${String(n).padStart(2, "0")}`, kind, outcome, holdReason, stepKey: kind, attempt: 1,
  mode: "act", principal: "policy:idling", actionId: null, createdAt: at, detail: {},
});
const RUN = {
  run: {
    id: RUN_ID, playbookKey: "idling", playbookVersion: 1, state: "held", outcome: null, reason: "attempts_exhausted",
    dueAt: "2026-11-28T19:00:00Z", createdAt: "2026-11-28T18:57:00Z", endedAt: "2026-11-28T19:45:00Z",
  },
  steps: [
    step(1, "detect", "done", null, "2026-11-28T18:57:00Z"),
    step(2, "verify", "held", "counting", "2026-11-28T18:58:00Z"),
    step(3, "verify", "held", "counting", "2026-11-28T18:59:00Z"),
    step(4, "verify", "held", "counting", "2026-11-28T19:00:00Z"),
    step(5, "act", "acted", null, "2026-11-28T19:00:00Z"),
    step(6, "wait", "done", null, "2026-11-28T19:00:00Z"),
  ],
  truncated: false,
};

const HELD_RUN = {
  run: {
    id: HELD.runId, playbookKey: "seatbelt", playbookVersion: 1, state: "awaiting_confirm", outcome: null, reason: null,
    dueAt: "2026-11-28T19:00:00Z", createdAt: "2026-11-28T18:57:00Z", endedAt: null,
  },
  steps: [
    step(1, "detect", "done", null, "2026-11-28T18:57:00Z"),
    { ...step(2, "act", "awaiting_confirm", null, "2026-11-28T18:58:00Z"), mode: "confirm", principal: "policy:seatbelt", actionId: HELD_ACTION, detail: { capability: "messaging.message_driver" } },
  ],
  truncated: false,
};

/**
 * The AI worker's run on the idling case (ORC-W1's steps, as `readRunTimeline` sends them with each worker step's
 * `worker` record, ORC-C5): turn 1 read three facts, texted and chose to wait; turn 2's model call failed and the
 * standard rule stood in; turn 3 read the truck again and handed the stop to a person.
 */
type Worker = Record<"round" | "tool" | "toolKind" | "factCount" | "heldBy" | "capability" | "decision" | "fallback", unknown>;
const W: Worker = { round: null, tool: null, toolKind: null, factCount: null, heldBy: null, capability: null, decision: null, fallback: null };
const wstep = (n: number, kind: string, outcome: string, at: string, worker: Partial<Worker> | null, holdReason: string | null = null) => ({
  ...step(n, kind, outcome, holdReason, at), mode: "watch", worker: worker && { ...W, ...worker },
});
const readTool = (n: number, tool: string, at: string) => wstep(n, "tool", "done", at, { tool, toolKind: "read", factCount: 2 });
const WORKER_RUN = {
  run: {
    id: WORKER_RUN_ID, playbookKey: "idling", playbookVersion: 3, state: "held", outcome: null, reason: "worker_escalated",
    dueAt: "2026-11-28T19:30:00Z", createdAt: "2026-11-28T18:57:00Z", endedAt: "2026-11-28T19:30:05Z",
  },
  steps: [
    wstep(1, "detect", "done", "2026-11-28T18:57:00Z", null),
    wstep(2, "verify", "held", "2026-11-28T18:58:00Z", null, "counting"),
    wstep(3, "verify", "held", "2026-11-28T18:59:00Z", null, "counting"),
    wstep(4, "turn", "done", "2026-11-28T19:00:00Z", { round: 1 }),
    readTool(5, "vehicle_now", "2026-11-28T19:00:01Z"),
    readTool(6, "driver_on_truck", "2026-11-28T19:00:01Z"),
    readTool(7, "weather_at_truck", "2026-11-28T19:00:02Z"),
    wstep(8, "tool", "done", "2026-11-28T19:00:03Z", { tool: "messaging_notify_driver", toolKind: "action", capability: "messaging.notify_driver" }),
    // As production wrote it (2026-12-05): Shadow asked the executor, which would have said no (D-ORC110).
    { ...wstep(9, "act", "would_act", "2026-11-28T19:00:03Z", null), detail: { capability: "messaging.notify_driver", wouldStop: "no_executor" } },
    wstep(10, "decide", "done", "2026-11-28T19:00:04Z", { decision: { outcome: "waiting", summary: "Idling 40 minutes at 72°F with no load stop; texted the driver to shut down.", reason: null } }),
    wstep(11, "wait", "done", "2026-11-28T19:00:04Z", null),
    wstep(12, "fallback", "done", "2026-11-28T19:15:00Z", { fallback: { reason: "api_error", acted: false } }),
    wstep(13, "recheck", "done", "2026-11-28T19:15:01Z", null),
    wstep(14, "turn", "done", "2026-11-28T19:30:00Z", { round: 1 }),
    readTool(15, "vehicle_now", "2026-11-28T19:30:01Z"),
    wstep(16, "decide", "done", "2026-11-28T19:30:02Z", { factCount: 1, decision: { outcome: "escalate", summary: "Still idling 70 minutes, no reply to the text.", reason: "No reply 30 minutes after the text and the engine is still on." } }),
    wstep(17, "escalate", "held", "2026-11-28T19:30:02Z", null, "worker_escalated"),
  ],
  truncated: false,
};

/** `NEEDS_CALL`'s run (`on`): it texted, the driver opted out, and the next send was held `opted_out` (runner.ts). */
const NEEDS_CALL_RUN = {
  run: {
    id: NEEDS_CALL_RUN_ID, playbookKey: "idling", playbookVersion: 3, state: "held", outcome: null, reason: "opted_out",
    dueAt: "2026-11-28T19:15:00Z", createdAt: "2026-11-28T18:57:00Z", endedAt: "2026-11-28T19:15:01Z",
  },
  steps: [
    wstep(1, "detect", "done", "2026-11-28T18:57:00Z", null),
    { ...wstep(2, "act", "acted", "2026-11-28T19:00:00Z", null), mode: "act", detail: { capability: "messaging.notify_driver" } },
    wstep(3, "wait", "done", "2026-11-28T19:00:01Z", null),
    { ...wstep(4, "verify", "held", "2026-11-28T19:15:01Z", null, "opted_out"), mode: "act", detail: { capability: "messaging.notify_driver" } },
  ],
  truncated: false,
};

/** The case's messages (ORC-C3, D-ORC17), as `GET /api/follow-ups/:id` sends them: newest first, status derived. */
const MESSAGES = [
  {
    id: "00000000-0000-4000-8000-0000000003c3", channel: "sms", direction: "inbound", address: "+15555550123", tagged: false, subject: null,
    excerpt: "Parked at the shipper, engine off now.", author: "MIKE JOHNSON 0", at: "2026-11-28T19:40:00Z", status: "replied", statusAt: "2026-11-28T19:40:00Z",
  },
  {
    id: "00000000-0000-4000-8000-0000000003c2", channel: "sms", direction: "outbound", address: "+15555550123", tagged: true, subject: null,
    excerpt: "Truck 1200 has idled 40 minutes. Please shut the engine off if you are parked.", author: "Automatic check · idling", at: "2026-11-28T19:20:00Z", status: "failed", statusAt: "2026-11-28T19:21:00Z",
  },
  {
    id: "00000000-0000-4000-8000-0000000003c1", channel: "driver_app", direction: "outbound", address: null, tagged: true, subject: null,
    excerpt: "Truck 1200 has idled 20 minutes. Please shut the engine off if you are parked.", author: "Automatic check · idling", at: "2026-11-28T19:00:00Z", status: "read", statusAt: "2026-11-28T19:04:00Z",
  },
];

/** Signs in and answers every request the desk and the shell make. Returns the requests nobody answered. */
export async function stubFollowUpsDesk(page: Page, { role = "admin" }: { role?: DeskRole } = {}): Promise<{ unstubbed: string[]; decisions: string[] }> {
  const unstubbed: string[] = [];
  /** Every `POST /api/ops/actions/:id/confirm|reject` the page sent, as `<id>/<decision>` (Q-ORC23). */
  const decisions: string[] = [];
  await page.addInitScript((s) => localStorage.setItem("sb-example-auth-token", s), JSON.stringify(sessionFor(role)));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === ORIGIN && !url.pathname.startsWith("/api/")) return route.continue();
    if (/^\/api\/follow-ups\/[0-9a-f-]{36}\/bills\/[0-9a-f-]{36}\/file$/.test(url.pathname)) {
      return route.fulfill({ status: 200, contentType: "application/pdf", body: "%PDF-1.7 e2e bill" });
    }
    const one = /^\/api\/follow-ups\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (one) return route.fulfill({ json: detail(one[1]!, role) });
    if (url.pathname === "/api/follow-ups") return route.fulfill({ json: list(url, role) });
    const decided = /^\/api\/ops\/actions\/([0-9a-f-]{36})\/(confirm|reject)$/.exec(url.pathname);
    if (decided && route.request().method() === "POST") {
      decisions.push(`${decided[1]}/${decided[2]}`);
      return route.fulfill({ json: { actionStatus: "pending", runState: "scheduled", approvals: 1, approvalsNeeded: 1 } });
    }
    if (url.pathname === "/api/idle/episodes") return route.fulfill({ json: STOPS });
    if (url.pathname === "/api/follow-ups/assignees") return route.fulfill({ json: { people: [{ id: "00000000-0000-4000-8000-0000000000b1", name: "Mira Desk" }] } });
    if (url.pathname === "/api/me") return route.fulfill({ json: { fullName: "E2E Admin", surfaces: {}, permissions: null } });
    if (url.pathname === "/rest/v1/org_modules") {
      return route.fulfill({ json: ["maintenance", "dispatch"].map((module_key) => ({ module_key, enabled: true, config: {} })) });
    }
    if (url.origin === ORIGIN || url.pathname.startsWith("/rest/v1/")) return route.fulfill({ json: [] });
    unstubbed.push(url.href);
    return route.abort();
  });
  return { unstubbed, decisions };
}
