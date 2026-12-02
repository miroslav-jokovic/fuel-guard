<script setup lang="ts">
import { computed } from "vue";
import { AppButton as BaseButton, AppCard as BaseCard } from "@silvicom/ui";
import {
  API_TOKEN_DEFAULT_RATE_PER_MINUTE,
  V1_CHANGELOG,
  V1_DEFAULT_LIMIT,
  V1_MAX_LIMIT,
  buildOpenApiV1,
} from "@silvicom/shared";
import { COMPANY_NAME, PRODUCT_NAME, supportEmail } from "@/features/legal/legalMeta";
import CodeText from "@/features/developers/CodeText.vue";
import ResourceReference from "@/features/developers/ResourceReference.vue";
import { buildApiReference } from "@/features/developers/apiReference";

/**
 * `/developers` — the public developer portal (INTEGRATION-API-PLAN API-5, D-API15).
 *
 * ── WHO READS IT ─────────────────────────────────────────────────────────────────────────────────
 * A developer at a carrier's partner (a TMS, a payroll or insurance system) who has been told "we use
 * Silvicom 360, read our drivers from it", and the carrier's own IT. Neither has a login, so the page is
 * public, in `PublicLayout`, and indexable: a partner finds an API by searching for it.
 *
 * ── NOTHING ON IT IS TYPED TWICE ─────────────────────────────────────────────────────────────────
 * The reference is `buildOpenApiV1()` (the generator's own function) read by `apiReference.ts`; the
 * changelog is `V1_CHANGELOG`, which also writes `docs/api/CHANGELOG.md`; the page size and the token's
 * default rate are the contract's constants. The guide's prose is the only hand-written part, and it
 * names no field. The downloadable spec is built in the browser from the same function, so it is the
 * file in `docs/api/openapi.v1.json` byte for byte (`api-openapi.mjs --check` holds that file to it).
 *
 * The host in the examples is the page's own origin: the API is served from the same host as the app,
 * so a reader on staging is shown staging, and one on production is shown production.
 */
const spec = buildOpenApiV1();
const reference = buildApiReference(spec as Record<string, unknown>);
const origin = typeof window === "undefined" ? "" : window.location.origin;
const email = computed(() => supportEmail());

const firstCall = `curl -H "Authorization: Bearer s360_test_…" \\
  "${origin}/v1/drivers?limit=2"`;

const firstAnswer = `{
  "data": [ { "id": "…", "full_name": "…", "status": "active", "updated_at": "2026-12-01T14:03:22.118Z", … } ],
  "next_cursor": "eyJ1Ijoi…"
}`;

const errorBody = `{ "error": { "code": "token_expired", "message": "…", "request_id": "…" } }`;

