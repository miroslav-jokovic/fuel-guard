import "./recordMountPaths.js";
import { createApp } from "../app.js";
import { loadEnv } from "../env.js";
import { readFileSync } from "node:fs";

/**
 * The walk of the REAL express app's routes, with the gates standing in front of each — moved here from
 * `routeGateLedger.test.ts` (S7, Q-SURF1) on 2026-11-05 so a second reader of the same question (the ads
 * route ledger, Security L3: `modules/ads/security/adsRouteGates.test.ts`) derives its route list from the
 * one walk rather than restating it. Nothing in the walk changed; its reasoning stays in the ledger's header.
 */

export type Layer = {
  handle?: ((...a: unknown[]) => unknown) & {
    gateKind?: string;
    stack?: Layer[];
    section?: string;
    level?: string;
    specs?: unknown;
    adminOnly?: string;
    roles?: string[];
    permission?: string;
    /** `requireSurface(key)`'s screen — read by the API route index, not a gate marker (D-API9). */
    surface?: string;
  };
  route?: { path?: string; stack: Layer[]; methods?: Record<string, boolean> };
  matchers?: Array<(p: string) => unknown>;
  /** Set by `recordMountPaths.ts`: the path a nested router was mounted at. */
  mountPath?: string;
};

/**
 * A handler that declares itself a gate — the marker `requireRole`/`requireSection`/… attach.
 * `adminOnly(<key>)` for a named admin-only act (SP11) and `role[<roles>]` for a role list, so the
 * SP11 checks below can tell a named grant from a bare `requireRole("admin")`.
 */
export const gateLabel = (h?: Layer["handle"]): string | null => {
  if (!h?.gateKind) return null;
  if (h.section) return `${h.gateKind}(${h.section}/${h.level})`;
  if (h.specs) return "anySection";
  if (h.adminOnly) return `adminOnly(${h.adminOnly})`;
  if (h.roles) return `${h.gateKind}[${[...h.roles].sort().join(",")}]`;
  return h.gateKind;
};

/** Every route reachable under `prefix`, with every handler that runs before it (gates and the rest). */
function walkHandlers(stack: Layer[], prefix: string, inherited: Handle[], out: Map<string, Handle[]>, nested: boolean): void {
  const pending = [...inherited];
  for (const layer of stack) {
    if (layer.route) {
      const methods = Object.keys(layer.route.methods ?? {}).join(",").toUpperCase();
      out.set(`${methods} ${prefix}${layer.route.path ?? ""}`, [...pending, ...layer.route.stack.map((l) => l.handle).filter((h): h is Handle => !!h)]);
      continue;
    }
    // A handler mounted with `router.use` runs before everything declared after it in the same router.
    if (Array.isArray(layer.handle?.stack)) walkHandlers(layer.handle.stack, nested ? prefix + (layer.mountPath ?? "") : prefix, pending, out, nested);
    else if (layer.handle) pending.push(layer.handle);
  }
}

type Handle = NonNullable<Layer["handle"]>;

/** The gates in front of each route, from its handlers: those that declare themselves (`gateKind`). */
const toGates = (handlers: Map<string, Handle[]>): Map<string, string[]> =>
  new Map([...handlers].map(([k, hs]) => [k, hs.map(gateLabel).filter((g): g is string => g !== null)]));

/** Discover mounts from app.ts source — the same detector routeGates.test.ts uses, same reason. */
function mountedApiRouters(): string[] {
  const src = readFileSync(new URL("../app.ts", import.meta.url), "utf8");
  // A router factory may take its dependencies (`adsRouter({ briefSourcesFor })`, `drugAlcoholRouter({ … })`):
  // matching only an empty `Router()` made both mounts invisible here, every route under them unaudited
  // (found 2026-11-04, Track S S1b, when /api/ads gained an argument and its admin-only keys went "unused").
  // `/v1` (the partner tier, INTEGRATION-API-PLAN API-4a) is walked exactly like `/api`: a mount this
  // regex cannot see is a mount no gate test, ledger or route index can see.
  const re = /app\.use\("(\/(?:api|v1)[^"]*)"\s*,[^\n]*?\w+Router\([^\n]*\)/g;
  return [...new Set([...src.matchAll(re)].map((m) => m[1]!))];
}

function createWalkedApp(): Layer[] {
  const env = loadEnv({
    ...process.env,
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "test-key",
    SUPABASE_JWT_SECRET: "test-secret-test-secret-test-secret!!",
  });
  const app = createApp(env);
  return (app as unknown as { router: { stack: Layer[] } }).router.stack;
}

/**
 * Every route with every handler in front of it — what the API route index reads (INTEGRATION-API-PLAN
 * D-API9). `withMount` adds the handlers `app.use` puts beside a router at its mount (`requireAuth`,
 * `requireAuthFirstStep`, …); the gate walk below leaves them out, as it always has.
 */
export function everyRouteHandlers(withMount = false, nested = false): Map<string, Handle[]> {
  const stack = createWalkedApp();
  const out = new Map<string, Handle[]>();
  for (const mount of mountedApiRouters()) {
    const atMount = stack.filter((l) => !l.route && (l.matchers ?? []).some((m) => Boolean(m(mount))));
    const beside = withMount ? atMount.filter((l) => !Array.isArray(l.handle?.stack)).map((l) => l.handle).filter((h): h is Handle => !!h) : [];
    for (const layer of atMount) {
      if (Array.isArray(layer.handle?.stack)) walkHandlers(layer.handle.stack, mount, beside, out, nested);
    }
  }
  /**
   * ⚠ And the routes declared straight on the app rather than inside a mounted router. There is one
   * — `GET /api/me` — and it is the identity every page bootstraps from, which is exactly the kind of
   * endpoint a walker that only looked at mounts would never report. `mountedApiRouters()` reads
   * `app.use(...)` lines, so an `app.get("/api/…")` is invisible to it by construction.
   */
  walkHandlers(
    stack.filter((l) => typeof l.route?.path === "string" && l.route.path.startsWith("/api")),
    "",
    [],
    out,
    nested,
  );
  return out;
}

export function everyRoute(): Map<string, string[]> {
  return toGates(everyRouteHandlers(false, true));
}
