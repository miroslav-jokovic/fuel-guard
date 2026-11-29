import { expect, test, type Page } from "@playwright/test";
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
import { MODULE_KEYS } from "@silvicom/shared";
import { isPhoneFirst } from "../src/lib/phoneFirst";
import { ORIGIN } from "./stubApi";
import { measureTargets } from "./measureTargets";

/**
 * D3's crawl (WARNING-DESK-V2-PLAN D-WD38): every static signed-in route, at the nine viewports, built, in
 * Chromium — what scrolls sideways, and at the touched sizes every target under 48 px, the shell's and the
 * page's apart. A MEASURING TOOL, not a gate: it runs only with `CRAWL=1` and writes
 * `test-results/crawl/<viewport>.json`; its findings are read into INSTALLED-APP-PLAN.md §3a and fixed
 * in batches, each fix pinned by the page's own spec. A gate would fail on day one for every finding
 * nobody has fixed yet, which is a gate everyone learns to skip.
 *
 *   cd apps/web && <CI's VITE_SUPABASE_*> npx vite build && CRAWL=1 npx playwright test -c playwright.apply.config.ts crawl --project chromium
 *
 * What it does not see: pages behind a `:param` (a record's own page — the list pages lead to them), and
 * any page's data — every API call answers 503 and every table read answers an empty list, so a page is
 * measured in its empty or error state: its chrome, filters, tabs and empty-state actions, which is where
 * the shell-wide targets are. Drawers stay closed.
 */
const VIEWPORTS = [
  { width: 360, height: 780, touch: true, phone: true },
  { width: 390, height: 844, touch: true, phone: true },
  { width: 430, height: 932, touch: true, phone: true },
  { width: 768, height: 1024, touch: true, phone: false },
  { width: 834, height: 1194, touch: true, phone: false },
  { width: 1024, height: 768, touch: true, phone: false },
  { width: 1280, height: 800, touch: false, phone: false },
  { width: 1440, height: 900, touch: false, phone: false },
  { width: 1920, height: 1080, touch: false, phone: false },
] as const;

/** Every literal `path:` in the route modules that names no parameter and is not a redirect. */
function staticPaths(): string[] {
  const dir = join(HERE, "../src/router/routes");
  const out = new Set<string>();
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".ts"))) {
    const src = readFileSync(join(dir, f), "utf8");
    // Each `path:` up to the next one is that route's record: its meta, its redirect, its layout.
    const parts = src.split(/(?=\bpath:\s*")/).slice(1);
    for (const part of parts) {
      const path = /^path:\s*"([^"]+)"/.exec(part)?.[1];
      if (!path || path.includes(":") || /\bredirect:/.test(part)) continue;
      if (/requiresAuth:\s*true/.test(part) && !/layout:\s*"(public|auth|apply)"/.test(part)) out.add(path);
    }
  }
  return [...out].sort();
}

const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const exp = Math.floor(Date.now() / 1000) + 365 * 86400;
const ACCESS = `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url({ sub: "u-admin", email: "admin@e2e.test", org_id: "org-e2e", user_role: "admin", exp })}.e2e`;
const SESSION = {
  access_token: ACCESS, refresh_token: "e2e-refresh", token_type: "bearer", expires_in: 365 * 86400, expires_at: exp,
  user: { id: "u-admin", email: "admin@e2e.test", aud: "authenticated", app_metadata: { provider: "email" }, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" },
};

async function signInEmpty(page: Page): Promise<void> {
  await page.addInitScript((s) => localStorage.setItem("sb-example-auth-token", s), JSON.stringify(SESSION));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === ORIGIN && !url.pathname.startsWith("/api/")) return route.continue();
    if (url.pathname === "/api/me") return route.fulfill({ json: { fullName: "E2E Admin", surfaces: {}, permissions: null } });
    if (url.pathname === "/rest/v1/org_modules") return route.fulfill({ json: MODULE_KEYS.map((module_key) => ({ module_key, enabled: true, config: {} })) });
    if (url.pathname.startsWith("/rest/v1/")) return route.fulfill({ json: [] });
    if (url.origin === ORIGIN) return route.fulfill({ status: 503, json: { error: { code: "crawl", message: "Not stubbed in the crawl." } } });
    return route.abort();
  });
}

interface Finding { path: string; phoneFirst: boolean; overflow: string | null; shell: string[]; page: string[] }

test.skip(!process.env.CRAWL, "a measuring tool: CRAWL=1 runs it");
test.describe.configure({ mode: "parallel" });

for (const vp of VIEWPORTS) {
  test(`crawl ${vp.width}×${vp.height}${vp.touch ? " touched" : ""}`, async ({ browser }) => {
    test.setTimeout(30 * 60_000);
    const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, hasTouch: vp.touch, isMobile: vp.phone, baseURL: ORIGIN });
    const page = await context.newPage();
    await signInEmpty(page);
    const findings: Finding[] = [];
    for (const path of staticPaths()) {
      // Bounded waits: a page that polls never reaches "network idle", and one stuck page must not
      // stall the other hundred. What is not drawn in four seconds is measured as not drawn.
      await page.goto(path, { timeout: 15_000 }).catch(() => undefined);
      await page.locator("main").first().waitFor({ timeout: 4_000 }).catch(() => undefined);
      await page.waitForLoadState("networkidle", { timeout: 2_500 }).catch(() => undefined);
      await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running"), undefined, { timeout: 1_500 }).catch(() => undefined);
      const overflow = await page.evaluate(() => {
        const d = document.documentElement;
        return d.scrollWidth > d.clientWidth ? `${d.scrollWidth} wide on ${d.clientWidth}` : null;
      });
      const shell = vp.touch ? (await measureTargets(page, 48, "header.shell-titlebar, .sidebar-glass, nav:not(main nav)")).filter((m) => !m.startsWith("the page")) : [];
      const own = vp.touch ? (await measureTargets(page, 48, "main")).filter((m) => !m.startsWith("the page")) : [];
      findings.push({ path, phoneFirst: isPhoneFirst(path), overflow, shell: [...new Set(shell)], page: own });
    }
    const dir = join(HERE, "../test-results/crawl");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${vp.width}x${vp.height}.json`), JSON.stringify({ viewport: vp, findings }, null, 2));
    expect(findings.length).toBeGreaterThan(50);
    await context.close();
  });
}
