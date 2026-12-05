import type { Page } from "@playwright/test";
import type { OperationsOverview, OpsPlaybookList, OpsPlaybookSettingsView, OpsReviewItem, OpsReviewSample } from "@silvicom/shared";
import { ORIGIN } from "./stubApi";

/**
 * Settings › Automations (ORC-R2b, ORC-R5b), Review decisions (ORC-R2b) and the Operations page (ORC-R2), stubbed. Lane R's own
 * fixture (`e2e-apply/operations*`, plan §8.2): `stubApi.ts` is every spec's and is not edited for one page.
 *
 * Raw JSON, as `/api/ops` answers, typed against lane K's contracts so a shape that drifts fails the build
 * rather than the browser. The signed-in session is the follow-up desk's: an admin, whose token the app only
 * decodes. Every request is recorded with its parsed body, so a spec asserts what the page SENT.
 */
const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const exp = Math.floor(Date.now() / 1000) + 365 * 86400;
const ACCESS = `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url({ sub: "u-admin", email: "admin@e2e.test", org_id: "org-e2e", user_role: "admin", exp })}.e2e`;
const SESSION = {
  access_token: ACCESS, refresh_token: "e2e-refresh", token_type: "bearer", expires_in: 365 * 86400, expires_at: exp,
  user: { id: "u-admin", email: "admin@e2e.test", aud: "authenticated", app_metadata: { provider: "email" }, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" },
};

export const TRUCK_IDS = Array.from({ length: 6 }, (_, i) => `00000000-0000-4000-8000-0000000007${String(i + 10)}`);
const TRUCKS = TRUCK_IDS.map((id, i) => ({
  id, org_id: "org-e2e", unit_number: String(1200 + i), make: "Freightliner", model: "Cascadia", year: 2024 + (i % 3), plate: null,
  status: "active", winding_down: false,
}));

/** Idling in Shadow (D-ORC50), on no truck yet: the switch's first state on a carrier. */
export const SHADOW_VIEW: OpsPlaybookSettingsView = {
  playbook: { key: "idling", version: 1, actions: ["messaging.message_driver"], ceiling: "act", declared: { limits: { perDriverPerDay: 3, perOrgPerDay: 600 }, escalation: [] } },
  settings: { mode: "watch", saved: true, pilotVehicleIds: [], holdoutVehicleIds: [], pilotAll: false, limits: null, escalationMinutes: null, updatedAt: "2026-12-01T15:00:00Z" },
  orgCap: null,
  global: { disabled: false, reason: null },
  effective: { mode: "watch", limits: { perDriverPerDay: 3, perOrgPerDay: 600 }, escalation: { rungs: [], source: "declared", ignored: null } },
  switch: { position: "shadow", raiseNeedsFreshSignIn: true },
  aiToday: { playbookMicroUsd: 840_000, orgMicroUsd: 840_000, ceilingMicroUsd: 25_000_000 },
  week: { from: "2026-11-28", to: "2026-12-04", closedAlone: 12, closedLegit: 3, escalated: 2, reopened: 1, fallbackTurns: 1, aiCostMicroUsd: 4_210_000 },
};

/** `GET /api/ops/playbooks` (ORC-K6): the runner's list, idling alone, for the Automations card (ORC-R5b). */
export const PLAYBOOKS: OpsPlaybookList = {
  playbooks: [{ key: "idling", version: 1, label: "Idling", caseCategory: "idling", reviewSection: "maintenance", effectiveMode: "watch", canConfigure: true, canReview: true }],
};

export const RUN_ID = "00000000-0000-4000-8000-0000000008a0";
const item = (n: number, over: Partial<OpsReviewItem> = {}): OpsReviewItem => ({
  runId: RUN_ID, runCreatedAt: "2026-12-02T15:00:00.000Z", stepKey: `act_${n}`, attempt: 1, version: 1, decision: "act", outcome: "would_act",
  holdReason: null, at: `2026-12-02T15:${String(10 + n)}:00.000Z`, why: "sampled",
  facts: { unitNumber: String(1200 + n), idleMinutes: 20 + n, open: true, gate: { airTempF: 41, hasApu: false, stops: [] } }, factsOmittedBytes: null,
  myVerdict: null, reviewers: 0, ownApproval: false, ...over,
});
export const SAMPLE: OpsReviewSample = {
  playbook: "idling", day: "2026-12-02", seed: "org-e2e|idling|2026-12-02", section: "maintenance", holdLabels: {}, truncated: false,
  items: [item(1), item(2), item(3, { decision: "hold", outcome: "held", holdReason: "at_yard" })],
};

const NO_CASES = { green: 0, yellow: 0, red: 0, gray: 0 };
/** The Operations page (ORC-R2): idling in Confirm on a pilot, three prepared actions waiting, a late feed pausing it. */
export const OVERVIEW: OperationsOverview = {
  day: "2026-12-03",
  global: { disabled: false, reason: null },
  orgCap: null,
  playbooks: [{
    key: "idling", version: 2, label: "Idling", caseCategory: "idling", mode: "confirm",
    pilot: { vehicles: 3, all: false }, holdout: { vehicles: 3 },
    today: { runs: 18, wouldAct: 0, acted: 6, held: 2 }, awaitingConfirm: 3,
    harmBreaker: { lowered: false, lastTrippedAt: null }, sources: ["samsara_idle", "samsara_positions"],
  }],
  cases: [
    { category: "maintenance", colours: { ...NO_CASES, red: 1, yellow: 4 } },
    { category: "idling", colours: { ...NO_CASES, yellow: 3, gray: 1 } },
    { category: "safety", colours: NO_CASES },
    { category: "compliance", colours: NO_CASES },
    { category: "route", colours: { ...NO_CASES, green: 1 } },
  ],
  connectors: [
    { source: "samsara_positions", feed: "positions", label: "Live truck positions", state: "late", ageMinutes: 42, targetMinutes: 15, lastSuccessAt: "2026-12-03T14:18:00Z", lead: "Live truck positions last arrived 42 minutes ago.", breakerOpen: true, readBy: ["idling"] },
    { source: "samsara_idle", feed: "idle", label: "Idle time", state: "fresh", ageMinutes: 4, targetMinutes: 60, lastSuccessAt: "2026-12-03T14:56:00Z", lead: "Idle time last arrived 4 minutes ago.", breakerOpen: false, readBy: ["idling"] },
  ],
};

export interface OpsCall { method: string; path: string; body: unknown }

/** Signs in and answers every request the three pages and the shell make. */
export async function stubOperations(page: Page, opts: { view?: OpsPlaybookSettingsView; sample?: OpsReviewSample; overview?: OperationsOverview } = {}): Promise<{ calls: OpsCall[]; unstubbed: string[] }> {
  const calls: OpsCall[] = [];
  const unstubbed: string[] = [];
  const sample = structuredClone(opts.sample ?? SAMPLE);
  await page.addInitScript((s) => localStorage.setItem("sb-example-auth-token", s), JSON.stringify(SESSION));
  await page.route("**/*", (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === ORIGIN && !url.pathname.startsWith("/api/")) return route.continue();
    if (url.pathname.startsWith("/api/ops/")) calls.push({ method: req.method(), path: `${url.pathname}${url.search}`, body: req.postDataJSON() ?? null });
    if (url.pathname === "/api/operations/overview") return route.fulfill({ json: opts.overview ?? OVERVIEW });
    if (url.pathname === "/api/ops/playbooks") return route.fulfill({ json: PLAYBOOKS });
    if (url.pathname === "/api/ops/playbooks/idling/settings") return route.fulfill({ json: opts.view ?? SHADOW_VIEW });
    if (url.pathname === "/api/ops/reviews/sample") return route.fulfill({ json: sample });
    if (url.pathname === "/api/ops/reviews" && req.method() === "POST") {
      // The server's next answer carries the caller's newest verdict, as `readReviewDetails` does.
      const b = req.postDataJSON() as { stepKey: string; verdict: OpsReviewItem["myVerdict"] };
      for (const i of sample.items) if (i.stepKey === b.stepKey) Object.assign(i, { myVerdict: b.verdict, reviewers: i.reviewers + 1 });
      return route.fulfill({ json: { reviewId: "00000000-0000-4000-8000-0000000008f1", demoted: false } });
    }
    if (url.pathname === "/rest/v1/vehicles") return route.fulfill({ json: TRUCKS });
    if (url.pathname === "/api/me") return route.fulfill({ json: { fullName: "E2E Admin", surfaces: {}, permissions: null } });
    if (url.pathname === "/rest/v1/org_modules") return route.fulfill({ json: ["maintenance", "dispatch"].map((module_key) => ({ module_key, enabled: true, config: {} })) });
    if (url.origin === ORIGIN || url.pathname.startsWith("/rest/v1/")) return route.fulfill({ json: [] });
    unstubbed.push(url.href);
    return route.abort();
  });
  return { calls, unstubbed };
}
