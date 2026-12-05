<script setup lang="ts">
import { useId } from "vue";

/**
 * A titled block on a Settings page. Two heading looks, one component:
 * - `label` (default): the small uppercase label the McLeod fleets and connection pages use between cards;
 * - `title`: a normal section title, Follow-up rules' "Samsara warnings" (the reference for a Settings page whose
 *   sections are tables; coordinator's check of PR 3075, 12-05: "AI WORKERS" read as a label, not a section).
 */
withDefaults(defineProps<{ title: string; description?: string; heading?: "label" | "title" }>(), { description: undefined, heading: "label" });
const id = useId();
</script>

<template>
  <section class="space-y-3" :aria-labelledby="id">
    <div>
      <h2 v-if="heading === 'title'" :id="id" class="text-lg font-semibold text-ink">{{ title }}</h2>
      <h2 v-else :id="id" class="text-xs font-semibold uppercase tracking-wider text-ink-tertiary">{{ title }}</h2>
      <p v-if="description" :class="heading === 'title' ? 'text-sm text-ink-muted' : 'mt-1 text-sm text-ink-tertiary'">{{ description }}</p>
    </div>
    <slot />
  </section>
</template>
