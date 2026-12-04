<script setup lang="ts">
import { computed } from "vue";
import { AppButton as BaseButton } from "@silvicom/ui";
import { BADGE_BASE, toneClass } from "@/lib/badges";
import { useDriverSentPapers } from "./usePaperIntake";

/**
 * The Drivers page's way to the photos drivers sent (DOC2, Q-DA4): a med card sent from a truck waits for Safety, and
 * a list that lives on the scanner page would be found only by somebody scanning. Shown only while something waits,
 * with how many; it opens the page the queue is filed from. The read is the queue's own, so the count and the list
 * are one answer.
 */
const sent = useDriverSentPapers();
const count = computed(() => sent.data.value?.items.length ?? 0);
</script>

<template>
  <BaseButton v-if="count" :to="{ name: 'driver-paper-intake' }" data-testid="sent-by-drivers-link">
    Sent by drivers <span :class="['ml-1.5', BADGE_BASE, toneClass('info')]">{{ count }}</span>
  </BaseButton>
</template>
