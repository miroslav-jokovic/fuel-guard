# Integration API — plan (2026-12-01)

**Status: PROPOSED — waiting on the owner's rulings Q-API1–Q-API7 (§7).** Decision IDs `D-API*`,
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

**D-API3 — Two tiers, labelled honestly.**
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

**D-API10 — What may ship before PH-50, and what may not.**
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

| Step | What ships | Done when (check on staging) |
|---|---|---|
| **API-0** | This plan; owner rulings on Q-API1–7 recorded in §7 | Rulings written in |
| **API-1** | Migration (next number): `api_keys`; `webhook_endpoints`, `webhook_events`, `webhook_deliveries`; `api_access` entry for `org_modules`; RLS on all four; matrix `supabase/tests/api-keys.test.mjs` (deny-all for clients, one key per hash, `webhook_events` append-only, retention rules). New tables → no reader-ordering hold, but the reader still ships in the NEXT merge (CLAUDE.md) | `migrate-staging` applied; matrix prints `RESULT` |
| **API-2a** | `lib/apiKey.ts`; the key branch in `authenticate()`; `membershipVerdict` key mode; D-API2 exclusions; D-API5 step-up refusal; per-key limiter; `meta.api_key_id` in audit | Tests: key reads a `view` route; key refused on a `none` section; ceiling narrows; revoked → 401 within 15 s; suspended owner → 401; expired → 401; wrong-env prefix → 401; `/api/me/devices` refuses a key; step-up route → 403 without exemption, 200 with; route-auth fitness test covers the key path |
| **API-2b** | Issuance API under `/api/settings/api-keys` (admin + step-up + `api_access` on): create system member, issue, list, revoke, set ceiling/IP/expiry/step-up exemption; platform console toggle for `api_access` | On staging: platform turns it on for the Silvicom org; an admin issues a system key; `curl` with it lists trucks; revoke; the same `curl` gets 401 |
| **API-3** | Web **Settings → Developers**: Keys tab (list, create drawer with one-time reveal, revoke), "System" badge in Members; gate tags + `scripts/api-route-index.mjs` + `docs/api/ROUTES.generated.md` + `lint:api-route-index` in `ci.yml`. ⚠ New page requests need answers in `apps/web/tutorials/stub.ts` if a recorded scenario visits Settings | Page works on staging at desk and phone width; gate goes red when a route is added without regenerating |
| **API-4a** | `webhookEventsContract.ts`; `emitEvent`; `webhook_deliver` queue kind (registered in `queue/registry.ts`, runs on the consumer — `docs/WORKER-DEPLOYMENT.md`); signing; retries; SSRF guard; the events ruled in Q-API4 wired into their modules; Developers → Webhooks tab (endpoints, secret reveal once, "send test event", delivery log, replay) | A test endpoint (e.g. a request bin the owner controls) receives a signed `test.ping` and a real event; signature verifies with the documented recipe; a 500 from the receiver retries on schedule |
| **API-4b** | `Idempotency-Key` replay store; nightly event reconciliation (D-API8 gap) | Same write twice with one key → one row, same answer |
| **API-5** *(trigger: first outside consumer)* | Stable `/v1` over the capability registry, OpenAPI 3.1 from Zod, compatibility policy, served through PH-50's `withOrg` | Requires PH-50 merged for the modules `/v1` reads |
| **API-6** *(trigger: outside app or AI client)* | OAuth 2.1 (authorization code + PKCE, client credentials) and the MCP adapter (= AIN-8) | Requires API-5 and PH-51's ratchet |

Rough size: API-1 to API-4b are about 7 PRs. The parallel system can make its first real call at the
end of **API-2b**.

---

## 5. Risks

| Risk | Answer |
|---|---|
| A leaked key | Hash-only storage, expiry, IP allowlist, ceiling, revoke in ≤ 15 s, `last_used_ip` on the Developers page, audit trail by `api_key_id`; GitHub secret scanning can be registered for the `s360_live_` prefix later |
| A system key with `admin` role does something a person would have been asked to confirm | D-API5: refused unless an admin, under step-up, ticked the exemption |
| The parallel system breaks when an internal route changes | D-API3 + Q-API2: in the monorepo, CI catches it; outside it, the Stable tier is the answer and becomes the trigger for API-5 |
| Webhook storms (backfills emit thousands of events) | Backfill paths call `emitEvent` with `{ quiet: true }` (no event) unless the event type says otherwise; per-endpoint concurrency 4 |
| Webhook delivery used to probe our network | `ssrfGuard`, no redirects, HTTPS only on production |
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
