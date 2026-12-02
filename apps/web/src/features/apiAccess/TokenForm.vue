<script setup lang="ts">
import { computed, watch } from "vue";
import {
  AppCallout,
  AppCheckbox,
  AppFormField as FormField,
  AppInput as BaseInput,
  AppRadioGroup,
  AppSelect,
  AppTextarea,
  QueryState,
} from "@silvicom/ui";
import { TOKEN_ROLES, USER_ROLE_LABELS, type OrgMember, type UserRole } from "@silvicom/shared";
import ScopeGrid from "./ScopeGrid.vue";
import { PRESET_ROLE, isNarrowed, levelsOf, startingLevels, type Levels, type Reach } from "./scopeGrid";
import { draftRole, type TokenDraft } from "./tokenDraft";
import { useTokenAccessQuery } from "./useApiAccess";

/**
 * The fields of a token — create, approve and ask share them (INTEGRATION-API-PLAN D-API18, D-API19).
 *
 * `mode`:
 * - `create` — an admin issues one: who it is for, preset, grid, expiry, addresses, limit, confirmed actions.
 * - `approve` — the same, opened on a request; the grid starts at what was asked and marks any widening.
 * - `ask` — a member's request: a name, the company, the purpose, a preset and the grid. No person, no
 *   limits: those are the approving admin's.
 *
 * Presets set a role and reset the grid; unticking any box turns the preset into Custom over the same
 * role, as Samsara's list turns into a custom scope set.
 */
const props = defineProps<{
  mode: "create" | "approve" | "ask";
  members: readonly OrgMember[];
  /** A request's grid (approve): the starting point, and the yardstick for "widened". */
  askedCeiling?: Reach | null;
}>();
const draft = defineModel<TokenDraft>({ required: true });

const role = computed(() => draftRole(draft.value, props.members));
const userId = computed(() => (draft.value.forKind === "personal" ? draft.value.userId : null));
const access = useTokenAccessQuery(role, userId);
const max = computed<Reach | null>(() => access.data.value ?? null);
const forPartner = computed(() => props.mode === "ask" || draft.value.forKind === "system");

defineExpose({ max });

/** A new role or person, or its reach arriving: start the grid again from the right place. */
watch(
  max,
  (m) => {
    if (!m) return;
    draft.value.levels = props.askedCeiling && props.mode === "approve" ? levelsOf(m, props.askedCeiling) : startingLevels(m, forPartner.value);
  },
  { immediate: true },
);
watch([role, userId], () => {
  if (!access.data.value) draft.value.levels = null;
});

const asked = computed<Levels | null>(() => (props.askedCeiling && max.value ? levelsOf(max.value, props.askedCeiling) : null));

const officeMembers = computed(() =>
  props.members
    .filter((m) => m.role !== "driver" && !m.suspendedAt)
    .map((m) => ({ value: m.userId, label: `${m.fullName ?? m.email ?? m.userId} · ${USER_ROLE_LABELS[m.role as UserRole] ?? m.role}` })),
);
const roleOptions = TOKEN_ROLES.map((r) => ({ value: r, label: USER_ROLE_LABELS[r as UserRole] ?? r }));
const forOptions = [
  { value: "system", label: "A company or system", description: "An integration we approve. It signs in as nobody and is listed under its own name." },
  { value: "personal", label: "A person in this organization", description: "Their own token. It acts as them and stops if their role changes or they leave." },
];
const presetOptions = computed(() =>
  draft.value.forKind === "personal" && props.mode !== "ask"
    ? [
        { value: "full", label: "Everything this person can do" },
        { value: "custom", label: "Custom", description: "Untick what the integration does not need." },
      ]
    : [
        { value: "full", label: "Full access", description: "Acts as an Admin." },
        { value: "readonly", label: "Read-only", description: "Acts as an Auditor: reads what an auditor reads, changes nothing." },
        { value: "custom", label: "Custom", description: "Pick a role, then untick what the integration does not need." },
      ],
);

function setPreset(p: string): void {
  draft.value.preset = p as TokenDraft["preset"];
  if (p !== "custom" && draft.value.forKind === "system") draft.value.customRole = PRESET_ROLE[p as "full" | "readonly"];
  if (max.value) draft.value.levels = startingLevels(max.value, forPartner.value);
}

