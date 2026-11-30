<script setup lang="ts">
import { computed } from "vue";
import { AppIcon, AppAvatar } from "@silvicom/ui";
import {
  ChevronUpDownIcon,
  SchemeDarkIcon,
  SchemeLightIcon,
  SchemeSystemIcon,
} from "@silvicom/ui/icons";
import { useColorScheme, type ColorScheme } from "@/composables/useColorScheme";
import { useTextSize, type TextSize } from "@/composables/useTextSize";
import { USER_ROLE_LABELS, type UserRole } from "@silvicom/shared";
import KebabMenu from "@/components/KebabMenu.vue";
import { useServedRelease } from "@/composables/useServedRelease";
import { useMyAlertsPanel } from "@/features/settings/useMyAlertsPanel";
import { useSignedInDevicesPanel } from "@/features/settings/useSignedInDevices";
import { askToInstall, installWay } from "@/lib/installApp";

const props = defineProps<{
  email: string | null;
  /** The person's display name (0301); absent, the email stands where it always did. */
  name?: string | null;
  role: UserRole | null;
  collapsed?: boolean;
  /** 48 px under the touch floor (DESIGN-SYSTEM-CONTRACT.md §9 rule 1): the rail's avatar was 36 (D3's crawl). */
  touch?: boolean;
}>();

/**
 * There is no Settings link in this menu any more (SIDEBAR-REDESIGN-PLAN.md D-SB4). It was added when
 * Settings sat at the bottom of a sidebar too long to see the end of; since the redesign Settings is
 * in the sidebar's fixed footer directly above this menu, and two Settings links 40 px apart are
 * exactly the "two ways to the same place" the redesign is removing.
 */

const emit = defineEmits<{ signOut: [] }>();

/**
 * Appearance lives in the account menu rather than in Settings because it is a per-device
 * preference, not an org one — the same person wants dark on a night dispatch shift and light in a
 * sunlit cab, and neither choice should follow them onto another machine.
 */
const { scheme, set } = useColorScheme();
const SCHEME_OPTIONS: { value: ColorScheme; label: string; icon: typeof SchemeSystemIcon }[] = [
  { value: "system", label: "System", icon: SchemeSystemIcon },
  { value: "light", label: "Light", icon: SchemeLightIcon },
  { value: "dark", label: "Dark", icon: SchemeDarkIcon },
];

/**
 * Text size (TEXT-SIZE-PLAN.md D-TS4), beside the colour scheme for the same per-device reason. The
 * glyph above each label is drawn at that size's own step, so the choice is visible before it is made.
 */
const textSize = useTextSize();
const TEXT_SIZE_OPTIONS: { value: TextSize; label: string; glyph: string }[] = [
  { value: "compact", label: "Compact", glyph: "text-xs" },
  { value: "standard", label: "Standard", glyph: "text-sm" },
  { value: "large", label: "Large", glyph: "text-base" },
];

/**
 * The release this page is (R6, D-REL10), last in the menu: the screenshot to ask for when somebody
 * says "it still looks the same", one click from anywhere. Hidden until it is known.
 */
const release = useServedRelease();

/**
 * "My alerts" (HOME-TIME-PLAN D-HT17): what this person is told, and how. Here and not in Settings
 * because it is the person's own answer — a dispatcher has no Settings to open.
 */
const myAlerts = useMyAlertsPanel();
/** "Signed-in devices" (INSTALLED-APP-PLAN IA-S3): the person's own sign-ins, beside the Sign out that ends this one. */
const devices = useSignedInDevicesPanel();

const roleLabel = computed(() => (props.role ? USER_ROLE_LABELS[props.role] : "Signed in"));
/** What the trigger and the menu head say first: the name if there is one, else the email. */
const headline = computed(() => props.name ?? props.email);
/** The second line: the role, and the email beside it when the first line was a name. */
const subline = computed(() => (props.name && props.email ? `${props.email} · ${roleLabel.value}` : roleLabel.value));
</script>

