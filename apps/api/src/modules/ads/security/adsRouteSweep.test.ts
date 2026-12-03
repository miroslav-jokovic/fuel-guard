import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ADS_CAMPAIGN_WORKERS, launchMissingLines, type AuthContext } from "@silvicom/shared";
import { createApp } from "../../../app.js";
import { loadEnv } from "../../../env.js";
import { seal, secretAad } from "../../../lib/secretBox.js";
import { STEP_UP_TOKEN_HEADER, mintStepUpToken } from "../../../lib/stepUpToken.js";
import { postgrestFixture, type FixtureRow } from "../../../testing/postgrestFixture.js";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../../testing/httpServer.js";
import { everyRoute } from "../../../testing/routeWalk.js";
import { LIVE_SETTINGS } from "../../../testing/adsWorld.js";
import { HIGGSFIELD_KEY_PURPOSE } from "../creative/higgsfield/higgsfieldKey.js";
import { metaPageTokenPurpose, metaTokenPurpose, stopSimulatorForTests } from "../platforms/registry.js";

/**
 * Security L3, two rows of §4R's "Security (all)" (ADS-AGENT-BUILD-WORKFLOW; G-sec, 2026-11-05), over ONE sweep:
 * every `/api/ads` route the real app serves, called once by an admin with a fresh sign-in, against a database
 * holding TWO carriers. The route list is the app's own (`testing/routeWalk.ts`): a route this sweep does not
 * call fails it, so a new door cannot skip the scrape.
 *
 *   · a token in an API response — every body is scraped for the Meta system-user token, the Page token, the
 *     Higgsfield key, the app secret, the sealing key, each sealed ciphertext, and the two sealed columns' names.
 *     Meta, stubbed at `fetch`, echoes the token it was sent inside its error messages, which is the case
 *     `MetaGraph.scrub` exists for; the Connect and Test answers carry those messages in their report.
 *   · a cross-org read — the other carrier's rows sit in every table the routes read, and the fixture applies
 *     filters as PostgREST does (`postgrestFixture`), so a query that forgets `org_id` hands their ids back and
 *     the scrape of every body finds them. `expectOrgScoped` then holds every query and write to this org,
 *     which also catches a forgotten filter on a read by id that would have returned nothing to see.
 * L2 pinned each door by hand; this is the same question asked of all of them at once.
 */

const holder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => holder.client }));

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const OTHER = "5b6c7d8e-9f00-4a1b-8c2d-3e4f5a6b7c8d";
const SEALING_KEY = Buffer.alloc(32, 7).toString("base64");
const APP_SECRET = "app-secret-0d9e8f7a6b5c4d3e2f1a";
// A non-production host (the test process) with this carrier's account on its sandbox allowlist (D-AD8): Connect and
// Launch then also read the account's payment method from Meta, which the stub answers with none.
const env = loadEnv({ NODE_ENV: "test", SECRETS_ENCRYPTION_KEY: SEALING_KEY, META_APP_SECRET: APP_SECRET, META_SANDBOX_AD_ACCOUNT_IDS: "act_100100" } as NodeJS.ProcessEnv);

/** The credentials, each unmistakable in a body. */
const TOKEN = "EAAGsystemusertokenAAAA1111222233334444";
const PAGE_TOKEN = "EAAGpagetokenBBBB5555666677778888";
const HF_KEY = "hfkeyid:hfsecretCCCC9999000011112222";

