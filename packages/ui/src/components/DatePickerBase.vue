<script setup lang="ts">
import { computed, ref, useAttrs, watch } from "vue";
import { VueDatePicker } from "@vuepic/vue-datepicker";
import AppIcon from "./AppIcon.vue";
import { CalendarIcon, XMarkIcon } from "../icons";
import { useTouchTargets } from "../touchTargets";
import { maskTypedDate, parseTypedDate, parseTypedDateTime, spellTypedDate, type TypedDateTimeProblem } from "../typedDate";

/**
 * The one date control. Not exported from the barrel — `AppDateField` and `AppDateTimeField` are the
 * shapes it comes in (`AppMonthField` was retired with D-AM6: months are typed into `AppTypedDate` now),
 * and a further caller would be a further opinion
 * about what a date looks like.
 *
 * ── WHY THIS STOPPED BEING `<input type="date">` (D-DS17) ──────────────────────────────────────
 * Both fields were one line each: `AppInput` with a native type. That is not a component, it is a
 * delegation — the control, its calendar, its typography, its focus ring and its idea of a valid
 * date all belonged to the browser, and none of them were the ones in `tokens.generated.css`. Three
 * consequences, all of them visible:
 *
 *   · Chrome, Safari and Firefox draw three different pickers, so the product has three looks on a
 *     field that appears on twenty-five surfaces. Safari's is a stepper with no calendar at all.
 *   · The `--dp-*` block in `tokens.generated.css` has themed VueDatePicker onto the design tokens
 *     since the token pipeline was written — including `--dp-input-padding` and a comment reading
 *     "sizing: match BaseInput / rounded-control controls". That block was written for a picker used
 *     as an INPUT and nothing had ever used it that way: `DateRangeFilter` replaces the trigger
 *     entirely with its own button, so it touches none of it.
 *   · The 2026-08-11 UI audit recorded the gap in §6.1 as "both native date/datetime inputs and a
 *     custom Vue date-range picker without a shared DateField contract", and §6.3 prescribed the
 *     answer: one `DateField`/`DateTimeField` supporting typing, calendar selection, Escape, arrows,
 *     focus return, min/max and clear.
 *
 * `:input-attrs="{ clearable: false }"` is deliberate and is NOT "no clear button": VueDatePicker renders its own
 * clear even when `#dp-input` replaces its input, so the field showed TWO X's side by side — ours
 * (`aria-label="Clear date"`) and the library's (`aria-label="Clear value"`), reported 2026-09-01.
 * Ours is the one that stays: it is the sibling-button shape the 2026-08-11 accessibility audit
 * asked for, where the library's sits inside the input wrap under a label that never says what is
 * being cleared. Pinned by "shows ONE clear control, not the library's as well".
 *
 * ── THE INPUT IS OURS; THE CALENDAR IS THE LIBRARY'S ───────────────────────────────────────────
 * The `#dp-input` slot is used rather than VueDatePicker's own input, and the reason is the CLASS
 * STRING. `inputAttrs.id` would carry the id `AppFormField` generates, but v14 exposes no way to set
 * the input's classes, and this field has to be indistinguishable from `AppInput` beside it — same
 * height, same `ring-1 ring-inset ring-edge-control`, same focus ring, same invalid state. The
 * `--dp-*` variables cannot express a ring. So the slot hands the wiring back, `$attrs` (id,
 * aria-label, disabled, required) land on a real input carrying `AppInput`'s exact class string, and
 * everything below the input — the calendar, the keyboard model, the parsing — stays the library's.
 *
 * ⚠ v14 REGROUPED ITS PROPS and the flat names are still accepted as plain HTML attributes, so a
 * stale one lands silently on the root `<div>` and does nothing. `format` is `formats.input` now and
 * `enable-time-picker` / `is-24` are `time-config`; the first version of this file passed the flat
 * ones and rendered an empty input with no error anywhere. `DateRangeFilter` was carrying the same
 * dead `:enable-time-picker` from before the bump.
 *
 * ── THE DISPLAY FORMAT IS FIXED, NOT LOCALE-DERIVED, AND THAT IS DELIBERATE ────────────────────
 * `MM/dd/yyyy` is what a native input already showed these (US) users, and it is now the same on
 * every machine instead of following whatever locale the browser was started in. It is fixed rather
 * than computed because the format is also the PARSER: `text-input` reads back what `format` writes,
 * and a display format with no matching parser makes typing fail silently — the failure mode the
 * audit's "supports typing" line is about. A locale-aware pair is a real improvement and needs both
 * halves; it is not this change.
 *
 * The wire value never moves: `yyyy-MM-dd` (or `yyyy-MM-dd'T'HH:mm`), the same strings the native
 * inputs produced, so every caller and every API contract is untouched.
 */

