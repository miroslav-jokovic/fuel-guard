<script setup lang="ts">
import { AppCard as BaseCard } from "@silvicom/ui";
import CodeText from "./CodeText.vue";
import type { ReferenceResource } from "./apiReference";

/**
 * One `/v1` resource as the portal shows it: the call, what a token needs to make it, and every field
 * of a row. All of it comes from `buildApiReference()` — this component holds layout, not facts.
 *
 * Fields are a description list, not a table: a field's description is a sentence or two, and a
 * four-column table at 390 px would leave it a column four words wide (the small-screen audit's rule).
 */
defineProps<{ resource: ReferenceResource }>();
</script>

<template>
  <BaseCard as="section" :aria-labelledby="`ref-${resource.id}`">
    <h3 :id="`ref-${resource.id}`" class="text-sm font-semibold text-ink">{{ resource.title }}</h3>
    <p class="mt-1 font-mono text-sm text-ink">
      <span class="font-semibold text-brand-600">{{ resource.method }}</span> {{ resource.path }}
    </p>
    <p class="mt-2 text-sm text-ink-secondary">
      <CodeText :text="resource.description ? `${resource.summary}. ${resource.description}` : `${resource.summary}.`" />
    </p>
    <p class="mt-2 text-sm text-ink-muted">
      The token's scopes must include <span class="font-medium text-ink">{{ resource.scope }}</span
      ><template v-if="resource.module">
        , and the carrier must have <span class="font-medium text-ink">{{ resource.module }}</span> switched on</template
      >.
    </p>

    <p class="mt-5 text-xs font-semibold uppercase tracking-wider text-ink-muted">Fields of a row</p>
    <!-- ui-adoption: not-a-fact-list — a field glossary: each term carries its type under it and its value is a sentence and a value set, not one figure. -->
    <dl class="mt-3 divide-y divide-edge-subtle">
      <div v-for="field in resource.fields" :key="field.name" class="grid grid-cols-1 gap-1 py-2.5 sm:grid-cols-[14rem_1fr] sm:gap-4">
        <dt class="min-w-0">
          <span class="font-mono text-sm text-ink">{{ field.name }}</span>
          <span class="block text-xs text-ink-muted">{{ field.type }}{{ field.nullable ? ", or null" : "" }}</span>
        </dt>
        <dd class="text-sm text-ink-secondary">
          <CodeText v-if="field.description" :text="field.description" />
          <span v-else class="text-ink-tertiary">—</span>
          <span v-if="field.values" class="mt-1 block text-xs text-ink-muted">
            One of:
            <template v-for="(value, i) in field.values" :key="value"
              >{{ i > 0 ? ", " : "" }}<code class="font-mono">{{ value }}</code></template
            >
          </span>
        </dd>
      </div>
    </dl>
  </BaseCard>
</template>
