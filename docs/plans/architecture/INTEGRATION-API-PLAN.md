# Integration API — plan (2026-12-01)

**Status: ACCEPTED 2026-12-01 — Q-API1–7 ruled "as recommended", with the revision D-API12–16 (§2b):
outside parties the owner approves are the primary consumer, not our own parallel system.** API-1 is
next. Decision IDs `D-API*`,
questions `Q-API*`, steps `API-*`. Related, and read before building:
`architecture/PLATFORM-HARDENING-PROGRAM-PLAN.md` (D-PH4 tenant isolation, D-PH11 lane order),
`architecture/AI-NATIVE-PLATFORM-PLAN.md` (D-AIN3 capability registry, AIN-8 MCP),
`permissions/` (D-PERM*, the section × role matrix), `docs/ARCHITECTURE.md` (D-ARC3 table owners).

## 0. The ask, and the answer in one paragraph

The owner, 2026-12-01: *"make this application able to integrate with anything … build API system …
for now we still don't have no one to connect, but we want to have it prepared, we will probably use
it in system we are building parallel and our API needs to give really full access to any user that
we approve."*

**Answer:** an API client becomes a *member* of the organization — a person's own key, or a "system"
member for a machine — and its key is accepted by the same `requireAuth` the web uses. Every check the
product already has (section × role matrix, org overrides, surfaces, org scoping, audit) then applies
to it unchanged, so "full access" is exactly what the key's role allows, on every route, from the first
day, without restating a single permission. Around that core: approval and revocation (D-API4),
per-key limits and audit (D-API7), outgoing signed webhooks so other systems hear about changes without
polling (D-API8), and a generated route index as the documentation (D-API9). A *versioned* public API,
OAuth and an MCP connector wait until there is an outside consumer and PH-50 has landed (D-API3,
D-API10).

---

## 1. Baseline, measured 2026-12-01 on origin/main `0b9a454e9`

| Fact | Where | Why it matters here |
|---|---|---|
| The ONLY credential the API accepts from a caller is a Supabase user JWT | `apps/api/src/middleware/auth.ts` `authenticate()` | No machine can call `/api` today |
| That check also asks: membership still current, device session not ended, second factor in the last week, ≤ 3 devices | `middleware/membershipCurrent.ts` (`membershipVerdict`) | Session/device/second-factor checks assume a human with a device; a machine has none |
| Machine credentials exist, as one-offs | `lib/ingestToken.ts` (`fgtms_` prefix, SHA-256 hash in `org_integrations.ingest_token_hash`, shown once), print-station tokens | The hashing/show-once pattern is proven; D-API6 generalises it |
| Permission matrix: 9 roles × 12 sections × `none/view/manage`, plus org overrides | `packages/shared/src/auth.ts` `SECTION_ACCESS`, `resolveSectionAccess` | "Full access" is derivable from it — nothing new to write |
| Gates on routes: `requireSection` in 136 files, `requireSurface` in 35, step-up `requireFreshAuth` in 38 | `apps/api/src/**` | Every one of these keeps working for a key that resolves to an `AuthContext` |
| 92 `app.use` mounts; routes are shaped for pages and change every release | `apps/api/src/app.ts` | Why D-API3 separates "complete" from "stable" |
| `audit_logs.actor_id` and `memberships.user_id` reference `auth.users(id)` | migration 0003 | A machine must be an `auth.users` row or every audit write and `created_by` breaks (D-API1) |
| Inbound webhooks exist (Samsara, Telnyx, FleetPal, Meta leadgen); **outbound: none** | `routes/webhooks.ts`, module webhook files | D-API8 is new |
| Job queue with dedup and a worker | `apps/api/src/queue/` (`enqueueJob`, `pgDriver`, `worker`) | Webhook delivery rides it — no new infrastructure |
| Secret sealing and SSRF protection exist | `lib/secretBox.ts`, `lib/ssrfGuard.ts`, `lib/outboundAllowlist.ts` | Webhook signing secrets and delivery URLs reuse them |
| Zod 4.6.7 in shared and api | `package.json` | `z.toJSONSchema` is built in → OpenAPI later needs no generator dependency |
| Tenant isolation is by convention (790 service-role sites); **PH-50 not started** — no `lib/tenantDb.ts` on main | PLATFORM-HARDENING §Phase 5 | Decides what may ship before it (D-API10) |
| Rate limiting: per-address ceilings and per-prefix buckets; `/api/ai` keyed per person | `app.ts`, `middleware/apiRateLimit.ts` | D-API7 adds a per-key bucket on the same library |

---

## 2. Decisions

**D-API1 — An API client is a member; its key resolves to the same `AuthContext` as a signed-in person.**
Two kinds of credential, one shape:
- **Personal key** — an approved person's own key. It acts as that person, with that person's role and
  the org's overrides. It dies the moment the membership is removed, suspended or re-roled (the same
  `membershipVerdict` answer that already logs a person out within 15 s).
- **System member** — a machine (the parallel system first) gets its own membership with its own role.
  It is backed by an `auth.users` row that cannot sign in: no password, no email sign-in,
  `app_metadata.kind = "system"`. Because it is a real user id, `audit_logs.actor_id`, every
  `created_by` column and every "who did this" line keep working with no schema change. The Members
  list shows it with a "System" label.

*Rejected:* a separate principal type (`req.client` beside `req.auth`). Every one of the 136 + 35 + 38
gated files and every audit writer would need a second branch, and the matrix would get a copy — the
workaround CLAUDE.md names.

**D-API2 — "Full access" means every `/api` route, decided by the key's role. Nothing is curated.**
`authenticate()` gains one branch: a bearer token that starts with `s360_` is looked up as a key (by
hash). Otherwise it is verified as a JWT, exactly as today. A key with the `admin` role can do what an
admin can do on the web; a `dispatcher` key, what a dispatcher can. These are refused by construction,
each with a test:
- the routers that exist only for a human's device — `requireAuthFirstStep` (`/api/me/second-factor`)
  and `requireAuthOverLimit` (`/api/me/devices`, `/api/me/sessions`);
- issuing or revoking keys with a key (a leaked key must not mint its successor);
- step-up routes, unless D-API5's exemption is given;
- the platform console (`apps/admin-api`) — a separate service, never reachable with an org key;
- the `driver` role — keys are not issued to drivers or to system members with that role (the driver
  app's device flows are the driver's door).

**D-API3 — Two tiers, labelled honestly.** *(Amended by D-API12: the Stable tier is no longer
trigger-gated; it is the main line.)*
- **Complete tier — `/api/*`, now.** Everything, unversioned: a route may change in any release, as it
  does for the web today. It is for **first-party** systems. It is safe for the parallel system *if*
  that system builds against `@silvicom/shared` contracts in this monorepo, where CI fails the PR that
  breaks it (Q-API2).
- **Stable tier — `/v1/*`, when the first outside consumer exists.** Versioned resources with a
  compatibility promise: additive changes only within `v1`, removals announced six months ahead with a
  `Sunset` header. It is built on the capability registry (D-AIN3), with an OpenAPI 3.1 spec generated
  from the Zod contracts, and it serves through PH-50's tenant connection. It is not built now, because
  a promise with nobody to keep it for is a cost with no reader.