/** Ids per org, so a body naming the other org's row is found by value. */
const idsOf = (n: number) => ({
  conn: `${n}c0e0c1a-2d3e-4f50-8a6b-7c8d9e0f1a2b`,
  hf: `${n}d0e0c1a-2d3e-4f50-8a6b-7c8d9e0f1a2b`,
  campaign: `${n}e0e0c1a-2d3e-4f50-8a6b-7c8d9e0f1a2b`,
  creative: `${n}f0e0c1a-2d3e-4f50-8a6b-7c8d9e0f1a2b`,
  approval: `${n}a0e0c1a-2d3e-4f50-8a6b-7c8d9e0f1a2b`,
  action: `${n}b0e0c1a-2d3e-4f50-8a6b-7c8d9e0f1a2b`,
  kit: `${n}10e0c1a-2d3e-4f50-8a6b-7c8d9e0f1a2b`,
  preset: `${n}20e0c1a-2d3e-4f50-8a6b-7c8d9e0f1a2b`,
  settings: `${n}30e0c1a-2d3e-4f50-8a6b-7c8d9e0f1a2b`,
  plan: `${n}40e0c1a-2d3e-4f50-8a6b-7c8d9e0f1a2b`,
  generation: `${n}50e0c1a-2d3e-4f50-8a6b-7c8d9e0f1a2b`,
  swipe: `${n}60e0c1a-2d3e-4f50-8a6b-7c8d9e0f1a2b`,
});
const MINE = idsOf(1);
const THEIRS = idsOf(2);
const T = "2026-11-05T12:00:00.000Z";
// The spend rows' hour is relative to the run, not fixed: the concepts read (`campaignConcepts`) shows only
// the last CONCEPT_WINDOW_DAYS (28) of hours, so a fixed 2026-11-05 hour fell out of that window on
// 2026-12-03 and this sweep failed on every branch while the code was unchanged. Two days back, on the hour.
const SPEND_HOUR = new Date(Math.floor((Date.now() - 2 * 86_400_000) / 3_600_000) * 3_600_000).toISOString();