<template>
  <KebabMenu
    :block="!collapsed"
    :placement="collapsed ? 'right-end' : 'top-start'"
    :trigger-label="`Account menu for ${headline ?? 'signed-in user'}`"
    tone="sidebar"
  >
    <template #trigger>
      <div
        v-if="collapsed"
        class="flex items-center justify-center rounded-surface transition-colors hover:bg-surface-muted"
        :class="touch ? 'size-12' : 'size-9'"
        :title="headline ?? undefined"
      >
        <AppAvatar :label="headline" size="sm" />
      </div>
      <div
        v-else
        class="group flex w-full items-center gap-2.5 rounded-surface px-2 py-1.5 text-left transition-colors hover:bg-surface-muted"
      >
        <AppAvatar :label="headline" />
        <span class="min-w-0 flex-1">
          <span class="block truncate text-sm font-semibold text-ink">{{ headline }}</span>
          <span class="sidebar-muted mt-0.5 block truncate text-xs">{{ subline }}</span>
        </span>
        <AppIcon
          :icon="ChevronUpDownIcon"
          class="sidebar-muted size-4 shrink-0 transition-colors group-hover:text-ink"
          aria-hidden="true"
        />
      </div>
    </template>

    <div class="sidebar-divider border-b px-3 py-2.5">
      <p class="truncate text-sm font-semibold text-ink">{{ headline }}</p>
      <p class="sidebar-muted mt-0.5 truncate text-xs">{{ subline }}</p>
    </div>
    <div class="sidebar-divider my-1 border-t" />
    <p class="sidebar-section-label px-3 pb-1 pt-1.5 text-2xs font-semibold uppercase tracking-wide">
      Appearance
    </p>
    <div class="flex gap-1 px-2 pb-1.5" role="radiogroup" aria-label="Colour scheme">
      <button
        v-for="option in SCHEME_OPTIONS"
        :key="option.value"
        type="button"
        role="radio"
        :aria-checked="scheme === option.value"
        class="flex flex-1 flex-col items-center gap-1 rounded-control px-2 py-1.5 text-2xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        :class="
          scheme === option.value
            ? 'bg-selected-surface text-ink'
            : 'text-ink-muted hover:bg-surface-muted hover:text-ink-secondary'
        "
        @click.stop="set(option.value)"
      >
        <AppIcon :icon="option.icon" class="size-4" aria-hidden="true" />
        {{ option.label }}
      </button>
    </div>
    <p class="sidebar-section-label px-3 pb-1 pt-1.5 text-2xs font-semibold uppercase tracking-wide">
      Text size
    </p>
    <div class="flex gap-1 px-2 pb-1.5" role="radiogroup" aria-label="Text size" data-testid="text-size">
      <button
        v-for="option in TEXT_SIZE_OPTIONS"
        :key="option.value"
        type="button"
        role="radio"
        :aria-checked="textSize.size.value === option.value"
        class="flex flex-1 flex-col items-center gap-1 rounded-control px-2 py-1.5 text-2xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        :class="
          textSize.size.value === option.value
            ? 'bg-selected-surface text-ink'
            : 'text-ink-muted hover:bg-surface-muted hover:text-ink-secondary'
        "
        @click.stop="textSize.set(option.value)"
      >
        <span class="flex h-4 items-end font-semibold leading-none" :class="option.glyph" aria-hidden="true">A</span>
        {{ option.label }}
      </button>
    </div>
    <div class="sidebar-divider mb-1 border-t" />
    <button type="button" class="sidebar-account-item" @click="myAlerts.show()">My alerts</button>
    <button type="button" class="sidebar-account-item" data-testid="signed-in-devices-item" @click="devices.show()">Signed-in devices</button>
    <!-- Only while this browser can still install it (D-WP15): gone once installed, never a dead item. -->
    <button v-if="installWay" type="button" class="sidebar-account-item" data-testid="install-app-item" @click="askToInstall()">
      Install app
    </button>
    <button
      type="button"
      class="sidebar-account-item text-danger-700 hover:text-danger-800"
      @click="emit('signOut')"
    >
      Sign out
    </button>
    <template v-if="release">
      <div class="sidebar-divider mt-1 border-t" />
      <p class="sidebar-muted px-3 py-1.5 text-2xs tabular-nums" data-testid="served-release">Version {{ release }}</p>
    </template>
  </KebabMenu>
</template>
