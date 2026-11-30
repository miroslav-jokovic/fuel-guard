<script setup lang="ts">
import { AppIcon } from "@silvicom/ui";
import {
  type Icon,
  CheckCircleIcon,
  ExclamationTriangleIcon,
  InformationCircleIcon,
  XCircleIcon,
  XMarkIcon,
} from "@silvicom/ui/icons";
import { useToastStore, type Toast, type ToastVariant } from "@/stores/toast";

const toast = useToastStore();

interface VariantConfig {
  icon: Icon;
  iconClass: string;
  borderClass: string;
  barClass: string;
  bgClass: string;
}

const CONFIG: Record<ToastVariant, VariantConfig> = {
  success: {
    icon: CheckCircleIcon,
    iconClass: "text-success-500",
    borderClass: "border-l-green-500",
    barClass: "bg-success-500",
    bgClass: "bg-surface",
  },
  error: {
    icon: XCircleIcon,
    iconClass: "text-danger-500",
    borderClass: "border-l-red-500",
    barClass: "bg-danger-500",
    bgClass: "bg-surface",
  },
  warning: {
    icon: ExclamationTriangleIcon,
    iconClass: "text-warning-500",
    borderClass: "border-l-amber-500",
    barClass: "bg-warning-500",
    bgClass: "bg-surface",
  },
  info: {
    icon: InformationCircleIcon,
    iconClass: "text-info-500",
    borderClass: "border-l-blue-500",
    barClass: "bg-info-500",
    bgClass: "bg-surface",
  },
};

function cfg(t: Toast): VariantConfig {
  return CONFIG[t.variant];
}

async function runAction(t: Toast) {
  toast.dismiss(t.id);
  await t.action?.onAction();
}
</script>

<template>
  <Teleport to="body">
    <!-- `top` clears the band an installed window's own buttons sit in (D-WD35, `lib/titlebar.ts`):
         on Windows they are painted at the top right, where the first toast lands. 0 elsewhere. -->
    <div
      aria-live="assertive"
      :style="{ top: 'var(--wco-top, 0px)' }"
      class="pointer-events-none fixed inset-0 z-toast flex flex-col items-end justify-start gap-2 p-4 sm:p-6"
    >
      <TransitionGroup
        tag="div"
        class="flex w-full max-w-sm flex-col gap-2"
        enter-active-class="transform transition duration-300 ease-out"
        enter-from-class="translate-x-full opacity-0"
        enter-to-class="translate-x-0 opacity-100"
        leave-active-class="transform transition duration-200 ease-in"
        leave-from-class="translate-x-0 opacity-100"
        leave-to-class="translate-x-full opacity-0"
        move-class="transition-all duration-200"
      >
        <div
          v-for="t in toast.toasts"
          :key="t.id"
          class="pointer-events-auto relative w-full overflow-hidden rounded-surface border-l-4 shadow-overlay ring-1 ring-edge-subtle"
          :class="[cfg(t).borderClass, cfg(t).bgClass]"
          role="alert"
        >
          <div class="flex items-start gap-3 px-4 py-3.5 pr-10">
            <AppIcon
:icon="cfg(t).icon"
              class="mt-0.5 size-5 shrink-0"
              :class="cfg(t).iconClass"
              aria-hidden="true"
            />
            <div class="min-w-0 flex-1">
              <p class="text-sm font-semibold text-ink">{{ t.title }}</p>
              <p v-if="t.message" class="mt-0.5 text-sm leading-snug text-ink-muted">{{ t.message }}</p>
              <!-- One action, and it dismisses. A toast that stayed up after its own action would
                   leave an Undo button for something already undone. -->
              <button
                v-if="t.action"
                type="button"
                class="mt-1.5 rounded-control text-sm font-semibold text-link hover:text-link-hover focus:outline-none focus:ring-2 focus:ring-focus-ring"
                @click="runAction(t)"
              >
                {{ t.action.label }}
              </button>
            </div>
          </div>

          <button
            type="button"
            class="absolute right-2.5 top-2.5 rounded-control p-1 text-ink-tertiary transition-colors hover:bg-surface-muted hover:text-ink-secondary focus:outline-none focus:ring-2 focus:ring-focus-ring"
            :aria-label="`Dismiss ${t.variant} notification`"
            @click="toast.dismiss(t.id)"
          >
            <AppIcon :icon="XMarkIcon" class="size-4" aria-hidden="true" />
          </button>

          <div
            v-if="t.duration > 0"
            class="absolute bottom-0 left-0 h-0.5"
            :class="cfg(t).barClass"
            :style="`width: 100%; animation: fg-shrink ${t.duration}ms linear forwards`"
          />
        </div>
      </TransitionGroup>
    </div>
  </Teleport>
</template>

<style scoped>
@keyframes fg-shrink {
  from {
    width: 100%;
  }
  to {
    width: 0%;
  }
}
</style>