function carrier(org: string, ids: ReturnType<typeof idsOf>): Record<string, FixtureRow[]> {
  const sealed = {
    token: seal(env, TOKEN, secretAad(org, metaTokenPurpose(false))),
    page: seal(env, PAGE_TOKEN, secretAad(org, metaPageTokenPurpose(false))),
    hf: seal(env, HF_KEY, secretAad(org, HIGGSFIELD_KEY_PURPOSE)),
  };
  sealedValues.push(sealed.token, sealed.page, sealed.hf);
  return {
    ads_settings_versions: [{ id: ids.settings, org_id: org, version: 1, settings: LIVE_SETTINGS, kill_switch: false, kill_reason: null, created_at: T, created_by: "u-admin", created_by_name: "Admin" }],
    ads_platform_connections: [
      { id: ids.conn, org_id: org, provider: "meta", is_sandbox: false, status: "connected", token_sealed: sealed.token, page_token_sealed: sealed.page, account_ref: "100100", page_ref: "200200", scopes: [], token_expires_on: null, last_test_at: T, last_test: null, last_error: null, created_at: T, updated_at: T },
      { id: ids.hf, org_id: org, provider: "higgsfield", is_sandbox: false, status: "connected", token_sealed: sealed.hf, page_token_sealed: null, account_ref: null, page_ref: null, scopes: [], token_expires_on: null, last_test_at: null, last_test: null, last_error: null, created_at: T, updated_at: T },
    ],
    ads_campaigns: [{ id: ids.campaign, org_id: org, name: "Drivers wanted", state: "paused", state_changed_at: T, brief_source: "recruiting_opening", brief_ref: ids.campaign, brief_snapshot: {}, connection_id: ids.conn, brand_kit_id: ids.kit, settings_version_id: ids.settings, daily_budget_cents: null, lifetime_cap_cents: null, platform_refs: {}, last_error: null, created_at: T }],
    ads_creatives: [{ id: ids.creative, org_id: org, campaign_id: ids.campaign, preset_version_id: ids.preset, brand_kit_version_id: ids.kit, supersedes_id: null, state: "ready", copy: {}, assets: [], checks: {}, regenerations: 0, last_error: null, created_at: T }],
    ads_approvals: [{ id: ids.approval, org_id: org, campaign_id: ids.campaign, kind: "launch", daily_budget_cents: 5_000, lifetime_cap_cents: 50_000, withdraws_id: null, creative_id: null, approved_by: "u-admin", approved_by_name: "Admin", created_at: T }],
    ads_actions: [{ id: ids.action, org_id: org, campaign_id: ids.campaign, approval_id: null, kind: "connection_test", status: "succeeded", created_at: T }],
    ad_brand_kits: [{ id: ids.kit, org_id: org, name: "Our kit", archived_at: null, created_at: T }],
    ad_concept_presets: [{ id: ids.preset, org_id: org, key: "P1", enabled: true, archived_at: null, created_at: T }],
    // The creative's `preset_version_id` names a VERSION row (0537); the concept read walks version → preset → key.
    ad_concept_preset_versions: [{ id: ids.preset, org_id: org, preset_id: ids.preset, version: 1, enabled: true, recipe: SWEEP_RECIPE, created_at: T, created_by: "u-admin", created_by_name: "Admin" }],
    // The spend card's read (E1c) folds these. Each carrier has an hour it paid for and a finished daily
    // check, with figures of its own, so a fold or a ledger read that lost its org filter would show it.
    ads_spend_hourly: [{ org_id: org, campaign_id: ids.campaign, hour: SPEND_HOUR, spend_cents: org === ORG ? 1_234 : 8_765, impressions: 10, clicks: 1, leads: 1 }],
    // CQ3's concept read folds these: each carrier's ad hour carries its own figure, so a fold that lost its org filter would show it.
    ads_ad_spend_hourly: [{ org_id: org, campaign_id: ids.campaign, creative_id: ids.creative, language: "en", meta_ad_id: org === ORG ? "880000000001" : "880000000002", hour: SPEND_HOUR, spend_cents: org === ORG ? 2_468 : 9_753, impressions: 20, clicks: 2, leads: 2 }],
    // V2c's plan read: each carrier's campaign has a plan with its own audience line, so a read that lost its org filter would show it.
    ads_campaign_plans: [{ id: ids.plan, org_id: org, campaign_id: ids.campaign, version: 1, plan: { audience: org === ORG ? "Our own regional drivers" : "The other carrier's drivers", audience_evidence: ["job:subject"], angles: [] }, evidence: [], author_kind: "agent", generation_id: ids.generation, author_id: null, author_name: null, created_at: T }],
    // V2r's swipe file: each carrier's entry carries its own note, so a list that lost its org filter would show it.
    ads_swipe_entries: [{ id: ids.swipe, org_id: org, kind: "page", url: "https://127.0.0.1/jobs", asset: null, note: org === ORG ? "Our own saved page" : "The other carrier's saved page", state: "read", read_attempt: 1,
      reading: [{ topic: "pay", sentence: "They pay up to $0.68 per mile.", quote: "Earn up to $0.68 per mile" }], dropped: [], last_error: null, read_at: T, created_at: T, created_by: "u-admin", created_by_name: "Admin", archived_at: null }],
    jobs: [{ id: randomUUID(), org_id: org, kind: "ads_reconcile", dedup_key: `ads_reconcile:${ids.conn}`, status: "done", started_at: org === ORG ? T : "2026-11-05T13:00:00.000Z" }],
  };
}

/** A recipe the presets route can parse (the sweep calls every ads route, the presets list included). */
const SWEEP_RECIPE = {
  name: "Sweep preset", hook_formula: "Lead with the pay figure.", copy_slots: [{ name: "hook", max_chars: 60 }, { name: "pay", max_chars: 40 }, { name: "cta", max_chars: 30 }, { name: "title", max_chars: 40 }],
  image_prompt_template: "An empty highway at {time_of_day}, no text, no logos, no lettering", image_slots: ["time_of_day"],
  overlay_slots: { headline: "hook", cta: "cta" }, platform_slots: { primary_text: "pay", headline: "title" },
  starts_from: "text_only", shows_equipment: false, shows_people: false, motion_template: null, formats: ["4:5"],
  hook_family: "pay_first", scene_family: "abstract_plate",
};