**D-API4 — Approval: Silvicom switches it on per organization; that org's admin issues keys.**
- Platform switch: an `api_access` module in `org_modules` (migration 0088's entitlement table), off by
  default and turned on from the platform console. This is the owner's "any user that we approve".
- Inside an org with the switch on, only an `admin` can create a system member, issue or revoke a key,
  or let a person hold a personal key. Each of those acts needs step-up (`requireFreshAuth`) and writes
  an audit row.
- Each key records: name, kind, owner membership, an optional **section ceiling** (narrower than the
  role, never wider: effective access = the lower of role access and ceiling), an optional IP
  allowlist, an expiry (Q-API5), `last_used_at` / `last_used_ip` (updated at most once a minute),
  `revoked_at` / `revoked_by`.
- The key is shown **once**. Revoking takes effect within 15 s on every API process: the same cache
  rule as `membershipCurrent.ts`, and the revoking process forgets it at once.

**D-API5 — Step-up routes refuse a key by default.** A machine cannot type an emailed code. A key on a
`requireFreshAuth` route gets 403 `step_up_required` *unless* an admin, under step-up, ticks "may
perform confirmed actions" on that key. The tick is audited, and the Developers page shows it in red.
It covers EFS card control, overrides and permission edits — the 38 files that ask today. (Q-API3.)

**D-API6 — Keys are stored as hashes; the format names the environment.**
- New table `api_keys` (owned by `org`, D-ARC3). It holds `sha256(key)` and a visible prefix — never
  the key. RLS is on with no client policies (deny-all; the API reads with the service role).
- Format: `s360_live_<43 chars base64url>` on production and `s360_test_…` on staging, decided by
  `lib/deployEnvironment.ts`. A staging key is therefore never mistaken for a production one, and a
  production key pasted into staging is refused by its prefix before any lookup.
- `lib/apiKey.ts` generalises `lib/ingestToken.ts` (256-bit `randomBytes`, base64url, hash for the
  lookup). The TMS ingest token keeps working untouched; moving it onto `api_keys` is optional
  follow-up, not part of this plan.

**D-API7 — Every key has its own rate limit and leaves a trail.**
- Per-key bucket on `express-rate-limit`, keyed on the key id: 300 requests a minute by default, which
  an admin can change per key, with `429` + `Retry-After`. The per-address ceiling still applies on top.
- `requestMetrics` labels each request with the principal kind (`session` / `personal_key` /
  `system_key`).
- Every audit row written under a key carries `meta.api_key_id` beside the `meta.request_id` AIN-0
  already stamps, so "what did this system do on Tuesday" is one query.
- Idempotency: a write may send `Idempotency-Key`. In API-2 the header is accepted and recorded. The
  replay store (same key + same body → the first answer, 24 h) is API-4b, because retrying a write
  safely matters most once outside systems retry.

**D-API8 — Outgoing webhooks: other systems hear about changes instead of polling.**
- `packages/shared/src/webhookEventsContract.ts` is the event catalogue: one Zod payload schema per
  event type, named `<area>.<thing>.<verb>` (e.g. `fuel.transaction.created`). It is the only place an
  event is defined.
- Tables (new, RLS deny-all, owned by a new `events` module — see Q-API7):
  - `webhook_endpoints`: URL, event filter, active; the signing secret sealed with `secretBox`.
  - `webhook_events`: append-only outbox of org, type, payload, `occurred_at`.
  - `webhook_deliveries`: one row per attempt, holding status, response code, duration and the next try.
- A module calls `emitEvent(admin, orgId, type, payload)` from its service after its write succeeds;
  the payload is parsed against the catalogue. A queue job `webhook_deliver` posts each event to each
  matching endpoint:
  - signed as `Silvicom-Signature: t=<unix>,v1=<HMAC-SHA256(secret, t.body)>` and sent with
    `Silvicom-Event-Id`;
  - routed through `ssrfGuard` (no private addresses, no redirects);
  - 10 s timeout; retried after 1 m, 5 m, 30 m, 2 h, 12 h, then daily until 3 days have passed; an
    endpoint failing for 3 days running is switched off and its admins are told.
- Delivery is **at least once**. Receivers deduplicate on `Silvicom-Event-Id`, and the docs say so.
- **Known gap, stated rather than hidden:** the event is written right after the business write, not
  in the same transaction (PostgREST gives us no shared transaction). A process dying between the two
  loses that one event. Two things close it later: PH-50's `withOrg` transaction (outbox row in the
  same transaction), and, until then, a nightly reconciliation per event type where the source table
  can answer "rows since T without an event".
- First events: Q-API4.

**D-API9 — The documentation is derived from the running app, never written beside it.**
- `requireSection`, `requireSurface`, `requireFreshAuth` and `requireRole` tag the middleware they
  return with what they demand (`fn.gate = { section, level }`, etc.).
- `scripts/api-route-index.mjs` builds the app without listening, walks Express 5's router stack, and
  writes `docs/api/ROUTES.generated.md` plus a JSON twin: method, path, gate(s), whether a key may call
  it (D-API2 exclusions), and the request/response Zod schema where the route declares one.
- A gate, `lint:api-route-index`, fails when the committed file differs from a fresh run, so the index
  cannot go stale. It is added to `ci.yml`'s `gates` job in the same PR, per CLAUDE.md.
- Routes with no declared contract are listed as such. That list may only shrink — the same ratchet as
  `LEGACY_TOOLS`. It becomes the to-do list for the Stable tier.
- The Developers page links the index and a "first call" example (curl + TypeScript using
  `@silvicom/shared`).

**D-API10 — What may ship before PH-50, and what may not.** *(Amended by D-API12: the Stable tier
joins the "does not wait" list. Its credentials are the same single-org keys, so the argument below
holds for it unchanged. Only credentials that serve many orgs — OAuth apps, MCP — wait.)*
A key is bound to exactly one org (never switchable by a header) and has at most the reach of a member
with the same role. Its blast radius is therefore that of a stolen browser session, only longer-lived
— which the expiry, IP allowlist, ceiling and instant revoke answer. So **the complete tier, system
members and outgoing webhooks do not wait for PH-50.** *This corrects my first answer of 2026-12-01,
which put PH-50 in front of everything.*
Waiting for PH-50: the Stable tier (D-API3), OAuth for third-party apps, and an MCP connector (AIN-8).
Each of those hands one credential to software that serves many orgs — the case where a missed
`org_id` filter becomes a cross-tenant leak. Automation does amplify a missed filter even within one
org's key, so every route a key can reach keeps the `expectOrgScoped` assertions it already has. That
is no new obligation, only a reason not to loosen it.

**D-API11 — Not doing.** GraphQL (no consumer needs it); a separate API-gateway service (the API
already is one; a second hop adds a deploy and no control); keys in query strings (they end up in
logs); per-customer endpoints; a Zapier/Make app before the Stable tier (until then they use
webhooks + the complete tier through their generic HTTP steps); exposing the platform console.

---

## 2b. Revision 2026-12-01 — built for anyone we approve, not for our own project

The owner, ruling Q-API1–7: *"As recommended, but don't focus on our project — we need this to be
accessible from anyone we approve."* The parallel system is one consumer among many. The design
centre is an **outside company** that Silvicom approves, that does not live in this repository, and
that CI cannot protect. Consequences:

**D-API12 — The Stable tier `/v1` is the main line, built right after keys; it is not trigger-gated.**
An outside developer cannot build on routes that change every release (D-API3's complete tier), so
`/v1` is what we hand an approved party. The complete tier still answers a key — that is the "really
full access" — but it is documented as *unversioned, may change in any release*. Every key call to
`/api/*` is counted per route (`requestMetrics`, principal kind = key). Those counts decide which
`/v1` resource is built next: usage, not guesses, orders the coverage.

**D-API13 — How `/v1` looks — one set of rules for every resource.**
- **Paths:** `/v1/<resource>` and `/v1/<resource>/{id}`, plural nouns (`/v1/trucks`,
  `/v1/fuel-transactions`). Actions that are not create/update are sub-resources
  (`POST /v1/fuel-cards/{id}/lock`).
- **Lists:**
  - cursor paging: `?limit=` (max 500, default 100), `?cursor=`, with `next_cursor` in the response;
  - `?updated_since=<ISO-8601>` on every list, so a partner can sync changes instead of re-reading
    everything;
  - filters only where the page shows the same filter.
- **Values:** IDs are our existing UUIDs. Times are ISO-8601 UTC. Calendar days are `YYYY-MM-DD`, with
  the org's time zone named in the field description (the "day ≠ instant" rule). Money is a decimal
  string plus `currency`.
- **Errors:** the existing `apiErrorSchema` envelope, plus `request_id`.
- **Writes** accept `Idempotency-Key`, and on `/v1` it is required for POST. This pulls API-4b's
  replay store forward into the `/v1` foundation.
- **Contracts:** each resource's request and response is a Zod schema in
  `packages/shared/src/publicApi/`. It is **derived** from the module's existing contract
  (`.pick`/`.extend`), never retyped. The router uses the same `requireSection`/`requireSurface`
  gates, and the handlers call the same module services the pages call. `/v1` adds no second
  permission or business logic.
- **OpenAPI 3.1** is generated from those schemas with Zod 4's built-in `z.toJSONSchema` into
  `docs/api/openapi.v1.json`.

**D-API14 — Compatibility is enforced by a gate, not by memory.**
`lint:api-compat` regenerates `openapi.v1.json` and compares it with the committed copy. Additions
pass. A removed path, a removed or renamed field, a narrowed type, or a newly required input fails —
unless the PR also adds a line to `docs/api/CHANGELOG.md` *and* marks the old shape with `Deprecation`
and a `Sunset` date at least 6 months out. The gate is added to `ci.yml`'s `gates` job in the same PR.
A breaking change that is truly necessary becomes `/v2` beside `/v1`, never an edit of `/v1`.

**D-API15 — Outside developers get a portal, a sandbox, and terms.**
- **Portal:** a public page `/developers`. It has no sign-in and holds no data, only docs. It renders
  `openapi.v1.json` with our own components rather than a new dependency, plus a "first call" guide,
  the webhook signature recipe, the changelog, and request limits.
- **Sandbox:** staging. It is a separate database holding only the demo org from `seed.sql`, so it has
  no real customer data. Partners get `s360_test_` keys there, issued by Silvicom, and they integrate
  against the demo org before a production key exists.
- **Access request:** for now, a partner asks Silvicom (an email address on the portal). Silvicom turns
  on `api_access` and the org admin issues the key (Q-API1 (a)). A self-service request form is later
  and only if volume asks for it.
- **Terms:** an API terms-of-use document (permitted use, no resale of data, suspension on abuse, data
  protection). **This is an owner/counsel action, and no outside party gets a production key before
  it exists** (§7, new item A-API1).

**D-API16 — An outside company's key starts narrower than "admin".**
An approved partner is a *system member* named after the partner. Its role is chosen by the admin; the
create form proposes the role that covers the sections the partner asked for, with a ceiling of
`none` on `settings` and `admin`. Those two sections hold the keys, the permission matrix and the
members list, and a partner reaching them can widen its own access. The admin may lift that default,
but only explicitly and under step-up, and the act is audited. A personal key (Q-API6) is for a
person inside the org and is not offered to outside companies.

---

## 2c. The Settings page — approving API access, in Samsara's pattern (2026-12-01)

The owner, 2026-12-01: *"We can create settings page for approving API and with control what is
approved. We can use same solution for UX for this as Samsara have for it."*

**What Samsara does** (developers.samsara.com/docs/authentication, read 2026-12-01; the carrier's
office already uses this screen for our own Samsara token):
- Settings → **API Tokens** → *Add an API Token*. A token has a **name** (one token per
  integration), **tag access** (default: the whole organization), and **granular scopes**.
- Scopes are listed **by data category** (Drivers, Vehicles, Assignments, Webhooks…), each with
  **Read and Write as separate scopes**.
- The token text is shown **once**. Losing it means regenerating, which stops the old token.
  Samsara's advice is to create a new token, move the integration over, then delete the old one.
- OAuth is a separate door, for marketplace apps.

**Our version — `/settings/api` ("API access"), admin only, appears only when `api_access` is on.**

**D-API17 — Same screen, our vocabulary: section × Read/Write is the scope grid.** Samsara's
"category × Read/Write" is our `AppSection` × `view`/`manage`, which already exists
(`SECTION_ACCESS`, `resolveSectionAccess`). The grid is **derived from `APP_SECTIONS` and
`SECTION_LABELS`**, never listed by hand. A new section appears in the grid by itself.
- `Read` = `view`. `Write` = `manage`, and ticking Write ticks Read, as in Samsara.
- The `admin` section is never offered: it is uneditable (D-PERM8). The `settings` section is
  offered, but starts unticked for an outside company (D-API16).

**D-API18 — "Full access", "Read-only" and "Custom" are presets over a ROLE, because ~40 API files
check the role, not the section.** Measured 2026-12-01: `requireRole(…)` in 40 non-test API files
(37 of them `requireRole("admin")`), plus role reads inside handlers in 27 more (`isAdmin`,
restricted testing records, `isReadOnly`). A token that were "admin with some boxes unticked" would
pass all of those regardless of its boxes. So:
- Each token **acts as a role** — the system member's role, or the person's own for a personal token.
  The presets choose that role:
  - **Full access** → `admin`, nothing narrowed.
  - **Read-only** → `auditor`, which reads every section it is allowed and writes nothing — the
    product's own definition (`isReadOnly`).
  - **Custom** → any office role, *then* the grid. The grid is pre-filled from the role's access and
    can only **untick**; a box above the role's access is disabled, with "Dispatcher cannot write
    Billing" as its reason.
- **A narrowed token is refused on every role-only route** (`requireRole`) with 403
  `token_scope_too_narrow`. Such a route asks "is this an admin?", and a narrowed token's honest
  answer is "partly". Fail closed: only a token with no unticked box passes a role-only route.
- The generated route index (D-API9) lists these routes as "role-gated: full-access tokens only".
  **That list may only shrink.** Moving a route from `requireRole` to `requireSection` takes it off
  the list and opens it to scoped tokens; that is the removal path.
- *This is the honest limit, not a workaround:* the permission model already speaks sections, and
  the remaining role-only routes are a known debt (the `session.canManage` story in CLAUDE.md is its
  web twin).

**D-API19 — Approving is a step, not a side effect.** Two ways to a token, both ending in an admin's
approval under step-up:
1. **An admin creates one** (the Samsara flow): *Create token* → name, who it is for (a person in
   the org, or a new system member named after the company), preset/grid, environment, expiry
   (≤ 365 days), optional IP list, optional "may perform confirmed actions" (D-API5) → **Approve and
   create**. The approval and the creation are one act, audited as `api_key.created`.
2. **Someone asks for one:** any office member can *Request API access* from the same page. They give
   the integration's name, its purpose, the company it is for, and the scopes it needs.
   - The request appears in the admin's **Requests** tab with a count badge.
   - The admin opens it, can change the scopes (never wider than the requester asked without a
     visible "widened" mark), and approves or declines with a reason.
   - Approving creates the token. It is revealed once — to the **admin**, who hands it over. A token
     never travels by email.
   - Requests are kept, decided once, never edited after decision (`api_key_requests`, 0680).
   - An outside company's own request from the developer portal lands in the same tab later, when
     the portal's form exists (D-API15 — volume decides).

**D-API20 — The page has four tabs, the same list kit as every Settings list (DESIGN-SYSTEM-CONTRACT
§5.2b, §6.2a):**

| Tab | Rows | Row opens (drawer) |
|---|---|---|
| **Tokens** | name · for (person / system, company) · access (preset name, or "Custom: 6 read, 2 write") · environment · last used (time + address) · expires (amber within 30 days, red when expired) · status | Detail: the scope grid read-only, the role it acts as, "Edit name / scopes / IP list / limit" (can only narrow without re-approval; widening is a new approval under step-up), **Revoke** (reason required), **Replace** (issues a new token with the same settings; the old one keeps working for a grace period the admin picks — 0, 24 h or 7 days, then is revoked: Samsara's "migrate, then delete" built in) |
| **Requests** | requester · integration · company · scopes asked · asked at · status | Approve (with editable grid) / Decline (reason) |
| **Activity** | per token: calls today / 7 days, refusals (401/403/429), last 50 requests (method, path, status, time, request id) | — |
| **Webhooks** | arrives with API-6, not before (no dead tab) | — |

- The token reveal is a one-time panel: copy button, "I have stored it" to close. Closing without
  copying asks once.
- Thirty days before a token expires, its creator and the org's admins get the notice through the
  existing notifications path. Expiry is never silent.

**D-API22 — A system token is NOT a membership (amends D-API1; ruled by measurement 2026-12-01).**
D-API1 made a system token's principal a member. Before building issuance, I measured what a
membership drags in. Every list of PEOPLE is built from `memberships`:
- alert and digest recipients (`usersWhoManage`, `usersInRoles`);
- assignees and pickers;
- the member directory.

On origin/main that is 16 direct reads, 8 `org_member_directory` calls, and helpers used in 31 API
files. A system member with the admin role would be emailed digests at an address nobody reads, and
auto-assigned cases nobody works. Excluding it in each place is a sweep whose first miss loses real
work: the restated-fact trap.

So a system token's principal is instead an `auth.users` row that can never sign in (created banned,
no password), stored as `api_keys.system_user_id` (0683), with **no membership**:
- The token row already carries the org and `acts_as_role`, so the API resolves it without a
  membership.
- It appears in no list of people.
- `audit_logs.actor_id`, `created_by` and every "who did this" column still point at a real user id,
  whose display name (`user_profiles.full_name`) is the partner's.
- Personal tokens are unchanged: they belong to a member and die with the membership.
- "Remove the partner" = revoke its tokens.
- The "System" badge in Members (API-3) is dropped: there is no member to badge. The Tokens tab is
  where system principals live.

0683 also lets a scheduled revocation be brought forward. **Replace** sets the old token's
`revoked_at` to the end of its grace period, and **Revoke** during the grace moves it to now; never
later, never undone.

**D-API21 — Tag access (Samsara's "limit to tagged vehicles") is not offered now.** We have no
general row-scoping by a unit group; every list would need a second filter, and a filter missed is a
leak *inside* the org. Recorded as **Q-API8**, not routed around.

**Schema for this (in 0680, still unmerged when this was written):**
- `api_key_requests`:
  - requester, `for_company`, integration name, purpose, requested role + ceiling;
  - status `pending | approved | declined | withdrawn`;
  - `decided_by` / `decided_at` / `decision_reason`, and the `api_key_id` it produced;
  - decided once (trigger), RLS deny-all.
- `api_key_usage_daily`: per key per day, counts of calls / 2xx / 401 / 403 / 429. Written by an
  upsert-free increment RPC, never `.upsert()` (`lint:upserts`). The Activity tab reads it. The last
  50 requests come from the request log the API already keeps (`requestMetrics`) — API-2a decides
  whether that log is enough or a small ring table is needed.
- `api_keys` gains `replaces_key_id` (the Replace flow) and `acts_as_role`. That column is a
  **snapshot** of the role at issuance, checked at every request against the membership's role: a
  re-roled member's tokens stop (`access_changed`), the same rule `membershipVerdict` applies to a
  person.

**Steps change:** API-3 becomes this page (it was "Developers → Keys tab"), and the platform
console switch stays in API-2b.

**D-API23 — Who reaches the page: the admin by default, a role the admin opens it to (2026-12-01, API-3).**
Two rulings meet here. Q-SET2 (owner, 2026-09-30): every Settings screen starts with the admin alone.
D-API19: any office member may ask for a token from this page. Taken together, without a second rule:
the screen is `STAFF` with `startsOnFor: []` in the surface catalogue — it starts admin-only, and the
admin turns the request form on for a role on the Permissions page, as for every other Settings
screen. The API's ask route already takes any office role; only who sees the door changes. A
non-admin sees "My requests" and "Request API access"; Tokens, Activity and every decision stay the
admin's (`requireAdminOnly("api.tokens")`).

**Q-API9 — The Activity tab's "last 50 requests".** API-2a counts calls per token per day and keeps no
per-request log, so the tab shows per token: calls today, calls in the period, 401/403/429 refusals,
last used. (a) Leave it at that until someone asks for single requests. (b) A small ring table
(`api_key_recent`, 50 rows per token, written by the usage flush). **Recommend (a):** a partner's
failing call already returns a `request_id`, and the daily refusal counts show which token is failing.

**Q-API10 — Fuel money has no currency (2026-12-02, API-4b).** D-API13 publishes money as a decimal
string plus its currency. `fuel_transactions.total_cost` / `price_per_gal` carry none; only the raw
`efs_transactions.currency` does, and manual or imported fills have none at all. `/v1/fuel-transactions`
therefore ships WITHOUT the two money fields (an addition later breaks nobody). Options: (a) a
`currency` column on `fuel_transactions`, filled from the EFS row and `USD` for manual entry by the form
that writes it, then publish — **recommended**: the fact is recorded where it is born; (b) publish now
with a constant "USD" — refused: a value copied instead of derived, wrong the day a Canadian fill
arrives; (c) leave money out of `/v1` until a partner asks. Owner to rule.

**Q-API8 — Tag access.** Should a token be limitable to a group of trucks, trailers or drivers, as in
Samsara?
(a) Not now; revisit when a partner asks.
(b) Build unit groups first, then token tag access.
**Recommend (a):** no consumer has asked, and it touches every list query.

**Q-API11 — Dispatch exceptions on `/v1` (2026-12-06, API-5w).** The board's exceptions feed
(`dispatchLoads/exceptions.ts`) is a DERIVED queue, not a table: seven kinds from five sources, two of
them with synthetic ids (`auto_timeout:<session>`, `dispatch_not_visible:<load>`), an English `summary`
written for a dispatcher, and a free-form `detail` that is each event's raw payload. Published as-is on
`/v1`, every one of those becomes a promise D-API14 cannot keep: a payload key renamed in a migration
would be a breaking change nobody sees coming, and the synthetic ids are not the uuids every `/v1` id is.
(a) Wait for API-6 and publish each kind as an EVENT (`load.declined`, `load.stop_mirror_refused`, …)
with a typed body per kind — the partner is told when it happens instead of polling a derived queue;
(b) a `/v1/dispatch-exceptions` snapshot now, with a typed `detail` per kind (a discriminated union over
seven payloads) and string ids, plus `POST …/{id}/resolve` taking a non-uuid id;
(c) publish the raw feed. **Recommend (a):** an exception is something that HAPPENED, which is what a
webhook is for; (b) is roughly the API-6 event contracts built twice; (c) breaks D-API14 on the first
payload change. Until then a partner sees every Send and its `outcome` on `/v1/load-dispatches`.

---

## 3. Shape

```
caller ── Authorization: Bearer s360_live_… ──▶ requireAuth
                                                 ├─ JWT?  → membershipVerdict (session, device, 2nd factor)  ─┐
                                                 └─ key?  → api_keys by hash → membershipVerdict (membership    │
                                                            only; not revoked/expired; IP allowlist; ceiling) ─┤
                                                                                                                ▼
                                                    req.auth: AuthContext  (+ req.apiKey: { id, kind, stepUp })
                                                                                                                ▼
                                       per-key limiter → requireSection / requireSurface / requireFreshAuth → module
                                                                                                                │
                                                               module write ──▶ emitEvent ──▶ webhook_events ──▶ queue
                                                                                                    webhook_deliver ──▶ subscriber
```

---

## 4. Steps

Each step is one PR unless noted; each lands on staging by merge and on production with a release.

*Renumbered by the 2026-12-01 revision (D-API12). Nothing had been built under the old numbers.*

| Step | What ships | Done when (check on staging) |
|---|---|---|
| **API-0** | This plan; rulings Q-API1–7 and the D-API12–16 revision | ✅ 2026-12-01 |
| **API-1** | Migration (next number): `api_keys` (D-API6 columns + section ceiling, IP allowlist, expiry, step-up exemption, revoked) and the `api_access` entry for `org_modules`. RLS on, deny-all; matrix `supabase/tests/api-keys.test.mjs` (clients denied, hash unique, a revoked key cannot be un-revoked by UPDATE). Webhook tables are NOT here: they arrive with their `events` module in API-6 (Q-API7 (a)). New table → exempt from reader ordering, but the reader still ships in the NEXT merge | `migrate-staging` applied; matrix prints `RESULT` |
| **API-2a** | `lib/apiKey.ts`; the key branch in `authenticate()`; `membershipVerdict` key mode; D-API2 exclusions; D-API5 step-up refusal; per-key limiter; `meta.api_key_id` in audit; principal kind in `requestMetrics` | Tests: key reads a `view` route; key refused on a `none` section; ceiling narrows; revoked → 401 within 15 s; suspended owner → 401; expired → 401; wrong-env prefix → 401; `/api/me/devices` refuses a key; step-up route → 403 without exemption, 200 with; the route-auth fitness test covers the key path |
| **API-2b** | Issuance API under `/api/settings/api-keys` (admin + step-up + `api_access` on): create system member (D-API16 default ceiling), issue, list, revoke, set ceiling/IP/expiry/step-up exemption; platform console toggle for `api_access` | On staging: platform turns it on for the demo org; admin issues a system key; `curl` lists trucks; revoke; same `curl` → 401 |
| **API-3** | **Settings → API access** (D-API17–20): Tokens / Requests / Activity tabs, create-and-approve drawer with the derived scope grid and presets, one-time reveal, Replace with grace period, Revoke, request-access flow, expiry notices, "System" badge in Members; gate tags + `scripts/api-route-index.mjs` + `docs/api/ROUTES.generated.md` (incl. the shrink-only "role-gated: full-access tokens only" list, D-API18) + `lint:api-route-index` in `ci.yml`. ⚠ If a recorded tutorial scenario visits Settings, its new requests need answers in `apps/web/tutorials/stub.ts` | On staging: a dispatcher requests a token; the admin narrows a scope and approves; the token reads an allowed section, gets 403 on an unticked one and 403 `token_scope_too_narrow` on a role-only route; Replace keeps the old token alive for the chosen grace; the page works at desk and phone width |
| **API-4** | **`/v1` foundation** (D-API13/14): `/v1` router + envelope + cursor paging + `updated_since`; `packages/shared/src/publicApi/`; `Idempotency-Key` replay store (24 h); OpenAPI generator → `docs/api/openapi.v1.json`; `lint:api-compat` in `ci.yml`; first resources, read-only: `trucks`, `trailers`, `drivers`, `loads`, `fuel-transactions` | A `s360_test_` key pages through all five on staging with `updated_since`; a PR that renames a field goes red on `lint:api-compat` |
| **API-4a** *(split 2026-12-02)* | The `/v1` foundation with one resource, `drivers`: `routes/v1.ts` mounted from the `V1_RESOURCES` catalogue, cursor paging over `(updated_at, id)`, `updated_since`, the v1 error body with `request_id`, the route walk and gate tests seeing `/v1`, `docs/api/openapi.v1.json` + `lint:api-compat` in `ci.yml`, `docs/api/CHANGELOG.md` | A staging `s360_test_` token pages `/v1/drivers` with `limit=2` to the end and resumes with `updated_since`; a token without Drivers gets 403 |
| **API-4t** | Migration: `trailers` gets the `set_updated_at` trigger every other API-4 table has (measured: it has the column and no trigger, so `updated_since` would miss every edit). Its own merge, before trailers' reader | `migrate-staging` applied; editing a trailer moves its `updated_at` |
| **API-4b** | `trucks`, `trailers`, `loads`, `fuel-transactions`: each gets a shared Zod row contract (none exists today: the web reads three of them straight from PostgREST with a local TS type, and dispatch's row is typed only in the web) and a `/v1` read in its owning module | The API-4 "done when" above, all five |
| **API-4i** | The `Idempotency-Key` replay store (migration, then middleware): before the first `/v1` write, so it ships with API-5w's first write wave, not with the reads | A retried POST with the same key and body gets the first answer |
| **API-5** | **Developer portal** `/developers` (D-API15): renders the OpenAPI file, first-call guide, limits, changelog, access-request address | Opens without sign-in on staging; every `/v1` path in the spec appears |
| **API-5w** *(waves, one PR per section)* | `/v1` coverage, ordered by the key-usage counts of D-API12: per section, list/get plus the writes its pages offer (with idempotency). Sections: fuel, dispatch, safety, hazmat, roster, equipment, recruitment, accounting, billing, maintenance. A generated coverage table in the portal shows what `/v1` has per section | Each wave: the compat gate is green, resources are in the spec, and a test proves the section's `requireSection` refuses a key without access |
| **API-6** *(after platform Phase 2, Q-API7 (a))* | Outgoing webhooks (D-API8): the `events` module, its three tables (migration), `webhookEventsContract.ts`, `emitEvent`, `webhook_deliver` queue kind (consumer — `docs/WORKER-DEPLOYMENT.md`), signing, retries, SSRF guard, the eight events of Q-API4, Developers → Webhooks tab, nightly reconciliation | A test endpoint receives a signed `test.ping` and a real event; the signature verifies with the portal's recipe; a 500 retries on schedule |
| **API-7** *(trigger: a partner app serving many carriers, or an AI client)* | OAuth 2.1 (authorization code + PKCE, client credentials) and the MCP adapter (= AIN-8) | Requires PH-50/PH-51 for the modules it reads |

An outside partner can integrate against the sandbox at the end of **API-4** (reads) and read the
docs at **API-5**. Before a **production** key goes to an outside company, A-API1 (terms) must exist.

---

## 5. Risks

| Risk | Answer |
|---|---|
| A leaked key | Hash-only storage, expiry, IP allowlist, ceiling, revoke in ≤ 15 s, `last_used_ip` on the Developers page, audit trail by `api_key_id`; GitHub secret scanning can be registered for the `s360_live_` prefix later |
| A system key with `admin` role does something a person would have been asked to confirm | D-API5: refused unless an admin, under step-up, ticked the exemption |
| The parallel system breaks when an internal route changes | D-API3 + Q-API2: in the monorepo, CI catches it; outside it, the Stable tier is the answer and becomes the trigger for API-5 |
| Webhook storms (backfills emit thousands of events) | Backfill paths call `emitEvent` with `{ quiet: true }` (no event) unless the event type says otherwise; per-endpoint concurrency 4 |
| Webhook delivery used to probe our network | `ssrfGuard`, no redirects, HTTPS only on production |
| An outside partner widens its own access | D-API16: system members start with a `none` ceiling on `settings` and `admin`; keys can never manage keys (D-API2) |
| An outside partner's integration breaks on our release | `/v1` + `lint:api-compat` (D-API14); the complete tier is documented as unversioned |
| `api_access` turned on for an org by mistake | Off by default; only the platform console turns it on, audited in `platform_audit_log` |

---

## 6. What changes for whom

- **Owner / platform:** a switch per organization in the platform console.
- **Org admin:** Settings → Developers — create a system member or allow a person a key, see every key
  and when it was last used, revoke it, add webhook endpoints.
- **Everyone else:** nothing visible. A system member appears in the Members list with a "System"
  label, and its actions appear in history under its name.

---

## 7. Open questions (owner)

**Ruled 2026-12-01 by the owner: all seven "as recommended" — Q-API1 (a), Q-API2 superseded by
D-API12 (the consumer is anyone approved, so the Stable tier is built regardless of where our own
system lives), Q-API3 (a), Q-API4 the eight events, Q-API5 (a), Q-API6 (a) for people inside the org
(D-API16), Q-API7 (a).** The question texts below are kept as asked.

**A-API1 — Owner/counsel action, open:** API terms of use (permitted use, no resale or onward
disclosure of the carrier's data, suspension on abuse, data protection, liability). No production key
goes to an outside company before it exists; sandbox keys may. Route it with the other counsel items
(`counsel-review` package).

**Q-API1 — Who may approve?**
(a) Silvicom turns on `api_access` per org, and that org's admin issues keys. (b) Only a Silvicom
platform admin issues keys. (c) Any org admin, no platform switch.
**Recommend (a):** you keep the decision of which companies may integrate at all; inside one, the
admin who already controls the permission matrix controls the keys.

**Q-API2 — Where does the parallel system live?**
(a) Inside this monorepo, as `apps/<name>`, importing `@silvicom/shared`. (b) A separate repository.
**Recommend (a):** the complete tier is then protected by CI — a change that breaks the parallel system
fails its PR. Under (b) every internal route change can break it silently, so API-5 (the Stable tier)
moves up to before the parallel system goes live. *Also: what is the parallel system? Its first needs
decide Q-API4.*

**Q-API3 — May a machine perform confirmed (step-up) actions — card lock/unlock, overrides,
permission changes?**
(a) Refused by default; a per-key exemption set by an admin under step-up. (b) Never. (c) Always.
**Recommend (a).**

**Q-API4 — Which events first?** Proposed eight, each from a module that already writes the fact:
`fuel.transaction.created`, `fuel.card.status_changed`, `alert.created`, `load.status_changed`,
`driver.status_changed` (applicant → hired → terminated), `document.created`, `inspection.created`,
`maintenance.work_order.updated`.
**Recommend:** these eight, unless the parallel system's first needs say otherwise.

**Q-API5 — Key lifetime?**
(a) 365 days default, admin may choose shorter, never "never". (b) 90 days. (c) No expiry.
**Recommend (a):** a system that breaks once a year on a dated, emailed reminder is better than a key
nobody remembers issuing.

**Q-API6 — Personal keys at all, or system members only?**
(a) Both. (b) System members only.
**Recommend (a):** this is your "any user that we approve". A personal key is still off until an admin
allows that person, and it dies with their membership.

**Q-API7 — Lane order (D-PH11: no new module until platform Phase 2 is done).**
Keys belong to the existing `org` module, so API-1 to API-3 start no new module. Webhooks need a new
`events` module.
(a) Build API-1 to API-3 now; start API-4 when Phase 2 is done. (b) Rule `events` an exception and
build straight through. (c) Wait for Phase 2 for all of it.
**Recommend (a).**

---

## 8. Progress log

*(append at the end; newest last)*

- 2026-12-01 — Plan written from the owner's ask; baseline measured on origin/main `0b9a454e9`.
  Waiting on Q-API1–7.
- 2026-12-01 — Owner ruled Q-API1–7 "as recommended", adding: *don't focus on our project — accessible
  from anyone we approve.* Revision D-API12–16 (§2b): `/v1` moves to the main line right after keys;
  the D-API10 argument extended to it; portal + staging sandbox + terms (A-API1); outside partners
  start narrower than admin; steps renumbered (API-4 `/v1` foundation, API-5 portal, API-5w coverage
  waves, API-6 webhooks after Phase 2, API-7 OAuth/MCP). Next: API-1.
- 2026-12-01 — Owner: a Settings page for approving API access, in Samsara's pattern. Added §2c
  (D-API17–21, Q-API8): section × Read/Write grid derived from APP_SECTIONS; presets over a role
  because 40 API files gate on `requireRole` (narrowed tokens refused there, shrink-only list);
  create-and-approve or request-then-approve; Tokens/Requests/Activity tabs; Replace with grace.
  Schema folded into the still-unmerged 0680. API-3 rewritten.
- 2026-12-01 — API-2a built (no migration; 0680 on staging since 18:06Z). `requireAuth` takes an
  `s360_` token beside a JWT: `middleware/apiKeyAuth.ts` → `org/apiKeys/apiKeyPrincipal.ts` resolves it to the
  member's AuthContext. The member's section claim is built with the hook's own rule
  (`toOverrides`/`toUserSectionClaim`/`mergedSectionClaim`). Key lookup **fails closed** (503), unlike
  `membershipVerdict`.
  - **Scopes:** the token's scopes ride on the claim under a Symbol (`packages/shared/src/apiTokenScope.ts`),
    applied inside `resolveSectionAccess`. Every section and surface check, including in-handler
    `callerCan*`, honours them. A plain claim key was not enough, because the admin role ignores claims (D-PERM7).
  - **Narrowed tokens** are refused (403 `token_scope_too_narrow`) at `requireRole`, `requireAdminOnly`,
    `requireNamedPermission` and the `admin` surface gate.
  - **Step-up:** routes refuse a token unless `may_step_up`.
  - **Device routes:** `requireAuthFirstStep`/`requireAuthOverLimit` refuse every token.
  - **Limits, usage, audit:**
    - per-token limiter, per process;
    - usage counted in memory and flushed each minute via `api_key_usage_add`, with last-used stamped;
    - `writeAudit` adds `meta.api_key_id` from an AsyncLocalStorage set by the token branch.
  - **Known limits, stated:**
    - audit rows written inside SQL functions (e.g. 0395's access-cell writer) do not get `api_key_id`;
    - handler code that reads the ROLE rather than a section (e.g. `isAdmin`) answers by `acts_as_role`;
    - the rate limit is per process (×2 across the two API services).
  - The `api_keys` producer waiver ratcheted off (last-used writer); `api_key_requests` stays until issuance.
  - Tests:
    - `apiKeyAuth.test.ts` 30, mutation-checked: removing the cap or the step-up rule fails 4;
    - `apiKey.test.ts`;
    - `apiTokenScope.test.ts` 9;
    - API middleware/org/route-gate suites 696;
    - shared 6,323.
- 2026-12-01 — D-API22: system tokens get their own non-member principal (0683, `api_keys.system_user_id`),
  because a system membership would be picked by the 31 files that list people (recipients,
  assignees). 0683 also lets a scheduled revocation come sooner (Replace grace). Schema-only merge;
  issuance (API-2b) reads it in the next merge.
- 2026-12-01 — API-2b built: `/api/api-keys`, gated in order requireAuth → requireOrg → refuseApiTokens →
  `requireModule("api_access")`, then `requireAdminOnly("api.tokens")`. `api.tokens` is a new
  ADMIN_ONLY capability, so it shows on the Permissions page as "Admin only", per routeGateLedger.
  Every write also needs `requireFreshAuth()`.
  - Endpoints: list, usage, create (system or personal), PATCH, revoke, replace (grace 0/24/168 h via a
    future `revoked_at`); requests list/ask/withdraw for office members, approve/decline for admin.
  - System principal: GoTrue user, banned, no password, `@api.silvicom.invalid`, named
    "<partner> (API)" in `user_profiles`, no membership (D-API22). It is removed again if the key
    insert fails.
  - Approve issues first, then decides `where status = pending`. A lost race revokes the new token
    and answers 409.
  - The `api_access` switch now reads `org_module_enabled`, the same function `requireModule` asks.
  - Caught by a test before merge: the edit schema reused `ipAllowlist.default([])`, so any PATCH
    would have emptied a token's IP list. Edit fields now carry no defaults (contract test pins it).
  - Tests: routes 22, contract 7, apiKeyAuth 30+4 (system/scheduled). API suites 970.
- 2026-12-01 — API-3a built: Settings › API access (`/settings/api`).
  - Admin: Tokens / Requests (count of waiting) / Activity. Create drawer: who it is for (company or
    system, or a member), preset Full / Read-only / Custom, the section × Read/Write grid, expiry, IP
    list, calls per minute, "may perform confirmed actions" in red. One-time reveal with copy and "I
    have stored it" (a close without a copy asks once). Token drawer: read-only grid, Edit, Revoke
    (reason), Replace (0 / 24 h / 7 days). Requests: approve opens the create drawer at what was asked,
    marking any widened box; decline needs a reason. Every write behind the password prompt; the form
    stays mounted behind it, so the re-run sends what was ticked.
  - The grid is never a browser copy of the matrix: new `GET /api/api-keys/access?role=[&userId=]`
    answers a role's (or one member's) reach by `uncappedAccess`, the same claim rule `resolveApiKey`
    holds the token to. Rows are `TOKEN_SCOPE_SECTIONS`, names `SECTION_LABELS`. Only lowered sections
    go into the ceiling, so "nothing unticked" is the empty, unnarrowed ceiling. `ApiTokenView` gained
    `forUserId` (a personal token's grid reads that member's reach).
  - The Settings directory and ⌘K palette now honour a surface's `module` (they did not; only Chat
    teams named one). D-API23 above: the screen starts admin-only. Q-API9 above: no per-request log.
  - Not in this PR: the route index + `lint:api-route-index` (API-3b), the 30-day expiry notice (API-3c).
- 2026-12-01 — API-3b built: the route index. `pnpm gen:api-route-index` writes `docs/api/ROUTES.generated.md`
  from the real app (`apps/api/src/scripts/apiRouteIndex.ts`, over `testing/routeWalk.ts`), and
  `lint:api-route-index` (gates job) fails when it is stale.
  - Each route gets one verdict: within its scopes / any signed-in token / full-access only / refused /
    not by token, plus "confirmed action" for step-up. These are read off the gate markers; `requireSurface`
    now carries `surface` (not a `gateKind`, so the ledger is untouched).
  - Measured: 945 routes — 528 within scopes, 271 full-access only, 43 any signed-in, 16 refused, 88 not by
    token. The 271 is `ROLE_GATED_CEILING` in `scripts/api-route-index.mjs`. The gate fails above it, and below
    it until the ceiling is lowered (shrink-only, D-API18).
  - Found on the way: the walk dropped nested router prefixes (`router.use("/requests", …)`), so
    `/api/api-keys/requests/:id/approve` read as `/api/api-keys/:id/approve`. `testing/recordMountPaths.ts` records
    each mount's path; the gate ledger now sees true paths. One ledger key was corrected:
    `POST /api/maintenance/inspections/:id/delete-record`.
  - Deferred to API-4: request/response schemas per route. `validateBody` carries no schema marker yet; the
    OpenAPI generator is where it is needed.
- 2026-12-01 — API-3c: expiry is never silent. 0689 (its own merge, #2880) widens the notifications CHECK for
  `api_token_expiring`. The next merge adds the hourly `api-token-expiry` scheduler (general lane,
  `org/apiKeys/apiKeyExpiry.ts`):
  - a token at 30, 7 and 1 day(s) from expiry, and once on expiry (within a week of it), notifies the
    org's admins and its creator if still a member;
  - the notice is deduped per token, expiry and threshold;
  - nothing is sent for a token already revoked or scheduled to stop by Replace;
  - the bell links to Settings › API access.
  This closes API-3 (the "System" badge in Members was dropped by D-API22).

- **2026-12-02 — D-API8 amended by OPERATIONS-ORCHESTRATOR-PLAN Q-ORC2 (a), ruled by Miki "as recommended".**
  One event catalogue serves two consumers: outgoing webhooks (this plan) and orchestrator playbooks. The
  `events` module's append-only event table is named **`domain_events`** (was `webhook_events`);
  `webhookEventsContract.ts` becomes `domainEventsContract.ts`, `emitEvent` keeps its name;
  `webhook_endpoints` and `webhook_deliveries` are unchanged. It is still built in API-6's slot, after platform
  Phase 2; playbooks poll core tables until then (D-ORC5).

- 2026-12-02 — **API-3c merged (#2893)**: the expiry notice reads 0689 (renumbered from 0687 by a parallel merge).
- 2026-12-02 — **API-4 split into 4a / 4t / 4b / 4i, measured on origin/main `40955597f`.** Only drivers
  (`GET /api/roster/drivers`) and loads (`GET /api/dispatch/loads`) have an API list today; the web reads
  trucks, trailers and fuel transactions straight from PostgREST, and none of the three — nor dispatch's
  load row — has a shared Zod contract. `/v1` derives from contracts (D-API13), so writing those contracts
  is API-4b's work, not a `/v1` shortcut. And `trailers.updated_at` has no `set_updated_at` trigger, so
  `updated_since` there would silently miss edits: API-4t, a migration in its own merge.
- 2026-12-02 — **API-4a built.**
  - `packages/shared/src/publicApi/`: the list query (`limit` 1–500, default 100; `cursor`;
    `updated_since`, which must carry a zone), the list envelope `{ data, next_cursor }`, the error body
    (`apiErrorSchema` extended with `request_id`), the `V1_RESOURCES` catalogue, `v1DriverSchema` derived
    from `driverListItemSchema` (drops `user_id`, `app_access_enabled`, `identity_source`; adds
    `updated_at`), and `buildOpenApiV1()`.
  - `/v1/drivers` includes archived drivers (with `archived_at`), unlike the roster page's list: a sync by
    `updated_since` must see a driver leave.
  - Paging (`lib/v1Paging.ts`) orders by `(updated_at, id)` and carries the database's own instant in the
    cursor, microseconds included. `updated_since` is inclusive: a boundary row may come twice, never zero times.
  - The route walk, `routeAuth.test.ts` and `routeGates.test.ts` read `/v1` mounts as well as `/api` ones;
    `/v1` shares `/api`'s general rate limits and is kept off the SPA fallback (a JSON 404 instead).
  - The OpenAPI file publishes response objects open (no `additionalProperties: false`), or a strict
    partner client would reject the first field we add, the thing D-API14 promises is safe.
  - `lint:api-compat` compares the generated spec with MAIN's committed copy at the base
    `scripts/lib/gitBaseRef.mjs` finds (moved there from `check-migration-ordering.mjs` so both gates ask
    one question one way). Deprecation is machine-checked: `deprecated` + `x-sunset` ≥ 183 days + a
    CHANGELOG line, and removal only after the sunset.
- 2026-12-02 — **API-4a merged (#2897).** API-4t open as #2901, migration 0693 (#2894 got no CI runs; 0691 and 0692 were taken by parallel merges).
- 2026-12-02 — **API-4b built** (stacked on 4a): `/v1/trucks`, `/v1/trailers`, `/v1/loads`, `/v1/load-stops`,
  `/v1/fuel-transactions`.
  - Trucks, trailers and fills have no Zod contract in the product (the web reads PostgREST into TS
    interfaces), so their `/v1` schemas are tied to `Vehicle`, `Trailer` and `FuelTransaction` at compile
    time: a renamed or retyped field fails `tsc` (mutation-checked). The interfaces gained the real columns
    they lacked (`Trailer.registration_expires_at`, `FuelTransaction.business_date`, `fueled_at_precision`,
    `is_canonical`, `updated_at`) rather than the tie routing around them. Loads and stops `.pick` from
    `loadSchema` / `loadStopSchema`.
  - Enums only where the database holds one: `trailers.status` and `fuel_transactions.tank_type` have no
    CHECK, so they are published as strings.
  - Stops are their own resource: `load_stops` has its own `updated_at` and a stop change does not move
    the load's, so nested stops would be invisible to `updated_since`.
  - Fills: duplicates listed with `is_canonical: false` (a fill that BECOMES a duplicate must reach a sync);
    `fueled_at_precision` published because a date-only fill stores a noon placeholder; `card_ref` not
    published; money held back (Q-API10).
  - `V1Resource.module`: loads and stops also pass `requireModule("dispatch")`, as `/api/dispatch` does.

- 2026-12-02 — **API-5 built: `/developers`**, public and indexable, in `PublicLayout`. A first-call guide
  (token, curl, paging and sync), limits and errors, the reference and the changelog. Nothing on it is
  typed twice:
  - the reference is `buildOpenApiV1()` read by `features/developers/apiReference.ts`, so a field reaches
    the portal in the merge that adds it, and a test holds the portal's fields to the spec's;
  - the changelog moved into `publicApi/changelog.ts` (`V1_CHANGELOG`). `docs/api/CHANGELOG.md` is now
    generated from it by `pnpm gen:api-openapi`, and `lint:api-compat` fails a hand-edited or stale copy;
  - page size and a token's default rate (`API_TOKEN_DEFAULT_RATE_PER_MINUTE`, newly named) are the
    contract's constants.
  The OpenAPI file is downloaded from the page, built in the browser by the same function. Linked from
  Settings › API access ("Developer guide"). The access-request address is `VITE_SUPPORT_EMAIL`. Without
  it, the page says to ask the carrier. Still open before an outside company gets a production token:
  A-API1 (terms).
- 2026-12-02 — **API-4i part 1 (schema only): migration 0698** (0693–0697 contested by parallel orchestrator
  lanes). `api_idempotency_keys` + three service-role functions: `api_idempotency_claim` decides
  claimed / replay / in_progress / mismatch in one statement (`insert … on conflict do nothing`, so two
  retries arriving together cannot both run the write); `_complete` stores an answer below 500 once;
  `_release` frees an unfinished (5xx) attempt. A key is the CALLER's (token id or session user id), not
  the org's. Rows over 24 h free the key; an attempt in progress over 5 min is taken over. Retention 2 days.
  Matrix `api-idempotency.test.mjs` 22 cases. Part 2 (next merge, after migrate-staging): the `/v1`
  middleware — required on POST, replay with `Idempotent-Replayed: true`, 409 in progress, 422 mismatch.
- 2026-12-02 — **API-4i part 2: the `/v1` Idempotency-Key middleware** (`middleware/v1Idempotency.ts`,
  mounted on every `/v1` request after auth; reads pass straight through).
  - Required on POST; optional on PUT, PATCH and DELETE.
  - The hash covers the method, the path with its query, and the RAW body bytes.
  - Outcomes: a replay is the first answer with `Idempotent-Replayed: true`; `409 idempotency_in_progress`
    (`Retry-After: 1`); `422 idempotency_key_reused`; `503 unavailable` when the store is unreachable —
    the write is never run unprotected.
  - An answer below 500 is stored BEFORE it is sent; a 5xx releases the key.
  - Merged only after 0698 was applied on staging (a function reader behind its migration). It goes into
    the changelog with the first `/v1` write, the first time a partner can notice it.
- 2026-12-04 — **API-5w, dispatch wave (no migration).** Owner: "proceed as proposed and recommended".
  - **Order changed, measured:** the plan lists fuel first, but fuel's write-free gap is its money, which
    waits on Q-API10's column. 0 of 22,412 production fills match their `efs_transactions` line on
    `external_ref` (the fill's is `card|invoice|date`, the line's `card|invoice|item|qty|amt|date`), so the
    backfill path for a `currency` column is not yet known, and production's database stopped answering
    the measuring queries. Dispatch went first; fuel follows once the fill↔line link is measured.
  - **One row by id for every resource** (`GET /v1/<resource>/{id}`): each module's list and get go
    through one private row query, so a row the list hides (an applicant on `/v1/drivers`) is a 404 by id
    too. A malformed id is a 404 before a client is made.
  - **`V1_ACTIONS`**, the write catalogue beside `V1_RESOURCES`: the router mounts one POST per entry and
    the spec writes one operation per entry, typed so an action without a handler fails to compile. First
    entry `POST /v1/loads/{id}/dispatch` → `sendLoadToDriver`, the board's Send WITH its audit row, moved
    out of the board's route so both doors write the same meta.
  - **The Idempotency-Key store moved from the whole router to each write, after the gates.** On the
    router it ran before the section gate: a token without Dispatch claimed a key (a database write)
    before its 403. Order now: module → section at manage → idempotency → body.
  - Not in this wave: dispatch exceptions (derived, not change-ordered — they need their own list shape)
    and the dispatches list (`load_dispatches` is append-only with no `updated_at`; paging by `sent_at`
    is a second paging rule, decided when a partner asks). The portal's per-section coverage table is
    still to come.
- 2026-12-06 — **API-5w dispatch wave merged (#3027, merge `eb1b259ab`).** Then, owner: "proceed with
  proper solutions as proposed":
  - **`GET /v1/load-dispatches` (+ by id), no migration.** The "second paging rule" above turned out
    not to be one: `pageByChange` takes the column, and the catalogue names it per resource
    (`V1_RESOURCES[].changedAt`, default `updated_at`; `sent_at` here). Same order, same inclusive
    `updated_since`, same cursor — a partner's sync loop is unchanged. The router passes the column from
    the catalogue, and the spec's sync wording is written from it, so the order is stated once. The row
    is the write's own `LoadDispatch` (one component in the spec, not two). Not published: `recipient`
    (the driver's phone), `provider_message_id`, `sent_by`. ⚠ The list scans by `org_id` and sorts by
    `sent_at` with no `(org_id, sent_at, id)` index — right at today's volume (the table was 0 rows on
    2026-11-27); add the index in the migration that first finds it slow, not before.
  - **Dispatch exceptions: not built — Q-API11** (derived queue, synthetic ids, free-form payloads;
    recommend publishing them as API-6 events).
  - **Q-API10 path measured on production (read-only):** 22,553 fills; 22,087 carry `transaction_id`
    and **all 22,087** join an `efs_transactions` line on `(org_id, transaction_id)`; every joined line
    is `USD`, and no transaction mixes currencies (16,075 join more than one line — fuel plus DEF — all
    in one currency). The other 466 have no `transaction_id`: one week, 2026-02-04 → 02-11, all
    canonical, from before the ingest stored it. So (a) is buildable, as migration **0727**:
    `fuel_transactions.currency` DERIVED by a trigger from the EFS lines sharing the fill's
    `transaction_id` (as `business_date` is, 0287/0444) — both writers store the line before the fill,
    so no writer changes — and back-filled quietly (no `updated_at` move, no satellite rewrite). The
    466 stay null: not known, and `/v1` withholds money for a row whose currency it does not know
    rather than guess. `/v1` publishes `total_cost` / `price_per_gal` with it in the merge after 0727
    is applied on staging (a reader behind its migration).
