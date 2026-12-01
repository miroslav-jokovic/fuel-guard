import type { AppSection, SectionAccess, SectionClaim } from "./auth.js";

/**
 * An API token's scopes, carried ON the caller's section claim (INTEGRATION-API-PLAN D-API17/D-API18).
 *
 * ── WHY ON THE CLAIM, AND WHY A SYMBOL ──────────────────────────────────────────────────────────
 * A token acts as a role (the system member's, or the person's), and its admin may untick sections
 * below that role — Samsara's "category × Read/Write" grid. The narrowing has to reach EVERY place
 * that answers "may this caller read/write section X": `requireSection`, `requireAnySection`, the
 * surface gates (`surfaceGateAllows`), and the handlers that ask `callerCanManage(role, s,
 * req.auth.sections)` themselves. All of them pass the caller's claim to `resolveSectionAccess`, so
 * the claim is the one object that travels to all of them. Writing the cap into the claim's
 * ordinary keys would NOT work: `resolveSectionAccess` ignores the claim for `admin` (D-PERM7) — the
 * exact role a "Full access" token acts as — and for the `admin` section (D-PERM8).
 *
 * So the cap rides under a Symbol key: invisible to `Object.entries`/JSON (a claim is iterated and
 * serialised in places that must keep seeing only sections), kept by object spread, and read here
 * after the ordinary rule has answered. A claim without it — every signed-in person's — resolves
 * exactly as before; this file can only ever LOWER an answer.
 *
 * ── "NARROWED" ──────────────────────────────────────────────────────────────────────────────────
 * A token is narrowed when its cap lowers at least one section below what its role would get. A
 * narrowed token is refused at every gate that asks for a ROLE rather than a section
 * (`requireRole`, `requireAdminOnly`, the `admin` surface gate): such a gate asks "is this an
 * admin?", and a narrowed admin token's honest answer is "partly" (D-API18, measured 2026-12-01:
 * `requireRole` in 40 API files). Moving a route to `requireSection` is what opens it to such a token.
 */
const TOKEN_SCOPE = Symbol.for("silvicom.apiTokenScope");

export interface TokenScope {
  /** Per section, the most the token may do. Absent = the role's own answer. */
  ceiling: SectionClaim;
  narrowed: boolean;
}

type ScopedClaim = SectionClaim & { [TOKEN_SCOPE]?: TokenScope };

const RANK: Record<SectionAccess, number> = { none: 0, view: 1, manage: 2 };

/** The lower of two answers. */
export const lowerAccess = (a: SectionAccess, b: SectionAccess): SectionAccess => (RANK[a] <= RANK[b] ? a : b);

/** The token's scope, if this claim carries one. */
export const tokenScopeOf = (claim: SectionClaim | null | undefined): TokenScope | null =>
  (claim as ScopedClaim | null | undefined)?.[TOKEN_SCOPE] ?? null;

/** True when this claim belongs to a token whose scopes are narrower than its role. */
export const isNarrowedToken = (claim: SectionClaim | null | undefined): boolean => tokenScopeOf(claim)?.narrowed === true;

/** Called by `resolveSectionAccess` with its answer; lowers it to the token's cap, if any. */
export const capByTokenScope = (
  claim: SectionClaim | null | undefined,
  section: AppSection,
  answer: SectionAccess,
): SectionAccess => {
  const cap = tokenScopeOf(claim)?.ceiling[section];
  return cap ? lowerAccess(answer, cap) : answer;
};

/**
 * The claim a token's request carries: the member's own claim (role overrides merged with personal
 * ones, exactly as the sign-in hook builds it) plus the token's cap. `resolve` is the uncapped rule
 * for this role — passed in rather than imported so this file has no runtime import of `auth.ts`.
 */
export const withTokenScope = (
  claim: SectionClaim,
  ceiling: SectionClaim,
  sections: readonly AppSection[],
  resolve: (section: AppSection) => SectionAccess,
): SectionClaim => {
  const entries = Object.entries(ceiling).filter(([, v]) => v === "none" || v === "view" || v === "manage") as Array<
    [AppSection, SectionAccess]
  >;
  const cap = Object.fromEntries(entries.filter(([s]) => sections.includes(s))) as SectionClaim;
  const narrowed = sections.some((s) => {
    const own = resolve(s);
    const c = cap[s];
    return c !== undefined && RANK[lowerAccess(own, c)] < RANK[own];
  });
  const out: ScopedClaim = { ...claim };
  out[TOKEN_SCOPE] = { ceiling: cap, narrowed };
  return out;
};
