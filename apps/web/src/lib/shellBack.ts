/**
 * Where the shell's Back goes (`AppShell`'s top bar).
 *
 * ── WHY IT IS NOT JUST `meta.parent` ANY MORE (2026-11-28, owner: "the back button is not following
 * precisely a previous page's steps", Maintenance) ────────────────────────────────────────────────
 * Until this file the shell's Back was a plain link to the route's declared `meta.parent`. That is the
 * page's place in the MAP, not the step the reader took, and on the shop the two differ constantly:
 *
 * - A truck's page is reached from Trucks & trailers, from the Shop worklist's Defects or Work orders
 *   tab, from Equipment's On trucks tab, from a follow-up — and Back sent every one of them to
 *   `/shop/units`, a list most of them never opened.
 * - The parent is a bare path, so Back dropped the list's own state: `/shop?tab=defects` came back as
 *   the Shop page on its default tab, and a searched Annual inspections register came back unsearched.
 *   That broke the contract's own promise — D-US2 (§5.2c): "Back from a row's detail page returns the
 *   same list" — which `useQueryState` keeps in the URL precisely so a step back can restore it.
 *
 * So Back now takes the reader's real previous step when there is one that is a page of this app, and
 * the declared parent only when there is none — a cold load from a bookmark, the bell, an emailed
 * link or a new tab, where "back" has nowhere in this session to go and the map is the right answer.
 *
 * ⚠ The previous step is taken with `router.back()`, never by pushing its path. Pushing would append
 * a NEW entry, so the browser's own back button would then bounce the reader to the detail page they
 * just left — two Backs that disagree, the very complaint this fixes.
 *
 * ⚠ "A page of this app" is checked, not assumed: vue-router's `history.state.back` is whatever came
 * before in this tab, which can be `/login` (signed in, landed on a record), `/two-step`, or a path
 * that no longer resolves. Those fall back to the parent instead of walking the reader out of the app.
 *
 * Pure, so the rule is tested without a router; `AppShell` feeds it.
 */

export type ShellBack =
  /** One step back in history — `to` is that step's address (the link's href, for a new tab). */
  | { kind: "history"; to: string }
  /** No usable previous step: go to the route's declared parent. */
  | { kind: "parent"; to: string }
  | null;

/** What the shell knows about a path, answered by the router (`AppShell`). */
export interface ShellPathInfo {
  /** False when the path resolves only to the catch-all (`not-found`). */
  found: boolean;
  requiresAuth: boolean;
  layout: string | undefined;
}

export interface ShellBackInput {
  /** vue-router's `history.state.back` — the previous entry in this tab, or null on a cold load. */
  historyBack: unknown;
  /** The current route's `fullPath`. */
  current: string;
  /** The current route's `meta.parent`. */
  parent: unknown;
  resolve: (path: string) => ShellPathInfo;
  /** The section guard's answer (`useOpens`, SP5). */
  opens: (path: string) => boolean;
}

/** Layouts drawn inside `AppShell` — a previous step in any other (sign-in, /apply, public) is not "back" here. */
const SHELL_LAYOUTS = new Set<string | undefined>([undefined, "shop"]);

export function shellBack(input: ShellBackInput): ShellBack {
  const { historyBack, current, parent, resolve, opens } = input;
  // Back is a child page's control: a top-level page (no parent) keeps no Back, as before.
  if (typeof parent !== "string" || !parent) return null;

  if (typeof historyBack === "string" && historyBack && historyBack !== current) {
    const info = resolve(historyBack);
    if (info.found && info.requiresAuth && SHELL_LAYOUTS.has(info.layout) && opens(historyBack)) {
      return { kind: "history", to: historyBack };
    }
  }
  return opens(parent) ? { kind: "parent", to: parent } : null;
}
