<script setup lang="ts">
import { computed } from "vue";
import {
  hiringStep,
  HIRING_STEP_VIA_LABELS,
  type CarrierChecklistRow,
  type HiringChecklist,
  type HiringStepHowMap,
  type HiringChecklistRow,
  type HiringStep,
  type HiringStepKey,
  type HiringStepState,
} from "@silvicom/shared";
import { AppButton as BaseButton, AppCard as BaseCard, AppIcon, AppLinkArrow, QueryState } from "@silvicom/ui";
import { BADGE_BASE, toneClass } from "@/lib/badges";
import { hiringStepStateBadge } from "@/lib/badges.recruiting";
import { hiringArtifactLink } from "@/features/recruitment/hiringArtifacts";
import { formatDate } from "@/lib/format";

/**
 * Where one applicant has got to, a row at a time (B5, `HIRING-UI-PLAN.md` §5, mockup screen 2).
 *
 * ── WHAT A ROW IS ALLOWED TO SAY (D-HUI3) ─────────────────────────────────────────────────────
 * Three questions and nothing else: **what it is** in plain words, **who it is waiting on**, and
 * **the artifact that proves it**. Not a description, not a regulation, not a history — those go in
 * the drawer B6 builds. That discipline is what keeps a fourteen-row list readable, and it is the
 * one `ApplyProgress`'s rows already follow on the applicant's side.
 *
 * ── AND WHAT IT REFUSES TO SAY ────────────────────────────────────────────────────────────────
 * ⚠ Nothing here decides anything. State, blocker, artifact, the next action and both readiness
 * answers arrive folded from `hiringChecklist.ts` in `packages/shared` (D-HM1/D-HM2), so the
 * office's screen and the applicant's own screen cannot tell two stories about one person — the
 * defect `HIRING-MODULE-PLAN.md` §1 records shipping twice. The only things this file owns are the
 * dressing (`badges.recruiting.ts`) and the addresses (`hiringArtifacts.ts`).
 *
 * ── NOT A SHARED PRIMITIVE, ON PURPOSE (D-HUI2 / D-DS18) ──────────────────────────────────────
 * It lives in `features/recruitment/` and moves to `@/components/ui/` when a second surface needs
 * it — the named candidate is the DQF page, which is the same shape for a hired driver (Q-HUI3,
 * ruled: promotion waits until this one has shipped and been used). Building it shared on day one
 * means designing its API by guessing.
 *
 * ── THE PAGE IT SITS ON TODAY ─────────────────────────────────────────────────────────────────
 * `ApplicantRecordPage.vue`, above the five sections. ⚠ **B6 rebuilds that page around this
 * component** — checklist plus `SlideOver`, the five sections becoming drawer bodies — so the rows
 * deliberately do not invent navigation of their own beyond the artifact link.
 */
const props = withDefaults(defineProps<{
  driverId: string;
  /** AS-6 (§4.5): `how` arrives with the applicant's own checklist; other callers pass the fold alone. */
  checklist: (HiringChecklist & { how?: HiringStepHowMap }) | null;
  loading?: boolean;
  error?: string | null;
  /** The page's query is fetching again — the failure's Retry spins while it does (D-US5). */
  retrying?: boolean;
  /**
   * The "Next: …" line under the heading. Off where the page already leads with the next step
   * (`ApplicantSummaryCard`, Applicants redesign 2026-12-01): the same action twice, a screen apart, is noise.
   */
  leadAction?: boolean;
}>(), { leadAction: true, loading: false, error: null, retrying: false });

/**
 * The row is where the work starts (B6).
 *
 * ⚠ The card does not own the drawer, and that is the boundary that keeps this reusable: it says
 * WHICH step the reader chose and nothing about what happens next. Q-HUI3 already names the DQF
 * page as the second consumer that promotes this component out of `features/`, and a drawer wired
 * in here would be a recruitment-shaped assumption baked into it before that move.
 */
const emit = defineEmits<{
  /** A row, or the lead action's step — the page resolves either to the row that holds it (§14). */
  open: [target: { key: HiringStepKey; state: HiringStepState }];
  /** §10 CE2: one of the carrier's own steps — the page opens its drawer. */
  openCarrier: [step: CarrierChecklistRow];
  /**
   * The checklist failed and the reader asked again (D-US5). The card does not own the query, by the
   * same boundary as `open`: the page that fetched it refetches it.
   */
  retry: [];
}>();

/**
 * Progress is a percentage of STEPS, not of screens.
 *
 * ⚠ The applicant's wizard counts screens and this counts steps; mixing them produces a number that
 * moves for the wrong reason. And completed steps stay counted rather than being filtered out —
 * `usePacketCeremony` learned that one the hard way: *"the count a driver is watching must not move
 * while they are watching it."*
 */
