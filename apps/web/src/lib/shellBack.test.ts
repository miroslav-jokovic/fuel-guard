import { describe, expect, it } from "vitest";
import { shellBack, type ShellPathInfo } from "./shellBack";

/**
 * The shell's Back follows the reader's steps (2026-11-28, Maintenance): history first, the declared
 * parent only when there is no previous step that is a page of this app.
 */
const PAGES: Record<string, ShellPathInfo> = {
  "/shop": { found: true, requiresAuth: true, layout: undefined },
  "/shop/units": { found: true, requiresAuth: true, layout: undefined },
  "/shop/assets": { found: true, requiresAuth: true, layout: undefined },
  "/shop/scan": { found: true, requiresAuth: true, layout: "shop" },
  "/shop/inspections": { found: true, requiresAuth: true, layout: undefined },
  "/login": { found: true, requiresAuth: false, layout: "auth" },
  "/pending": { found: true, requiresAuth: true, layout: "auth" },
  "/hazmat": { found: true, requiresAuth: true, layout: undefined },
};
const resolve = (path: string): ShellPathInfo =>
  PAGES[path.split("?")[0] ?? ""] ?? { found: false, requiresAuth: true, layout: undefined };
const opensAll = () => true;
const truck = "/shop/units/truck/t_1";

describe("shellBack", () => {
  it("goes back to the list the reader came from, tab and search included, not the declared parent", () => {
    expect(
      shellBack({ historyBack: "/shop?tab=defects", current: truck, parent: "/shop/units", resolve, opens: opensAll }),
    ).toEqual({ kind: "history", to: "/shop?tab=defects" });
    expect(
      shellBack({ historyBack: "/shop/assets?tab=trucks", current: truck, parent: "/shop/units", resolve, opens: opensAll }),
    ).toEqual({ kind: "history", to: "/shop/assets?tab=trucks" });
  });

  it("goes back to a shop-layout page too (Scan)", () => {
    expect(shellBack({ historyBack: "/shop/scan", current: truck, parent: "/shop/units", resolve, opens: opensAll })).toEqual({
      kind: "history",
      to: "/shop/scan",
    });
  });

  it("falls back to the declared parent on a cold load (bell, bookmark, emailed link, new tab)", () => {
    expect(shellBack({ historyBack: null, current: truck, parent: "/shop/units", resolve, opens: opensAll })).toEqual({
      kind: "parent",
      to: "/shop/units",
    });
  });

  it("never walks the reader out of the app: sign-in, auth-layout and unknown steps fall back to the parent", () => {
    for (const historyBack of ["/login?redirect=/shop", "/pending", "/no-such-page"]) {
      expect(shellBack({ historyBack, current: truck, parent: "/shop/units", resolve, opens: opensAll })).toEqual({
        kind: "parent",
        to: "/shop/units",
      });
    }
  });

  it("ignores a previous step that is the page itself", () => {
    expect(shellBack({ historyBack: truck, current: truck, parent: "/shop/units", resolve, opens: opensAll })).toEqual({
      kind: "parent",
      to: "/shop/units",
    });
  });

  it("never offers a page the guard closes (SP5), for the step or the parent", () => {
    const opens = (p: string) => !p.startsWith("/hazmat");
    expect(shellBack({ historyBack: "/hazmat", current: truck, parent: "/shop/units", resolve, opens })).toEqual({
      kind: "parent",
      to: "/shop/units",
    });
    expect(shellBack({ historyBack: null, current: "/hazmat/loads/1", parent: "/hazmat", resolve, opens })).toBeNull();
  });

  it("keeps no Back on a top-level page (no parent), whatever came before", () => {
    expect(shellBack({ historyBack: "/shop", current: "/dashboard", parent: undefined, resolve, opens: opensAll })).toBeNull();
  });
});