/** A plan the edit door can parse: three angles that differ in kind. */
const sweepAngle = (hook_family: string, scene_family: string) => ({ hook_family, scene_family, format: "still", idea: "Lead with the pay per mile.", proof: "The opening's own pay figure.", why: "Pay is what a driver compares first.", evidence: ["job:subject"] });
const SWEEP_PLAN = { audience: "Regional drivers who want a steady week.", audience_evidence: ["job:subject"], angles: [sweepAngle("pay_first", "cab_pov"), sweepAngle("life_first", "home_street"), sweepAngle("proof", "abstract_plate")] };

const sealedValues: string[] = [];
const tables: Record<string, FixtureRow[]> = {};
for (const [org, ids] of [[ORG, MINE], [OTHER, THEIRS]] as const) {
  for (const [name, rows] of Object.entries(carrier(org, ids))) (tables[name] ??= []).push(...rows);
}

/** Reads filter as PostgREST does; an insert keeps its rows; an update changes the rows its filters match. */
function tableOf(name: string) {
  const rows = (tables[name] ??= []);
  return (q: RecordedQuery) => {
    if (q.write?.method === "insert") {
      const added = (Array.isArray(q.write.payload) ? q.write.payload : [q.write.payload]).map((r) => ({ id: randomUUID(), created_at: T, ...(r as FixtureRow) }));
      rows.push(...added);
      // `.insert(…).select(cols)` answers those columns only, as PostgREST does — or a column the service never
      // asked for would ride out by the fixture's generosity and the scrape would blame the service.
      return postgrestFixture(added)({ ...q, ops: q.ops.filter((o) => o.method === "select") });
    }
    if (q.write?.method === "update") {
      const hit = postgrestFixture(rows)({ ...q, ops: q.ops.filter((o) => !["select", "single", "maybeSingle"].includes(o.method)) });
      for (const h of hit) Object.assign(rows.find((r) => r.id === h.id)!, q.write.payload as object);
      // PostgREST answers the rows it UPDATED, matched before the change — not the table filtered again after it,
      // which would lose a row whose update moved a filtered column (V2r's Read again moves `read_attempt`).
      const updated = hit.map((h) => rows.find((r) => r.id === h.id)!);
      return postgrestFixture(updated)({ ...q, ops: q.ops.filter((o) => ["select", "single", "maybeSingle"].includes(o.method)) });
    }
    return postgrestFixture(rows)(q);
  };
}

/**
 * Meta, at `fetch`: enough of the Graph for a connection test to save a row, and every error message carrying
 * the token it was sent — `access_token=…` is how Graph's own messages quote one.
 */
