<script setup lang="ts">
import { provideTouchTargets } from "@silvicom/ui";

/**
 * Re-states the touch floor for everything inside it (`packages/ui/src/touchTargets.ts`), shadowing
 * whatever an outer layout provided. `AppShell` provides the SHELL's floor and wraps the page in this
 * one with the PAGE's (`usePhoneFirst` has why the two differ); a component rather than a second
 * `provide` in `AppShell`'s setup, because a component can only provide one answer per key to its
 * whole subtree.
 */
const props = defineProps<{ when: boolean }>();
provideTouchTargets(() => props.when);
</script>

<template>
  <slot />
</template>