const percent = computed(() => {
  const c = props.checklist;
  if (!c || c.total === 0) return 0;
  return Math.round((c.done / c.total) * 100);
});

/**
 * The one action to lead with, as the STEP rather than as a string.
 *
 * ⚠ `action` and not `label` — an instruction, never a completed fact (B4's defect, one field over).
 * B6 needs the step itself as well as its words, because the lead action is now a button that opens
 * the same drawer the row opens: two affordances, one destination, so a recruiter who reads *"Next:
 * verify the medical certificate"* and presses it lands exactly where the row would have taken them.
 */
const nextStep = computed<HiringStep | null>(
  () => props.checklist?.steps.find((s) => s.key === props.checklist?.next) ?? null,
);
const nextAction = computed(() => (nextStep.value ? hiringStep(nextStep.value.key).action : null));

const stepLabel = (key: HiringStepKey): string => hiringStep(key).label;

/**
 * §10 CE2: the carrier's own steps interleaved with the built-in rows, each after the row the fold said
 * (`showAfter`) — the fold places them, this only lays them out. One with no emitted step before it
 * goes first.
 *
 * ⚠ §14 (D-OF1): the built-in rows are the fold's `rows` — Part 1 with its permissions, the driving record
 * with the medical card, the application with its approval — never re-grouped here. A carrier step placed
 * after either half of a merged row shows after that row.
 */
type Row = { kind: "built"; row: HiringChecklistRow } | { kind: "carrier"; step: CarrierChecklistRow };
const rows = computed<Row[]>(() => {
  const c = props.checklist;
  if (!c) return [];
  const carrier = c.carrierSteps ?? [];
  const after = (keys: HiringStepKey[] | null): Row[] =>
    carrier
      .filter((r) => (keys === null ? r.showAfter === null : r.showAfter !== null && keys.includes(r.showAfter)))
      .map((step) => ({ kind: "carrier" as const, step }));
  return [
    ...after(null),
    ...(c.rows ?? []).flatMap((row) => [{ kind: "built" as const, row }, ...after(row.steps.map((s) => s.key))]),
  ];
});

/** A merged row with one half done says which half is left — "Still to do: Medical certificate verified". */
const halfDone = (row: HiringChecklistRow): string | null =>
  row.steps.length > 1 && row.state !== "done" && row.steps.some((s) => s.state === "done") ? row.lead.label : null;

/**
 * The travel answer, in the only form it may honestly take (D-HM9, and B1's own header).
 *
 * ⚠ `readyToTravel` is NOT a boolean and rendering it as a green tick would be reporting a gate
 * nobody has checked: a step in its range with no evidence table is `unmeasured`, and this names it.
 * None is in range since §7 (2026-09-26) moved the orientation videos out — Q-AW23's default — so
 * `ok` can be true, and D-AW7's travel writer refuses on exactly this answer. The branch stays for the
 * next unbuilt step placed before travel. Q-HM5 makes travel a hard gate, so it is not cosmetic.
 */
const travel = computed(() => {
  const r = props.checklist?.readyToTravel;
  if (!r) return null;
  if (r.ok) return { ready: true, sentence: "Everything before the office day is done." };
  const parts: string[] = [];
  if (r.outstanding.length > 0) {
    parts.push(`${r.outstanding.length} step${r.outstanding.length === 1 ? "" : "s"} outstanding`);
  }
  if (r.unmeasured.length > 0) {
    parts.push(`${r.unmeasured.map(stepLabel).join(", ").toLowerCase()} cannot be checked yet`);
  }
  return { ready: false, sentence: `Not ready to travel — ${parts.join(", and ")}.` };
});

/** The row's artifact, once there is one: its words, and somewhere to go if there is anywhere. */
/**
 * The owner's steps nothing can prove yet (D3, D4), named rather than silently absent (§7, Q-AW23).
 * The fold never emits them as rows — a row nobody can tick is a decoration — so they are one line.
 */
const unbuilt = computed(() => (props.checklist?.unbuilt ?? []).map(stepLabel).join(", "));
/**
 * HW8a: steps this carrier has not set up — the orientation videos with no required video listed. Not a
 * row (nothing to tick yet), and not "not built": the office can switch it on, so the line says where.
 */
const unconfigured = computed(() => (props.checklist?.unconfigured ?? []).map(stepLabel).join(", "));

/** The row's artifact once the whole row is done — the host step's, the document the office opens. */
const artifactOf = (row: HiringChecklistRow) => {
  const step = row.state === "done" ? row.steps[0] : null;
  if (!step?.artifact) return null;
  return { ...step.artifact, ...hiringArtifactLink(step.artifact.table, props.driverId) };
};