const realFetch = globalThis.fetch;
function graph(url: URL, init?: RequestInit): Response {
  const bearer = String(new Headers(init?.headers).get("authorization") ?? "").replace(/^Bearer /, "");
  const echo = (code: number) => Response.json({ error: { code, message: `(#${code}) refused for access_token=${bearer}`, fbtrace_id: "trace" } }, { status: 400 });
  const path = url.pathname.replace(/^\/v[\d.]+\//, "");
  if (path === "me") return Response.json({ id: "9001", name: "Ads system user" });
  if (path === "me/permissions") return echo(100);
  if (path.startsWith("act_")) return Response.json({ id: path, name: "Ad account", account_status: 1, currency: "USD", spend_cap: "500000", amount_spent: "0" });
  if (path === "me/accounts") return Response.json({ data: [{ id: "200200", name: "Our Page", access_token: PAGE_TOKEN, tasks: ["ADVERTISE", "MODERATE"] }] });
  return echo(200);
}

let server: Server;
let baseUrl = "";
let db: SupabaseRecorder;
const caller: AuthContext = { userId: "u-admin", email: "admin@x.test", orgId: ORG, role: "admin" };
/** Route key (as the walk names it) → status and body text. */
const answers = new Map<string, { status: number; text: string }>();

/** One call per route, with a body that reaches the handler where one is cheap to write. */
const SWEEP: Array<[string, string, unknown?]> = [
  ["GET /api/ads/settings", "settings"],
  ["PUT /api/ads/settings", "settings", { settings: LIVE_SETTINGS }],
  ["POST /api/ads/kill-switch", "kill-switch", { reason: "sweep" }],
  ["POST /api/ads/kill-switch/clear", "kill-switch/clear", { reason: "sweep" }],
  ["POST /api/ads/campaigns/:campaignId/approvals", `campaigns/${MINE.campaign}/approvals`, { kind: "launch", daily_budget_cents: 5_000, lifetime_cap_cents: 50_000 }],
  ["GET /api/ads/spend", "spend"],
  ["GET /api/ads/health", "health"],
  ["GET /api/ads/overview", "overview"],
  ["GET /api/ads/report/leads", "report/leads?from=2026-11-01&to=2026-11-30"],
  ["GET /api/ads/conversion-leads", "conversion-leads"],
  ["GET /api/ads/connections", "connections"],
  ["POST /api/ads/connections/meta", "connections/meta", { token: TOKEN, account_id: "act_100100", page_id: "200200", sandbox: false }],
  ["POST /api/ads/connections/simulator", "connections/simulator", {}],
  ["POST /api/ads/connections/:connectionId/test", `connections/${MINE.conn}/test`, {}],
  ["POST /api/ads/connections/:connectionId/disconnect", `connections/${MINE.hf}/disconnect`, {}],
  ["GET /api/ads/brand-kits", "brand-kits"],
  ["GET /api/ads/presets", "presets"],
  ["POST /api/ads/brand-kits/assets/upload-url", "brand-kits/assets/upload-url", {}],
  ["POST /api/ads/brand-kits/assets", "brand-kits/assets", { upload_id: randomUUID() }],
  ["POST /api/ads/brand-kits", "brand-kits", { kit_id: MINE.kit, kit: {} }],
  ["POST /api/ads/presets", "presets", { key: "P1", enabled: true, recipe: {} }],
  ["POST /api/ads/presets/adopt", "presets/adopt", {}],
  ["GET /api/ads/campaigns", "campaigns"],
  ["GET /api/ads/campaigns/:campaignId", `campaigns/${MINE.campaign}`],
  ["GET /api/ads/campaigns/:campaignId/concepts", `campaigns/${MINE.campaign}/concepts`],
  ["GET /api/ads/campaigns/:campaignId/plan", `campaigns/${MINE.campaign}/plan`],
  // The sweep's campaign is paused, so both plan doors answer their refusal: reached, and nothing moved.
  ["POST /api/ads/campaigns/:campaignId/plan/versions", `campaigns/${MINE.campaign}/plan/versions`, { based_on_version: 1, plan: SWEEP_PLAN }],
  ["POST /api/ads/campaigns/:campaignId/plan/approval", `campaigns/${MINE.campaign}/plan/approval`, { plan_id: MINE.plan }],
  // V2r: the swipe file. The saved page is an address the fetch refuses without a lookup (a loopback literal), so
  // the queued read ends on the entry and no test reaches the network.
  ["GET /api/ads/swipe", "swipe"],
  ["POST /api/ads/swipe/pages", "swipe/pages", { url: "https://127.0.0.1/careers", note: "sweep" }],
  ["POST /api/ads/swipe/pictures/upload-url", "swipe/pictures/upload-url", {}],
  ["POST /api/ads/swipe/pictures", "swipe/pictures", { upload_id: randomUUID(), note: null }],
  ["POST /api/ads/swipe/:entryId/read", `swipe/${MINE.swipe}/read`, {}],
  ["POST /api/ads/swipe/:entryId/archive", `swipe/${MINE.swipe}/archive`, {}],
  ["POST /api/ads/campaigns", "campaigns", { id: randomUUID(), brief_source: "recruiting_opening", brief_ref: MINE.campaign, connection_id: MINE.conn, brand_kit_id: MINE.kit }],
  ["POST /api/ads/campaigns/:campaignId/launch", `campaigns/${MINE.campaign}/launch`, { daily_budget_cents: 5_000, lifetime_cap_cents: 50_000 }],
  // The sweep's campaign is paused, so a lower answers `not_live`: reached, and nothing asked of Meta.
  ["POST /api/ads/campaigns/:campaignId/budget/lower", `campaigns/${MINE.campaign}/budget/lower`, { daily_budget_cents: 1_000, reason: "sweep" }],
  // Launch before the archive move below: G-launch-gate's refusal is asserted on a paused campaign.
  ["POST /api/ads/campaigns/:campaignId/moves", `campaigns/${MINE.campaign}/moves`, { event: "archive", reason: "sweep" }],
  ["POST /api/ads/campaigns/:campaignId/creatives/:creativeId/decision", `campaigns/${MINE.campaign}/creatives/${MINE.creative}/decision`, { decision: "reject", reason: "sweep" }],
  ["POST /api/ads/campaigns/:campaignId/creatives/:creativeId/words", `campaigns/${MINE.campaign}/creatives/${MINE.creative}/words`, { from_candidate: null, copy: { en: { hook: "Sweep" }, es: { hook: "Barrido" } } }],
];

beforeAll(async () => {
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return url.hostname === "graph.facebook.com" ? Promise.resolve(graph(url, init)) : realFetch(input, init);
  });
  db = createSupabaseRecorder({
    tables: new Proxy({}, { get: (_t, name: string) => tableOf(name), has: () => true, ownKeys: () => [] }) as Record<string, never>,
    storage: { createSignedUploadUrl: (k: string) => ({ data: { signedUrl: `https://storage.test/${k}?sig=upload` }, error: null }), download: () => ({ data: null, error: { message: "Object not found" } }) },
  });
  holder.client = db.client;
  const app = createApp(env);
  app.locals.verifyToken = async () => caller;
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    });
  });
  for (const [key, path, body] of SWEEP) {
    const method = key.split(" ")[0]!;
    const res = await realFetch(`${baseUrl}/api/ads/${path}`, {
      method,
      headers: { Authorization: "Bearer session", "Content-Type": "application/json", [STEP_UP_TOKEN_HEADER]: mintStepUpToken(env, caller.userId, ORG)!.token },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    answers.set(key, { status: res.status, text: await res.text() });
  }
});
afterAll(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await closeTestServer(server);
  await stopSimulatorForTests();
});