defineOptions({ inheritAttrs: false });

const props = withDefaults(
  defineProps<{
    modelValue?: string | null;
    invalid?: boolean;
    disabled?: boolean;
    /** Adds the time half — `AppDateTimeField`'s only difference. */
    withTime?: boolean;
    /** `yyyy-MM-dd`, inclusive. Both are passed straight through to the calendar. */
    minDate?: string | null;
    maxDate?: string | null;
  }>(),
  {
    modelValue: "",
    invalid: false,
    disabled: false,
    withTime: false,
    minDate: null,
    maxDate: null,
  },
);
const emit = defineEmits<{ "update:modelValue": [value: string] }>();
const attrs = useAttrs();

const DATE = "MM/dd/yyyy";
const DATE_TIME = "MM/dd/yyyy HH:mm";

const displayFormat = computed(() =>
  props.withTime ? DATE_TIME : DATE,
);
const modelFormat = computed(() =>
  props.withTime ? "yyyy-MM-dd'T'HH:mm" : "yyyy-MM-dd",
);
const placeholder = computed(() =>
  props.withTime ? "mm/dd/yyyy hh:mm" : "mm/dd/yyyy",
);

/**
 * What the two buttons say. The day field's wording is unchanged to the character — it is asserted
 * by name in `AppDateField.test.ts` ("shows ONE clear control, not the library's as well"), and a
 * screen reader announcing "choose a date" on a control that offers months is the kind of small lie
 * that makes a form untrustworthy to the person who most depends on the label being true.
 */
// D-AM6 retired the month shape, so there is one noun; kept as a name because the two labels share it.
const noun = "date";

/**
 * What the TYPED text means (D-AM6, APPLICATION-SCREEN-MAP §9): the same reading the applicant's box
 * uses, so "1001" is October 1 of this year and "10/1/85" is October 1, 1985 here too.
 *
 * ⚠ Until this, `text-input` was given the display format as its parser, so only an exact `MM/dd/yyyy`
 * was ever accepted, and anything else typed was silently dropped on blur. The date-and-time shape keeps
 * that parser, because a typed time is not something `typedDate.ts` reads. A Date is built from local
 * parts, never from a string, because a calendar day is not an instant.
 */
function deviceToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function readTyped(text: string): Date | null {
  if (props.withTime) {
    const r = parseTypedDateTime(text, deviceToday());
    return r.ok ? new Date(r.year, r.month - 1, r.day, r.hour, r.minute) : null;
  }
  const r = parseTypedDate(text, "any", deviceToday());
  return r.ok ? new Date(r.year, r.month - 1, r.day ?? 1) : null;
}
/**
 * ⚠ The date-and-time shape reads through `parseTypedDateTime` too since the 2026-12-01 audit. The
 * library's own `MM/dd/yyyy HH:mm` parser read "01192026 1330" as January 1 at midnight and a date
 * with no time as midnight, both silently — a drug-test collection saved at the wrong day and hour.
 */
const textInput = computed(() => ({ format: readTyped }));

/**
 * ── WHAT WAS TYPED, AND WHAT IT WAS READ AS (audit 2026-12-01) ─────────────────────────────────
 * Until this, the office box kept whatever was typed — "01191985" stayed "01191985" — never said which
 * date it had taken, and threw away a date that cannot exist ("02302024") without a word: nothing
 * turned red and nothing was saved, so the office found out from a "required" refusal later, or never.
 * Now, like the applicant's `AppTypedDate`: the slashes draw themselves while a date is typed, the
 * date is spelled out under the box whenever what is in the box is not already the plain
 * `MM/DD/YYYY` of it, and a date that cannot be read says why and turns the ring red.
 *
 * `typed` is only what the person typed; it clears when the calendar or the caller sets the value,
 * so a date picked from the calendar shows no sentence.
 */
