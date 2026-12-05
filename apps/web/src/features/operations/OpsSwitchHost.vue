<script setup lang="ts">
import SlideOver from "@/components/SlideOver.vue";
import StepUpPrompt from "@/components/StepUpPrompt.vue";
import type { OpsSwitch } from "./useOpsSwitch";

/**
 * The password step of raising a worker's switch (`useOpsSwitch`), in the drawer Settings › Permissions uses for the
 * same prompt — so the switch, wherever it was pressed, asks the same way and the page under it does not move.
 */
defineProps<{ switcher: OpsSwitch }>();
</script>

<template>
  <SlideOver :open="switcher.stepUpFor.value !== null" title="Confirm your password" @close="switcher.cancel()">
    <StepUpPrompt v-if="switcher.stepUpFor.value" :reason="switcher.stepUpFor.value" @confirmed="switcher.confirmed()" @cancel="switcher.cancel()" />
  </SlideOver>
</template>
