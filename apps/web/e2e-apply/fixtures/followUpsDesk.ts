import type { Page } from "@playwright/test";
import { ORIGIN } from "../stubApi";

/**
 * The follow-up desk, stubbed, for `followUps.viewports.spec.ts` (WARNING-DESK-V2-PLAN D-WD38). Lane C's own
 * fixture file (§4.1): `stubApi.ts` is every spec's and is not edited for one page.
 *
 * Raw JSON, as the API answers. The signed-in session is `assistantDock.spec.ts`'s: the app only decodes its
 * token, the API verifies it. Twelve lines, so the list is long enough to scroll on a phone and to page on
 * a desk; every one actable, so an open line shows its footer.
 */
const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const exp = Math.floor(Date.now() / 1000) + 365 * 86400;
const ACCESS = `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url({ sub: "u-admin", email: "admin@e2e.test", org_id: "org-e2e", user_role: "admin", exp })}.e2e`;
const SESSION = {
  access_token: ACCESS, refresh_token: "e2e-refresh", token_type: "bearer", expires_in: 365 * 86400, expires_at: exp,
  user: { id: "u-admin", email: "admin@e2e.test", aud: "authenticated", app_metadata: { provider: "email" }, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" },
};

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

const warning = (i: number) => ({
  id: `00000000-0000-4000-8000-0000000001${String(i + 10)}`, source: "atis", label: "ATIS lamp on 34 min",
  happenedAt: new Date(Date.parse("2026-11-28T18:00:00Z") - i * 7_200_000).toISOString(), endedAt: null, stillActive: false,
  unitName: "R535973", driverName: null, samsaraUrl: "https://cloud.samsara.com/o/1/fleet/x", videoEventId: null, coachingState: null, routeMap: false,
});

function detail(id: string) {
  const l = LINES.find((x) => x.id === id) ?? LINES[0]!;
  return {
    line: l,
    script: { say: "Samsara shows the tire-pressure lamp on your trailer keeps coming on. A tire may be losing air.", ask: "At your next stop, can you check the trailer tires and tell me which one is low?" },
    canAct: true,
    warnings: [0, 1, 2, 3, 4].map(warning),
    actions: [],
    history: [],
    communications: id === LINE_IDS[0] ? MESSAGES : [],
    run: id === LINE_IDS[0] ? RUN : null,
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
export async function stubFollowUpsDesk(page: Page): Promise<{ unstubbed: string[] }> {
  const unstubbed: string[] = [];
  await page.addInitScript((s) => localStorage.setItem("sb-example-auth-token", s), JSON.stringify(SESSION));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === ORIGIN && !url.pathname.startsWith("/api/")) return route.continue();
    const one = /^\/api\/follow-ups\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (one) return route.fulfill({ json: detail(one[1]!) });
    if (url.pathname === "/api/follow-ups") {
      return route.fulfill({ json: { lines: LINES, categories: ["maintenance", "safety", "compliance", "route"], counts: { maintenance: 6, safety: 6, compliance: 0, route: 0 }, closedLimit: 200 } });
    }
    if (url.pathname === "/api/follow-ups/assignees") return route.fulfill({ json: { people: [{ id: "00000000-0000-4000-8000-0000000000b1", name: "Mira Desk" }] } });
    if (url.pathname === "/api/me") return route.fulfill({ json: { fullName: "E2E Admin", surfaces: {}, permissions: null } });
    if (url.pathname === "/rest/v1/org_modules") {
      return route.fulfill({ json: ["maintenance", "dispatch"].map((module_key) => ({ module_key, enabled: true, config: {} })) });
    }
    if (url.origin === ORIGIN || url.pathname.startsWith("/rest/v1/")) return route.fulfill({ json: [] });
    unstubbed.push(url.href);
    return route.abort();
  });
  return { unstubbed };
}