const typed = ref("");
watch(
  () => props.modelValue,
  (value) => {
    const r = readTyped(typed.value);
    const reads = r ? (props.withTime ? isoDateTime(r) : isoDate(r)) : "";
    if ((value ?? "") !== reads) typed.value = "";
  },
);
const pad = (n: number): string => String(n).padStart(2, "0");
const isoDate = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const isoDateTime = (d: Date): string => `${isoDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

const PROBLEMS: Partial<Record<TypedDateTimeProblem, string>> = {
  badMonth: "There is no such month. Type the month first, then the day.",
  badDay: "That month does not have that day.",
  unreadable: "Type it in numbers, like 01/19/2026.",
  needsTime: "Add the time, like 01/19/2026 13:30.",
  badTime: "Type the time as hours and minutes, like 13:30.",
};

const reading = computed<{ tone: "ok" | "problem"; words: string } | null>(() => {
  const text = typed.value.trim();
  if (!text) return null;
  if (props.withTime) {
    const r = parseTypedDateTime(text, deviceToday());
    if (r.ok) {
      const plain = `${pad(r.month)}/${pad(r.day)}/${r.year} ${pad(r.hour)}:${pad(r.minute)}`;
      return text === plain ? null : { tone: "ok", words: `${spellTypedDate(r.iso.slice(0, 10))} at ${pad(r.hour)}:${pad(r.minute)}` };
    }
    const words = PROBLEMS[r.problem];
    return words ? { tone: "problem", words } : null;
  }
  const r = parseTypedDate(text, "any", deviceToday());
  if (r.ok) return text === `${pad(r.month)}/${pad(r.day ?? 1)}/${r.year}` ? null : { tone: "ok", words: spellTypedDate(r.iso) };
  const words = PROBLEMS[r.problem];
  return words ? { tone: "problem", words } : null;
});
const readingId = `date-reading-${Math.random().toString(36).slice(2, 10)}`;
/** The caller's own `aria-describedby` (an `AppFormField` hint or error) plus the reading's, when shown. */
const describedBy = computed(() => {
  const own = attrs["aria-describedby"] as string | undefined;
  return [own, reading.value ? readingId : undefined].filter(Boolean).join(" ") || undefined;
});
const showsProblem = computed(() => props.invalid || reading.value?.tone === "problem");

/** Masks a typed date (not the date-and-time shape, whose time has no slashes) and hands it on. */
function onTyped(event: Event, libraryInput: (value: string | Event) => void): void {
  const input = event.target as HTMLInputElement;
  const text = props.withTime ? input.value : maskTypedDate(input.value, "any");
  if (input.value !== text) input.value = text;
  typed.value = text;
  libraryInput(text);
}

/** An empty string is not a date; VueDatePicker wants `null` for "nothing chosen". */
const value = computed(() => props.modelValue || null);

/**
 * Cleared emits `""`, not `null`.
 *
 * The native inputs this replaces emitted `""`, callers branch on it (`v === "" ? null : v` in
 * `InspectionItemRow`), and `''::date` is a Postgres error rather than a null — so the string that
 * travels has to keep being the string that travelled.
 */
function onChange(next: string | null) {
  emit("update:modelValue", next ?? "");
}

/**
 * Inside a thumb-pressed layout (`touchTargets.ts`) the input is 48 px like `AppInput`'s, and its two
 * buttons are 48 px wide with it: at 390 px on `/apply` the calendar button measured 36×36 (C3d3b2).
 */
const touchTargets = useTouchTargets();
const INPUT_CLASS =
  "block w-full rounded-control border-0 bg-surface px-3 text-base text-ink ring-1 ring-inset placeholder:text-ink-disabled focus:outline-none focus:ring-2 disabled:cursor-not-allowed disabled:bg-surface-muted disabled:text-ink-disabled sm:text-sm";
</script>

<template>
  <div>
    <VueDatePicker
      :model-value="value"
      :model-type="modelFormat"
      :formats="{ input: displayFormat }"
      :time-config="{ enableTimePicker: withTime, is24: true }"
      :text-input="textInput"
      :min-date="minDate || undefined"
      :max-date="maxDate || undefined"
      :disabled="disabled"
      auto-apply
      teleport
      :input-attrs="{ clearable: false }"
      :ui="touchTargets ? { menu: 'app-date-touch' } : undefined"
      @update:model-value="onChange"
    >
      <template
        #dp-input="{ value: shown, onInput, onEnter, onTab, onClear, onBlur, onKeypress, onPaste, openMenu, toggleMenu, isMenuOpen }"
      >
        <div class="relative">
          <input
            v-bind="$attrs"
            :value="shown"
            :disabled="disabled"
            :placeholder="placeholder"
            :class="[
              INPUT_CLASS,
              touchTargets ? 'h-12' : 'h-9',
              touchTargets ? (shown ? 'pr-24' : 'pr-12') : shown ? 'pr-16' : 'pr-9',
              showsProblem ? 'ring-danger-600 focus:ring-danger-600' : 'ring-edge-control focus:ring-focus-ring',
            ]"
            autocomplete="off"
            :aria-invalid="showsProblem ? 'true' : undefined"
            :aria-describedby="describedBy"
            @input="onTyped($event, onInput)"
            @keydown.enter="onEnter"
            @keydown.tab="onTab"
            @keydown.down.prevent="openMenu"
            @keypress="onKeypress"
            @paste="onPaste"
            @blur="onBlur"
            @click="openMenu"
          />
          <!-- ── THE WAI-ARIA DATE-PICKER-DIALOG SHAPE: A PLAIN INPUT, PLUS A BUTTON ──────────────
               The input is a text field and nothing more. It carried `aria-expanded` for one commit,
               which `aria-allowed-attr` fails on the spot — that attribute is only legal on a role
               that has a popup, and giving a date field `role="combobox"` would then owe an
               `aria-controls` pointing at a menu the library teleports and does not name. The APG
               pattern the 2026-08-11 audit cites puts the state on a sibling BUTTON instead, which is
               what this is.

               Clear sits to the LEFT of the calendar, and both are real siblings rather than
               something inside the input's own hit area — the audit's §6.2 objection to `FilterSelect`
               and `DateRangeFilter` is that they nest a `role="button"` inside their trigger button.

               `mousedown.prevent` keeps focus on the input: without it the button takes focus, the
               input blurs, VueDatePicker commits the half-typed text, and the click lands on a value
               that changed underneath it. -->
          <button
            v-if="shown && !disabled"
            type="button"
            class="absolute inset-y-0 flex items-center justify-center rounded-control text-ink-tertiary hover:text-ink-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            :class="touchTargets ? 'right-12 w-12' : 'right-9 w-7'"
            :aria-label="`Clear ${noun}`"
            @mousedown.prevent
            @click="onClear"
          >
            <AppIcon :icon="XMarkIcon" class="size-4" />
          </button>
          <button
            type="button"
            :disabled="disabled"
            class="absolute inset-y-0 right-0 flex items-center justify-center rounded-r-control text-ink-tertiary hover:text-ink-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:cursor-not-allowed disabled:text-ink-disabled"
            :class="touchTargets ? 'w-12' : 'w-9'"
            aria-haspopup="dialog"
            :aria-expanded="isMenuOpen"
            :aria-label="`Choose a ${noun}`"
            @mousedown.prevent
            @click="toggleMenu"
          >
            <AppIcon :icon="CalendarIcon" class="size-4" />
          </button>
        </div>
      </template>
    </VueDatePicker>
    <!-- What the typed text was read as, or why it cannot be (audit 2026-12-01). Only while something
         typed differs from the plain MM/DD/YYYY of it, so a date picked from the calendar adds no line. -->
    <p
      v-if="reading"
      :id="readingId"
      aria-live="polite"
      :class="['mt-1 text-sm', reading.tone === 'problem' ? 'text-danger-700' : 'text-ink-secondary']"
      data-testid="date-reading"
    >
      {{ reading.words }}
    </p>
  </div>
</template>

<!-- Unscoped: the calendar is TELEPORTED to <body>, outside this component and outside the layout that
     provides the floor, so only a class on the menu itself can carry it. -->
<style>
/*
 * The calendar under a thumb-pressed layout (`touchTargets.ts`, C3d3b2). Measured at 390 px on
 * `/apply`: day cells 35×35 and the month arrows 25×25 — the library's defaults, set as these
 * variables. 44 px each. Seven 44 px columns are 308 px, and the menu measured 326 wide on a 320 px
 * phone with its 260 px minimum gone, so its sides come in from 8 px to 4: 308 + 8 + 2 of border.
 *
 * ⚠ Two classes, not one: the library sets the same variables on `.dp--menu`, and a single class of
 * equal weight would win or lose on stylesheet order.
 */
.dp--menu.app-date-touch {
  --dp-cell-size: 44px;
  --dp-button-height: 44px;
  --dp-month-year-row-height: 44px;
  --dp-month-year-row-button-size: 44px;
  --dp-menu-padding: 6px 4px;
  --dp-menu-min-width: 0;
}
</style>
