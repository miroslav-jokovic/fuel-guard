import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Pages for people outside the office open for whoever holds the link, whatever this browser is signed in as
 * (`RouteMeta.outsideLink`). Owner, 2026-12-06: the consent email's link, opened where a staging session still wanted
 * its emailed code, showed the sign-in screen instead of the form.
 */
const session = vi.hoisted(() => ({
  initialized: true,
  isAuthenticated: true,
  hasOrg: true,
  role: "dispatcher" as string | null,
  admin: false,
  readOnly: false,
  secondFactor: null as { required: boolean; satisfied: boolean } | null,
  can: (_s: string): boolean => true,
  canView: (_s: string): boolean => true,
  surfaces: null as Record<string, boolean> | null,
  init: vi.fn(),
}));
vi.mock("@/stores/session", () => ({ useSessionStore: () => session }));

const { router } = await import("./index");

async function landsOn(path: string): Promise<string> {
  await router.push("/login").catch(() => {});
  await router.push(path).catch(() => {});
  await router.isReady();
  return String(router.currentRoute.value.name);
}

const LINKS: Array<[string, string]> = [
  ["/consent/AAAAAAAAAAAAAAAAAAAAAAAA", "driver-consent-form"],
  ["/apply/tok_123", "driver-application"],
];

beforeEach(() => {
  Object.assign(session, { isAuthenticated: true, hasOrg: true, role: "dispatcher", secondFactor: null });
});

describe("a link for somebody outside the office ignores this browser's own sign-in", { timeout: 30_000 }, () => {
  it("opens the consent form and the application when the browser's session still wants its emailed code", async () => {
    session.secondFactor = { required: true, satisfied: false };
    for (const [path, name] of LINKS) expect(await landsOn(path)).toBe(name);
  });

  it("opens them for a driver's own 360 login, which every other page sends to the driver app", async () => {
    session.role = "driver";
    for (const [path, name] of LINKS) expect(await landsOn(path)).toBe(name);
  });

  it("opens them for a signed-in office user and for a sign-in with no carrier yet", async () => {
    for (const [path, name] of LINKS) expect(await landsOn(path)).toBe(name);
    session.hasOrg = false;
    for (const [path, name] of LINKS) expect(await landsOn(path)).toBe(name);
  });

  it("an office page still asks for the emailed code", async () => {
    session.secondFactor = { required: true, satisfied: false };
    expect(await landsOn("/drivers")).toBe("two-step");
  });
});