const everyAdsRoute = () => [...everyRoute().keys()].filter((k) => k.split(" ")[1]!.startsWith("/api/ads/"));

describe("Security L3 — the sweep reaches every ads route", () => {
  it("every /api/ads route the app serves was called once, and none answered a server error", () => {
    expect([...answers.keys()].sort()).toEqual(everyAdsRoute().sort());
    const failed = [...answers].filter(([, a]) => a.status >= 500).map(([k, a]) => `${k} → ${a.status} ${a.text}`);
    expect(failed).toEqual([]);
    // Not vacuous: the answers that carry what a leak would ride on came back whole.
    expect(answers.get("POST /api/ads/connections/meta")!.status).toBe(200);
    expect(answers.get("POST /api/ads/connections/:connectionId/test")!.status).toBe(200);
    expect(answers.get("GET /api/ads/connections")!.text).toContain(MINE.conn);
    expect(answers.get("GET /api/ads/campaigns")!.text).toContain(MINE.campaign);
    const concepts = answers.get("GET /api/ads/campaigns/:campaignId/concepts")!;
    expect(concepts.status).toBe(200);
    expect(concepts.text).toContain(`"preset_key":"P1"`);
    expect(concepts.text).toContain(`"spend_cents":2468`);
    expect(concepts.text).not.toContain("9753");
    const plan = answers.get("GET /api/ads/campaigns/:campaignId/plan")!;
    expect(plan.status).toBe(200);
    expect(plan.text).toContain(MINE.plan);
    expect(plan.text).toContain("Our own regional drivers");
    expect(plan.text).not.toContain("The other carrier");
    expect(answers.get("POST /api/ads/campaigns/:campaignId/plan/versions")!.text).toContain("not_in_plan_review");
    expect(answers.get("POST /api/ads/campaigns/:campaignId/plan/approval")!.text).toContain("not_in_plan_review");
    const spend = answers.get("GET /api/ads/spend")!;
    expect(spend.status).toBe(200);
    expect(spend.text).toContain(MINE.campaign);
    expect(spend.text).toContain(`"lifetime_spend_cents":1234`);
    expect(spend.text).toContain(`"last_run_at":"${T}"`);
    expect(spend.text).not.toContain("8765");
    const health = answers.get("GET /api/ads/health")!;
    expect(health.status).toBe(200);
    expect(health.text).toContain(MINE.conn);
    expect(health.text).not.toContain(THEIRS.conn);
    const overview = answers.get("GET /api/ads/overview")!;
    expect(overview.status).toBe(200);
    expect(overview.text).toContain(MINE.campaign);
    expect(overview.text).toContain(MINE.action);
    expect(overview.text).not.toContain(THEIRS.campaign);
    expect(overview.text).not.toContain(THEIRS.action);
    const swipe = answers.get("GET /api/ads/swipe")!;
    expect(swipe.status).toBe(200);
    expect(swipe.text).toContain("Our own saved page");
    expect(swipe.text).not.toContain("The other carrier's saved page");
    expect(answers.get("POST /api/ads/swipe/pages")!.status).toBe(201);
    expect(answers.get("POST /api/ads/swipe/:entryId/read")!.status).toBe(202);
    expect(answers.get("POST /api/ads/swipe/:entryId/archive")!.status).toBe(200);
  });

  it("Launch on a real connection answers the door's refusal through the app: its code, its sentence and every worker below L4", () => {
    const launch = answers.get("POST /api/ads/campaigns/:campaignId/launch")!;
    expect(launch.status).toBe(409);
    const body = JSON.parse(launch.text) as { error: { code: string; message: string }; missing: Array<{ worker: string; level: string; needs: string }> };
    expect(body.error.code).toBe("not_certified");
    expect(body.missing.map((m) => m.worker)).toEqual(ADS_CAMPAIGN_WORKERS["meta:still"]!.map((u) => u.worker));
    // The sentence is the screen's office words (g-tidy), one line per missing part.
    for (const line of launchMissingLines(body.missing.map((m) => ({ ...m, platform: (m as { platform?: string | null }).platform ?? null })))) expect(body.error.message).toContain(line);
  });
});

