<script setup lang="ts">
import { computed } from "vue";
import type { FollowUpLine } from "@silvicom/shared";
import { AppBadge, AppButton } from "@silvicom/ui";
import SlideOver from "@/components/SlideOver.vue";
import { formatPhone, phoneDialString } from "@/lib/format";
import FollowUpDecision from "./FollowUpDecision.vue";
import { stateBadge, unitLabel } from "./followUpRows";

/**
 * Several follow-ups, one act (WARNING-DESK-V2-PLAN C2):
 * - **one person's lines** (By driver, D-WD26): the driver with three problems is one call — the number,
 *   every line, and "Called the driver" or "No answer" written to all of them in one transaction;
 * - **the ticked lines** (the bulk bar, D-WD30): the day-one backlog closed with one outcome and one note
 *   instead of thirty times.
 * The lines are listed so the person sees what the one Save covers; each opens on its own.
 */
const props = defineProps<{ open: boolean; title: string; description?: string; lines: readonly FollowUpLine[]; phone?: string | null }>();
const emit = defineEmits<{ close: []; "open-line": [id: string]; done: [] }>();
const dial = computed(() => phoneDialString(props.phone ?? null));
</script>

<template>
  <SlideOver :open="open" :title="title" :description="description" size="lg" @close="emit('close')">
    <div class="space-y-6">
      <section v-if="phone" aria-labelledby="group-call" class="space-y-1">
        <h3 id="group-call" class="text-sm font-semibold text-ink">One call covers all of these</h3>
        <a v-if="dial" :href="`tel:${dial}`" class="inline-flex min-h-12 items-center text-sm font-medium text-link hover:text-link-hover" data-test="group-tel">{{ formatPhone(phone) }}</a>
        <p v-else class="text-sm text-ink-secondary">{{ phone }}</p>
      </section>
      <section aria-labelledby="group-lines">
        <h3 id="group-lines" class="text-sm font-semibold text-ink">{{ lines.length === 1 ? "One follow-up" : `${lines.length} follow-ups` }}</h3>
        <ul class="mt-2 divide-y divide-edge-subtle" data-test="group-lines">
          <li v-for="l in lines" :key="l.id">
            <AppButton variant="ghost" size="row" class="min-h-12 justify-between" @click="emit('open-line', l.id)">
              <span class="min-w-0">
                <span class="block text-sm font-medium text-ink">{{ l.ruleLabel }}</span>
                <span class="block text-xs text-ink-tertiary">{{ unitLabel(l) || l.subjectName }}</span>
              </span>
              <AppBadge :tone="stateBadge(l).tone">{{ stateBadge(l).text }}</AppBadge>
            </AppButton>
          </li>
        </ul>
      </section>
    </div>
    <template v-if="lines.length" #footer>
      <FollowUpDecision :lines="lines" @closed="emit('done')" />
    </template>
  </SlideOver>
</template>