function setLevels(lv: Levels): void {
  draft.value.levels = lv;
  if (draft.value.preset !== "custom" && max.value && isNarrowed(max.value, lv)) {
    if (draft.value.forKind === "system" || props.mode === "ask") draft.value.customRole = role.value ?? draft.value.customRole;
    draft.value.preset = "custom";
  }
}

const narrowed = computed(() => !!max.value && !!draft.value.levels && isNarrowed(max.value, draft.value.levels));
</script>

<template>
  <div class="space-y-5">
    <FormField v-slot="{ id }" :label="mode === 'ask' ? 'Integration name' : 'Token name'" hint="One token per integration, named after it.">
      <BaseInput :id="id" v-model="draft.name" type="text" maxlength="80" autocomplete="off" />
    </FormField>

    <AppRadioGroup
      v-if="mode !== 'ask'"
      :model-value="draft.forKind"
      :options="forOptions"
      legend="Who it is for"
      @update:model-value="draft.forKind = $event as TokenDraft['forKind']"
    />

    <FormField v-if="mode === 'ask' || draft.forKind === 'system'" v-slot="{ id }" label="Company or system" :hint="mode === 'ask' ? 'Leave empty if it is our own system.' : 'Its actions appear in history as “<name> (API)”.'">
      <BaseInput :id="id" v-model="draft.partnerName" type="text" maxlength="80" autocomplete="off" />
    </FormField>
    <FormField v-else v-slot="{ id }" label="Member">
      <AppSelect :id="id" v-model="draft.userId" :options="officeMembers" placeholder="Choose a member…" />
    </FormField>

    <FormField v-if="mode === 'ask'" v-slot="{ id }" label="What it will do" hint="The admin reads this to decide.">
      <AppTextarea :id="id" v-model="draft.purpose" maxlength="2000" />
    </FormField>

    <AppRadioGroup :model-value="draft.preset" :options="presetOptions" legend="Access" @update:model-value="setPreset(String($event))" />

    <FormField v-if="draft.preset === 'custom' && (mode === 'ask' || draft.forKind === 'system')" v-slot="{ id }" label="Acts as">
      <AppSelect :id="id" v-model="draft.customRole" :options="roleOptions" />
    </FormField>

    <QueryState
      :loading="!!role && access.isLoading.value"
      :error="access.error.value"
      error-text="Could not read what this role can reach."
      compact
      @retry="access.refetch()"
    >
      <template v-if="role && max && draft.levels">
        <ScopeGrid :role="role" :max="max" :model-value="draft.levels" :asked="asked" @update:model-value="setLevels" />
        <p v-if="narrowed" class="mt-2 text-xs text-ink-muted">
          A token with anything unticked cannot call the routes that ask only for a role, such as most of Settings. The API
          route index lists them.
        </p>
      </template>
    </QueryState>

    <template v-if="mode !== 'ask'">
      <div class="grid gap-4 sm:grid-cols-2">
        <FormField v-slot="{ id }" label="Expires in (days)" hint="At most a year.">
          <BaseInput :id="id" v-model.number="draft.expiresInDays" type="number" min="1" max="365" />
        </FormField>
        <FormField v-slot="{ id }" label="Calls per minute">
          <BaseInput :id="id" v-model.number="draft.rateLimitPerMinute" type="number" min="1" max="6000" />
        </FormField>
      </div>
      <FormField v-slot="{ id }" label="Allowed addresses" hint="One IP address or network per line, e.g. 203.0.113.0/24. Empty allows any address.">
        <AppTextarea :id="id" v-model="draft.ipText" />
      </FormField>
      <AppCallout :tone="draft.mayStepUp ? 'danger' : 'info'">
        <AppCheckbox v-model="draft.mayStepUp" label="May perform confirmed actions" />
        <p class="mt-1 text-xs">
          Card holds and unlocks, fuel overrides and the other actions a person must confirm with their password. Leave off
          unless the integration exists to do them.
        </p>
      </AppCallout>
    </template>
  </div>
</template>
