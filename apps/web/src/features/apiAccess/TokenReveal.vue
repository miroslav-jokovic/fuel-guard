<script setup lang="ts">
import { ref } from "vue";
import { AppButton as BaseButton, AppCallout } from "@silvicom/ui";

/**
 * The one time a token is shown (INTEGRATION-API-PLAN D-API20; Samsara's rule). It is never stored and
 * never sent again: lost means Replace. So the panel offers a copy button, and closing without having
 * copied asks once — "I have stored it" is the only way out that does not ask.
 */
const props = defineProps<{ token: string; name: string }>();
const emit = defineEmits<{ done: [] }>();

const copied = ref(false);
const askedOnce = ref(false);

async function copy(): Promise<void> {
  await navigator.clipboard.writeText(props.token);
  copied.value = true;
}

/** "I have stored it" closes at once; a close without a copy asks first, once. */
function done(stored: boolean): void {
  if (stored || copied.value || askedOnce.value) {
    emit("done");
    return;
  }
  askedOnce.value = true;
}
defineExpose({ done });
</script>

<template>
  <div class="space-y-4">
    <AppCallout tone="warning">This is the only time the token for {{ name }} is shown. Store it now; if it is lost, replace it.</AppCallout>
    <div class="rounded-control bg-surface-subtle p-3 ring-1 ring-edge-subtle">
      <code class="block break-all font-mono text-sm text-ink" data-testid="issued-token">{{ token }}</code>
    </div>
    <div class="flex flex-wrap items-center gap-2">
      <BaseButton @click="copy">{{ copied ? "Copied" : "Copy token" }}</BaseButton>
      <BaseButton variant="primary" @click="done(true)">I have stored it</BaseButton>
    </div>
    <p v-if="askedOnce && !copied" class="text-sm text-warning-700" role="alert">
      You have not copied the token. Close again to leave without it — it cannot be shown later.
    </p>
  </div>
</template>
