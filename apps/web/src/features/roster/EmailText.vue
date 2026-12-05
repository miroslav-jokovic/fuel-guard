<script setup lang="ts">
import { computed } from "vue";

/**
 * An address that may wrap only after its "@" (ORC-EM2 design check, 2026-12-05): at 390 px a driver's card
 * broke "…@gmail.co" into "gmail.c" / "o", and the domain is the part the office reads to see it is cut off.
 * A local part too long for its line still breaks (`break-words`); the domain stays whole.
 */
const props = defineProps<{ email: string | null | undefined; empty?: string }>();
const parts = computed(() => {
  const v = props.email ?? "";
  const at = v.lastIndexOf("@");
  return at < 0 ? { local: v, domain: null } : { local: v.slice(0, at + 1), domain: v.slice(at + 1) };
});
</script>

<template>
  <span v-if="props.email" class="break-words">{{ parts.local }}<wbr /><span class="whitespace-nowrap">{{ parts.domain }}</span></span>
  <span v-else>{{ props.empty ?? "" }}</span>
</template>