describe("Security L3 — a token in an API response", () => {
  it("no ads answer carries a token, key or secret — plain or sealed — or a sealed column, even when Meta echoes the token", () => {
    // Meta did echo it: the stub was asked with both tokens, so a missing scrub would have had something to leak.
    expect(answers.get("POST /api/ads/connections/meta")!.text).toContain("access_token=[token]");
    const secrets = [TOKEN, PAGE_TOKEN, HF_KEY, HF_KEY.split(":")[1]!, APP_SECRET, SEALING_KEY, ...sealedValues, "token_sealed", "page_token_sealed"];
    const leaks = [...answers].flatMap(([k, a]) => secrets.filter((s) => a.text.includes(s)).map((s) => `${k} carries ${s.slice(0, 24)}…`));
    expect(leaks).toEqual([]);
  });
});

describe("Security L3 — a cross-org read on every ads service query", () => {
  it("no answer names another carrier's row, and every query and write the routes made names this org", () => {
    const theirs = Object.values(THEIRS);
    const leaks = [...answers].flatMap(([k, a]) => theirs.filter((id) => a.text.includes(id)).map((id) => `${k} carries ${id}`));
    expect(leaks).toEqual([]);
    // user_profiles is keyed by the signed-in person, not an org: it is their own name for the ledger (memberLabels.ts).
    // jobs is the queue's own ledger, written by the id its enqueue just made (queue/dispatch.ts), not an ads read.
    expectOrgScoped(db, ORG, { exempt: ["user_profiles", "jobs"] });
  });
});
