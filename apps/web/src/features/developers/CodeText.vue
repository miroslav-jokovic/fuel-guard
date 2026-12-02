<script setup lang="ts">
import { computed } from "vue";
import { codeSpans } from "./apiReference";

/**
 * Text whose backtick runs are code (`publicApi/changelog.ts`, the spec's descriptions). Rendered as
 * elements, never `v-html`: the text comes from our own contracts, but a portal is a public page and
 * there is no reason to make that safety depend on who last edited a description.
 */
const props = defineProps<{ text: string }>();
const runs = computed(() => codeSpans(props.text));
</script>

<template>
  <span
    ><template v-for="(run, i) in runs" :key="i"
      ><code v-if="run.code" class="rounded-detail bg-surface-subtle px-1 py-0.5 font-mono text-xs text-ink">{{
        run.text
      }}</code
      ><template v-else>{{ run.text }}</template></template
    ></span
  >
</template>
