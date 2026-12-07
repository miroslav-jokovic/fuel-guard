<script setup lang="ts">
/**
 * A list's empty state when the search finds rows the OTHER filters hide (Vehicles/Trailers search
 * audit, 2026-12-06). A retired truck's VIN, searched on the list that opens on "In service", said
 * "No vehicles match" — 39 retired trucks and 23 retired trailers could not be found from their own
 * page without first guessing which filter hid them. This says how many, and offers to show them.
 */
import { AppButton } from "@silvicom/ui";

const props = defineProps<{
  /** Rows the search finds once every filter but the search is cleared. */
  hidden: number;
  /** The list's noun, plural ("vehicles"). */
  noun: string;
}>();
defineEmits<{ show: [] }>();
</script>

<template>
  <p v-if="props.hidden > 0">
    None here — {{ props.hidden }} {{ props.hidden === 1 ? props.noun.replace(/s$/, "") : props.noun }}
    {{ props.hidden === 1 ? "matches" : "match" }} outside these filters.
    <AppButton variant="link" @click="$emit('show')">Show {{ props.hidden === 1 ? "it" : "them" }}</AppButton>
  </p>
  <p v-else>No {{ props.noun }} match these filters.</p>
</template>