function downloadSpec(): void {
  const blob = new Blob([`${JSON.stringify(spec, null, 2)}\n`], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "silvicom-360-openapi.v1.json";
  link.click();
  URL.revokeObjectURL(url);
}
</script>

<template>
  <article class="mx-auto max-w-4xl space-y-8">
    <header class="space-y-3">
      <h1 class="text-2xl font-semibold tracking-tight text-ink sm:text-3xl">{{ PRODUCT_NAME }} API</h1>
      <p class="text-base text-ink-secondary">
        Read a carrier's drivers, equipment, loads and fuel from your own system, with a token the carrier
        issues to you. Version 1 only grows: nothing you build on is removed without six months' notice.
      </p>
      <!-- Plain anchors, not RouterLinks: the router has no scrollBehavior, and a hash on this page is the browser's job. -->
      <div class="flex flex-wrap items-center gap-x-5 gap-y-2">
        <BaseButton variant="primary" @click="downloadSpec">Download the OpenAPI file</BaseButton>
        <a href="#reference" class="text-sm font-medium text-link hover:text-link-hover">Reference</a>
        <a href="#changelog" class="text-sm font-medium text-link hover:text-link-hover">Changelog</a>
      </div>
    </header>

    <section class="space-y-3" aria-labelledby="get-a-token">
      <h2 id="get-a-token" class="text-lg font-semibold text-ink">1. Get a token</h2>
      <div class="space-y-3 text-sm leading-relaxed text-ink-secondary">
        <p>
          A token belongs to one carrier and reads only that carrier's data. The carrier's administrator
          creates it in <span class="font-medium text-ink">Settings › API access</span>, chooses what it may
          read, and gives it to you once — it is never shown again, so keep it in your secret store.
        </p>
        <p>
          Tokens starting <code class="font-mono text-ink">s360_test_</code> work on the test system and
          <code class="font-mono text-ink">s360_live_</code> on production; neither works on the other. A token
          expires within a year, and the administrator can revoke it or limit it to your addresses.
        </p>
        <p v-if="email">
          Building for several carriers, or need a test token to start with? Write to
          <a :href="`mailto:${email}`" class="text-link hover:text-link-hover">{{ email }}</a> with your company
          and what you are building.
        </p>
        <p v-else>
          Building for several carriers? Ask the carrier you work with to put you in touch with {{ COMPANY_NAME }}.
        </p>
      </div>
    </section>

    <section class="space-y-3" aria-labelledby="first-call">
      <h2 id="first-call" class="text-lg font-semibold text-ink">2. Make the first call</h2>
      <p class="text-sm leading-relaxed text-ink-secondary">Send the token as a bearer token. Two drivers:</p>
      <pre class="overflow-x-auto rounded-surface bg-surface-subtle p-4 font-mono text-xs text-ink ring-1 ring-edge-subtle">{{ firstCall }}</pre>
      <pre class="overflow-x-auto rounded-surface bg-surface-subtle p-4 font-mono text-xs text-ink ring-1 ring-edge-subtle">{{ firstAnswer }}</pre>
    </section>

    <section class="space-y-3" aria-labelledby="sync">
      <h2 id="sync" class="text-lg font-semibold text-ink">3. Page through, then keep in sync</h2>
      <div class="space-y-3 text-sm leading-relaxed text-ink-secondary">
        <p>
          Every list returns rows oldest change first, {{ V1_DEFAULT_LIMIT }} at a time unless you send
          <code class="font-mono text-ink">limit</code> (at most {{ V1_MAX_LIMIT }}). When
          <code class="font-mono text-ink">next_cursor</code> is not null, send it back as
          <code class="font-mono text-ink">cursor</code> for the next page; null means you have everything.
        </p>
        <p>
          To stay in sync, keep the newest <code class="font-mono text-ink">updated_at</code> you have seen and
          send it as <code class="font-mono text-ink">updated_since</code> next time: you get only what changed,
          that row included, so store rows by <code class="font-mono text-ink">id</code> and a repeat is harmless.
          Nothing is ever left out to hide it — archived drivers, sold trucks and canceled loads stay in the
          lists with their status, so your copy sees them leave.
        </p>
      </div>
    </section>

    <section class="space-y-3" aria-labelledby="limits">
      <h2 id="limits" class="text-lg font-semibold text-ink">Limits and errors</h2>
      <div class="space-y-3 text-sm leading-relaxed text-ink-secondary">
        <p>
          A token may make {{ API_TOKEN_DEFAULT_RATE_PER_MINUTE }} requests a minute unless the carrier sets
          another number. Past it the answer is <code class="font-mono text-ink">429</code>; the
          <code class="font-mono text-ink">RateLimit</code> header says when the minute resets.
        </p>
        <p>
          Every error has one shape, and its <code class="font-mono text-ink">code</code> says what to do — an
          expired or revoked token needs a new one from the carrier; a <code class="font-mono text-ink">403</code>
          means the token's scopes do not cover what you asked for.
        </p>
        <pre class="overflow-x-auto rounded-surface bg-surface-subtle p-4 font-mono text-xs text-ink ring-1 ring-edge-subtle">{{ errorBody }}</pre>
        <p>
          The same <code class="font-mono text-ink">request_id</code> is in the
          <code class="font-mono text-ink">X-Request-Id</code> header of every answer. Quote it when you ask for
          help and we can find the request.
        </p>
      </div>
    </section>

    <section id="reference" class="space-y-4" aria-labelledby="reference-heading">
      <h2 id="reference-heading" class="text-lg font-semibold text-ink">Reference</h2>
      <p class="text-sm text-ink-secondary">
        Every list takes <code class="font-mono text-ink">limit</code>, <code class="font-mono text-ink">cursor</code>
        and <code class="font-mono text-ink">updated_since</code>, and answers
        <code class="font-mono text-ink">{ "data": [rows], "next_cursor" }</code>. Instants are ISO-8601 in UTC;
        days are <code class="font-mono text-ink">YYYY-MM-DD</code> in the carrier's time zone. New fields may
        appear in a row at any time — read the ones you know and ignore the rest.
      </p>
      <ResourceReference v-for="resource in reference" :key="resource.id" :resource="resource" />
    </section>

    <section id="changelog" class="space-y-4" aria-labelledby="changelog-heading">
      <h2 id="changelog-heading" class="text-lg font-semibold text-ink">Changelog</h2>
      <BaseCard v-for="(entry, i) in V1_CHANGELOG" :key="i">
        <h3 class="text-sm font-semibold text-ink">
          <time :datetime="entry.date">{{ entry.date }}</time> — {{ entry.title }}
        </h3>
        <ul class="mt-3 list-disc space-y-1.5 pl-5 text-sm text-ink-secondary">
          <li v-for="(item, j) in entry.items" :key="j"><CodeText :text="item" /></li>
        </ul>
      </BaseCard>
    </section>
  </article>
</template>