/**
 * AS-6 (ADD-AND-SEND-PLAN.md §4.5): how a finished row was done — "On the link · 30 Nov" or "In the office ·
 * 30 Nov". Read from the host step (the row's first), as its artifact is, and only once the whole row is done.
 */
const howOf = (row: HiringChecklistRow): string | null => {
  if (row.state !== "done") return null;
  const how = props.checklist?.how?.[row.steps[0]!.key];
  if (!how) return null;
  return [HIRING_STEP_VIA_LABELS[how.via], how.at ? formatDate(how.at) : null, how.by ?? null].filter(Boolean).join(" · ");
};
</script>

<template>
  <BaseCard>
    <div class="space-y-4">
      <!-- ⚠ The heading carries the count IN WORDS and the bar is `aria-hidden`; `ApplyProgress`
           ruled that and nothing here changes it. The live region announces the whole sentence
           atomically rather than one region per badge — twelve chattering rows is not a reading. -->
      <div class="flex items-start justify-between gap-4">
        <div>
          <h2 class="text-sm font-semibold text-ink">
            Hiring
            <span v-if="checklist" class="font-normal text-ink-secondary">
              · {{ checklist.done }} of {{ checklist.total }} done
            </span>
          </h2>
          <!-- ⚠ The lead action is a BUTTON, not a sentence. Before B6 the card said what to do
               next and left the reader to find where — which is the gap between a checklist and a
               board, and the reason §4.2's done-when is about doing the thing rather than seeing
               it. `variant="link"` because it reads as part of the sentence it is in; the variant
               exists for exactly this and its own header says why. -->
          <p v-if="leadAction && nextAction && nextStep" class="mt-1 text-xs text-ink-secondary">
            Next:
            <BaseButton variant="link" class="font-medium text-brand-700" @click="emit('open', nextStep)">
              {{ nextAction }}
            </BaseButton>
          </p>
          <p v-else-if="leadAction && checklist" class="mt-1 text-xs text-ink-secondary">Nothing left to do.</p>
        </div>
        <div v-if="checklist" class="flex shrink-0 items-center gap-2" aria-hidden="true">
          <span class="text-xs tabular-nums text-ink-secondary">{{ percent }}%</span>
          <span class="h-1.5 w-24 overflow-hidden rounded-detail bg-surface-subtle">
            <span class="block h-full rounded-detail bg-brand-500" :style="{ width: `${percent}%` }" />
          </span>
        </div>
      </div>
      <p v-if="checklist" class="sr-only" role="status" aria-atomic="true">
        {{ checklist.done }} of {{ checklist.total }} hiring steps done.
      </p>

      <p v-if="travel" class="text-xs" :class="travel.ready ? 'text-ink-secondary' : 'text-ink'">
        {{ travel.sentence }}
      </p>

      <QueryState
        :loading="Boolean(loading)"
        :error="error || null"
        :error-text="error || undefined"
        :retrying="retrying"
        loading-text="Loading the checklist…"
        compact
        @retry="emit('retry')"
      >
        <ul v-if="checklist" class="divide-y divide-edge border-t border-edge">
          <template v-for="item in rows" :key="item.kind === 'built' ? item.row.key : item.step.id">
          <!-- §10 CE2: a carrier step — the same three columns; its proof is the latest record's words. -->
          <li
            v-if="item.kind === 'carrier'"
            class="grid gap-x-4 gap-y-1 py-1 sm:grid-cols-[minmax(0,1fr)_10rem] sm:items-center"
            data-testid="carrier-step-row"
          >
            <BaseButton size="row" variant="ghost" class="rounded-detail" @click="emit('openCarrier', item.step)">
              <span class="grid w-full grid-cols-[minmax(0,1fr)_9rem] items-center gap-x-4">
                <span class="text-xs font-medium text-ink">{{ item.step.label }}</span>
                <span :class="[BADGE_BASE, toneClass(hiringStepStateBadge(item.step.state).tone), 'justify-self-start']">
                  <AppIcon :icon="hiringStepStateBadge(item.step.state).icon" class="size-3.5" aria-hidden="true" />
                  {{ hiringStepStateBadge(item.step.state).label }}
                </span>
              </span>
            </BaseButton>
            <span class="px-3 text-2xs text-ink-muted sm:px-0 sm:justify-self-end sm:text-right">
              <template v-if="item.step.state === 'done' && item.step.record">Done by {{ item.step.record.byName }}</template>
              <template v-else-if="item.step.blocksHire">Your company's rule: closing waits</template>
              <template v-else>—</template>
            </span>
          </li>
          <li
            v-else
            class="grid gap-x-4 gap-y-1 py-1 sm:grid-cols-[minmax(0,1fr)_10rem] sm:items-center"
          >
            <!-- ⚠ `BaseButton size="row"`, never a raw `<button>`: `lint:ui-adoption` fails on ANY
                 raw button in a page or a feature, and the `row` size exists for this exact shape —
                 `h-auto w-full`, left-aligned, normal weight, wrapping. Its own header records that
                 it was added because two call sites were faking it with six `!important`s.

                 ⚠ And the artifact stays OUTSIDE the button rather than inside it. It is a link, and
                 a link nested in a button is invalid markup and an unreachable target for a keyboard
                 — two destinations in one row have to be two siblings. -->
            <BaseButton size="row" variant="ghost" class="rounded-detail" @click="emit('open', item.row)">
              <span class="grid w-full grid-cols-[minmax(0,1fr)_9rem] items-center gap-x-4">
                <span class="text-xs font-medium text-ink">{{ item.row.label }}</span>

                <!-- D-HUI4: icon AND word, never a coloured dot. The four states are not ordered on a
                     good/bad axis, so only the one that means YOU is toned at all. -->
                <span
                  :class="[BADGE_BASE, toneClass(hiringStepStateBadge(item.row.state).tone), 'justify-self-start']"
                >
                  <AppIcon :icon="hiringStepStateBadge(item.row.state).icon" class="size-3.5" aria-hidden="true" />
                  {{ hiringStepStateBadge(item.row.state).label }}
                </span>
              </span>
            </BaseButton>

            <!-- D-HUI3's third column, load-bearing: the artifact when there is one, the blocker in
                 WORDS when the row is blocked, and an em dash when there is honestly nothing to say.
                 ⚠ A blocked row never renders as a grey with no explanation — that is the difference
                 between a checklist and a wall. -->
            <span class="px-3 text-2xs sm:px-0 sm:justify-self-end sm:text-right">
              <template v-if="artifactOf(item.row)">
                <router-link
                  v-if="artifactOf(item.row)!.to"
                  :to="artifactOf(item.row)!.to!"
                  class="group inline-flex min-h-11 items-center gap-1 text-brand-700 underline underline-offset-2 sm:min-h-0"
                >
                  {{ artifactOf(item.row)!.label }} <AppLinkArrow />
                </router-link>
                <!-- ⚠ Words with no link rather than a link to somewhere nearby. `hiringArtifacts.ts`
                     names the four artifacts that have no address yet and why; three of them are on
                     this page and the fourth is the open Q-HUI6. -->
                <span v-else class="text-ink-secondary">{{ artifactOf(item.row)!.label }}</span>
                <span v-if="howOf(item.row)" class="block text-ink-muted" data-step-how>{{ howOf(item.row) }}</span>
              </template>
              <!-- ⚠ `Needs: <Label>` and not `needs <label>`, which is what shipped for an hour and
                   was found by looking at the page at 1440 on 2026-09-18. The step labels are not one
                   grammatical form — "Permissions signed" is a past-tense fact, "Driving record" is a
                   noun, "Office approved it" is a clause with its own object — so no preposition
                   composes with all twelve. *"needs office approved it"* is what that produced. The
                   colon makes it a label and a value, which reads correctly whatever the value is. -->
              <span v-else-if="item.row.lead.blockedBy" class="text-ink-muted">
                Needs: {{ stepLabel(item.row.lead.blockedBy) }}
              </span>
              <!-- AF7, §391.23(a)(1): the licensing states with no MVR on file yet, as the applicant
                   wrote them, so the row says which record to pull rather than only that one is owed. -->
              <span v-else-if="item.row.lead.outstandingJurisdictions.length" class="text-ink-muted">
                Still needed from: {{ item.row.lead.outstandingJurisdictions.join(", ") }}
              </span>
              <!-- §14 D-OF2: a merged row half done names the half that is left. -->
              <span v-else-if="halfDone(item.row)" class="text-ink-muted">
                Still to do: {{ halfDone(item.row) }}
              </span>
              <!-- §9 P4: the owner's order, as advice — the step is worked as usual. -->
              <span v-else-if="item.row.lead.advisedFirst" class="text-ink-muted">
                Usually after: {{ stepLabel(item.row.lead.advisedFirst) }}
              </span>
              <span v-else class="text-ink-muted">—</span>
            </span>
          </li>
          </template>
        </ul>
      </QueryState>
      <p v-if="checklist && unconfigured" class="text-xs text-ink-muted" data-testid="unconfigured-steps">
        {{ unconfigured }}: not set up yet. Add a required video in Settings → Recruiting to use this step.
      </p>
      <p v-if="checklist && unbuilt" class="text-2xs text-ink-muted">Not built yet: {{ unbuilt }}.</p>
    </div>
  </BaseCard>
</template>
