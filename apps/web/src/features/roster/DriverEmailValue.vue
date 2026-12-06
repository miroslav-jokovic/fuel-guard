<script setup lang="ts">
import { AppBadge } from "@silvicom/ui";
import type { DriverDetail } from "@silvicom/shared";
import EmailText from "./EmailText.vue";

/**
 * The Overview's Email fact: the address and who wrote it (D-ORC114). Read-only, like every value on the
 * Overview (D-DP6): the change is the Edit driver drawer's Email field, which says what saving it means.
 * Whether the address looks cut off is the card's own sentence under the facts, the way the licence
 * card says what screening lacks — so this value carries no second "cut off" badge.
 */
const props = defineProps<{ driver: Pick<DriverDetail, "email" | "email_source"> }>();
const SOURCE: Record<"mcleod" | "manual", string> = { mcleod: "From McLeod", manual: "Typed in 360" };
</script>

<template>
  <span v-if="!props.driver.email" class="font-normal text-ink-tertiary">—</span>
  <span v-else class="inline-flex flex-wrap items-center gap-2">
    <EmailText :email="props.driver.email" data-test="driver-email-value" />
    <AppBadge v-if="props.driver.email_source" tone="neutral" data-test="driver-email-source">
      {{ SOURCE[props.driver.email_source] }}
    </AppBadge>
  </span>
</template>
