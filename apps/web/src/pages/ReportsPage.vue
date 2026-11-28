<script setup lang="ts">
import {
  AppIcon,
  AppSelect,
  AppButton as BaseButton,
  AppCard as BaseCard,
  DataTable,
  type DataTableColumn,
  QueryState,
  StatCard,
  AppLinkArrow,
} from "@silvicom/ui";
import {
  ArrowDownTrayIcon,
  CsvIcon,
} from "@silvicom/ui/icons";
import { ref, computed, watch, onMounted } from "vue";
import { RouterLink } from "vue-router";
import GatedLink from "@/components/GatedLink.vue";
import { useSessionStore } from "@/stores/session";
import { useOpens } from "@/composables/useOpens";
import { dayRangeInstants, formatDisplayDateRange, shiftDay, todayInZone } from "@silvicom/shared";
import { useOrgTimezone } from "@/composables/useOrgTimezone";
import { downloadReport } from "@/features/reports/download";
import DateRangeFilter from "@/components/DateRangeFilter.vue";
import ReportScopeBar from "@/components/ui/ReportScopeBar.vue";
import { apiFetch } from "@/lib/api";
import type { DetectionMetrics, RecallMetrics } from "@silvicom/shared";
import { useToastStore } from "@/stores/toast";
import PageHeader from "@/components/ui/PageHeader.vue";

const toast = useToastStore();
/**
 * SP5 (plan §4b). Reports is `settings` VIEW; "Send digest now" is `POST /api/reports/digest`,
 * `requireSection("settings")` — manage — so a viewer's press came back 403. The two links go to
 * pages with gates of their own (Recall audit, a Settings screen; Odometer, `equipment` view).
 */
const session = useSessionStore();
const opens = useOpens();

/*
 * D-PREC6: `iso()` was `d.toISOString().slice(0, 10)`, a UTC day, so this page's default window
 * also ended tomorrow for anybody west of Greenwich after their evening. Today is read on the
 * CARRIER's clock — see `useOrgTimezone`.
 */
const { zone } = useOrgTimezone();
const today = computed(() => todayInZone(new Date(), zone.value));
const from = ref<string | undefined>();
const to = ref<string | undefined>();
const fromDay = computed(() => from.value ?? shiftDay(today.value, -30));
const toDay = computed(() => to.value ?? today.value);

const rangeLabel = computed(() => (from.value && to.value ? formatDisplayDateRange(from.value, to.value) : "last 30 days"));
/*
 * These report endpoints filter `fuel_transactions.fueled_at`, a `timestamptz`, so this range IS an
 * instant interval (D-PREC5 case 2) — and it is built in the carrier's zone, not the viewer's. The
 * old form interpolated a naive `T00:00:00` / `T23:59:59` with no zone at all, which the server then
 * parsed in ITS zone: a window whose meaning depended on where the API happened to be running.
 * `endExclusive` is the day AFTER `to`, so the last second of the range can no longer be dropped.
 */
function query(extra?: Record<string, string>) {
  const { start, endExclusive } = dayRangeInstants(fromDay.value, toDay.value, zone.value);
  const parts = [`from=${encodeURIComponent(start)}`, `to=${encodeURIComponent(endExclusive)}`];
  for (const [k, v] of Object.entries(extra ?? {})) parts.push(`${k}=${encodeURIComponent(v)}`);
  return `?${parts.join("&")}`;
}

const busy = ref<string | null>(null);
async function run(path: string, filename: string, key: string, extra?: Record<string, string>) {
  busy.value = key;
  try {
    await downloadReport(`${path}${query(extra)}`, filename);
  } catch (e) {
    toast.error("Export failed", e instanceof Error ? e.message : undefined);
  } finally {
    busy.value = null;
  }
}

const reports = [
  { key: "txn", name: "Transactions (CSV)", desc: "Every fuel transaction in the period.", path: "/api/reports/transactions.csv", file: "fuelguard-transactions.csv" },
  { key: "anom", name: "Anomalies (CSV)", desc: "All active anomalies in the period.", path: "/api/reports/anomalies.csv", file: "fuelguard-anomalies.csv" },
  { key: "pdf", name: "Summary (PDF)", desc: "Spend, gallons, MPG and top risks.", path: "/api/reports/summary.pdf", file: "fuelguard-summary.pdf" },
];

// ── Odometer accuracy (entered vs Samsara) ──────────────────────────────────
interface AccRow {
  key: string;
  label: string;
  fills: number;
  checked: number;
  mismatches: number;
  accuracyPct: number | null;
  avgDeviation: number | null;
  maxDeviation: number | null;
}
const by = ref<"driver" | "vehicle">("driver");
const acc = ref<AccRow[]>([]);
const accLoading = ref(false);
/** Kept apart from "no verifiable data yet" for the detection metrics' reason below (F8, US6b): a
 *  failure told the office to run a Backfill, for a request that had simply failed. */
const accError = ref(false);
async function loadAccuracy() {
  accLoading.value = true;
  const res = await apiFetch<{ rows: AccRow[] }>(`/api/reports/odometer-accuracy${query({ by: by.value })}`);
  accLoading.value = false;
  accError.value = !res.ok;
  acc.value = res.ok && res.data ? res.data.rows : [];
}
const accTop = computed(() => acc.value.filter((r) => r.checked > 0).slice(0, 10));
const accTone = (pct: number | null) =>
  pct == null ? "text-ink-tertiary" : pct >= 90 ? "text-success-700" : pct >= 70 ? "text-warning-700" : "text-danger-700";
// `card:` marks — where each column stands on a phone (SMALL-SCREENS-PLAN D-SM2, Q-SM6, 2026-11-28).
const accColumns = computed<DataTableColumn[]>(() => [
  { key: "label", label: by.value === "vehicle" ? "Unit" : "Driver", cellClass: "font-medium text-ink", card: "title" },
  { key: "fills", label: "Fills", numeric: true, cellClass: "text-ink-secondary", card: "detail" },
  { key: "checked", label: "Verifiable", numeric: true, cellClass: "text-ink-secondary", card: "figure" },
  { key: "mismatches", label: "Off > 5 mi", numeric: true, cellClass: "text-ink-secondary", card: "figure" },
  { key: "accuracyPct", label: "Accuracy", numeric: true, card: "figure" },
  { key: "avgDeviation", label: "Avg dev", numeric: true, cellClass: "text-ink-secondary", card: "detail" },
  { key: "maxDeviation", label: "Max dev", numeric: true, cellClass: "text-ink-secondary", card: "detail" },
]);

watch([from, to, by], loadAccuracy);
onMounted(loadAccuracy);

// ── Detection accuracy (measured precision from reviewer dispositions) ────────
const metrics = ref<DetectionMetrics | null>(null);
const metricsLoading = ref(false);
/** A failed read, kept apart from "nothing reviewed yet": before D-US5 a failure fell through to the
 *  empty sentence, which told the office it had labelled nothing when the request had simply failed. */
const metricsError = ref(false);
async function loadMetrics() {
  metricsLoading.value = true;
  const res = await apiFetch<DetectionMetrics>("/api/reports/detection-metrics");
  metricsLoading.value = false;
  metricsError.value = !res.ok;
  metrics.value = res.ok && res.data ? res.data : null;
}
onMounted(loadMetrics);
const pct = (n: number | null) => (n == null ? "—" : `${Math.round(n * 100)}%`);
// `card:` marks — where each column stands on a phone (SMALL-SCREENS-PLAN D-SM2, Q-SM6, 2026-11-28).
const leadColumns: DataTableColumn[] = [
  { key: "label", label: "Signal", card: "title" },
  { key: "decided", label: "Reviewed", numeric: true, cellClass: "text-ink-secondary", card: "figure" },
  { key: "confirmed", label: "Confirmed", numeric: true, cellClass: "text-ink-secondary", card: "figure" },
  { key: "precision", label: "Precision", numeric: true, card: "figure" },
];

// Estimated recall (from the sampled audit) — shown alongside precision to complete the accuracy picture.
const recall = ref<RecallMetrics | null>(null);
async function loadRecall() {
  const res = await apiFetch<RecallMetrics>("/api/audit/recall-metrics");
  recall.value = res.ok && res.data ? res.data : null;
}
onMounted(loadRecall);
const precisionTone = computed(() => {
  const p = metrics.value?.precision;
  return p == null ? "text-ink-tertiary" : p >= 0.9 ? "text-success-700" : p >= 0.75 ? "text-warning-700" : "text-danger-700";
});

const sendingDigest = ref(false);
async function sendDigest() {
  sendingDigest.value = true;
  const res = await apiFetch<{ sent: boolean; reason: string | null }>("/api/reports/digest", { method: "POST" });
  sendingDigest.value = false;
  if (res.ok && res.data?.sent) toast.success("Weekly digest sent", "Emailed to your notification recipients.");
  else if (res.ok) toast.info("Digest not sent", res.data?.reason ?? "Check notification recipients / mail settings.");
  else toast.error("Could not send digest", res.error?.message);
}
</script>

<template>
  <div class="space-y-6">
    <PageHeader description="Review detection health and export operational reports for a selected period." />
    <!-- Detection accuracy — the measured trust metric -->
    <BaseCard>
      <div class="flex items-start justify-between">
        <div>
          <h2 class="text-sm font-semibold text-ink">Detection accuracy <span class="font-normal text-ink-tertiary">(all-time)</span></h2>
          <p class="text-sm text-ink-muted">Measured from reviewer outcomes — precision is how often a raised case was a real issue.</p>
        </div>
      </div>

      <div v-if="metricsLoading || metricsError" class="mt-4">
        <QueryState
          compact
          :loading="metricsLoading"
          :error="metricsError"
          loading-text="Loading the detection accuracy…"
          error-text="Could not load the detection accuracy."
          @retry="loadMetrics()"
        />
      </div>
      <template v-else-if="metrics && metrics.decided > 0">
        <div class="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
          <StatCard
            embedded
            label="Precision"
            :value="pct(metrics.precision)"
            :value-tone="precisionTone"
            :sub="`95% CI ${pct(metrics.precisionCiLow)}–${pct(metrics.precisionCiHigh)}`"
          />
          <StatCard embedded label="Non-issue rate" :value="pct(metrics.nonIssueRate)" sub="false alarms + legitimate, explained" />
          <StatCard
            embedded
            label="Reviewed"
            :value="metrics.decided.toLocaleString()"
            unit="cases"
            :sub="`${metrics.confirmed} confirmed · ${metrics.inconclusive} inconclusive`"
          />
          <StatCard embedded label="Awaiting review" :value="metrics.pending.toLocaleString()" sub="label these to sharpen the number" />
        </div>

        <div v-if="metrics.perLeadRule.length" class="mt-5">
          <p class="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-muted">Precision by lead signal</p>
          <!-- ui-adoption: never-empty — its wrapper renders only when a lead signal has been labelled. -->
          <DataTable embedded :columns="leadColumns" :rows="metrics.perLeadRule" row-key="ruleId" :sticky-header="false">
            <template #cell-precision="{ value }">
              <span class="font-medium" :class="value == null ? 'text-ink-tertiary' : value >= 0.9 ? 'text-success-700' : value >= 0.75 ? 'text-warning-700' : 'text-danger-700'">{{ pct(value) }}</span>
            </template>
          </DataTable>
        </div>
        <div class="mt-4 flex flex-wrap items-baseline gap-x-2 gap-y-1 border-t border-edge-subtle pt-3 text-sm">
          <span class="text-ink-muted">Estimated recall:</span>
          <template v-if="recall && recall.audited > 0">
            <span class="font-semibold text-ink">{{ pct(recall.estimatedRecall) }}</span>
            <span class="text-xs text-ink-tertiary">(range {{ pct(recall.recallLow) }}–{{ pct(recall.recallHigh) }}, from {{ recall.audited }} audits)</span>
          </template>
          <span v-else class="text-ink-tertiary">not yet audited</span>
          <RouterLink v-if="opens('/recall-audit')" to="/recall-audit" class="group ml-auto inline-flex items-center gap-1 text-xs font-medium text-link hover:text-link-hover">Review cleared fills <AppLinkArrow /></RouterLink>
        </div>
        <p class="mt-3 text-xs text-ink-tertiary">
          Precision and recall are both measured, not asserted — intervals widen on small samples. Recall is
          estimated from a random audit of cleared, telematics-covered fills.
        </p>
      </template>
      <p v-else class="mt-4 text-sm text-ink-muted">
        No reviewed cases yet. Resolve or dismiss cases in the Anomalies queue and record an outcome —
        once you've labeled a few, your measured precision appears here.
      </p>
    </BaseCard>

    <ReportScopeBar title="Report period" :description="rangeLabel">
      <template #control>
        <DateRangeFilter v-model:from="from" v-model:to="to" />
      </template>
    </ReportScopeBar>

    <BaseCard padding="sm" class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <h2 class="text-sm font-semibold text-ink">Weekly theft digest</h2>
        <p class="text-sm text-ink-muted">An AI summary of the week's risks, emailed to your notification recipients. Sends automatically each week — or send one now.</p>
      </div>
      <BaseButton v-if="session.can('settings')" variant="primary" class="shrink-0" :disabled="sendingDigest" @click="sendDigest">
        {{ sendingDigest ? "Sending…" : "Send digest now" }}
      </BaseButton>
    </BaseCard>

    <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <BaseCard v-for="r in reports" :key="r.key" class="flex flex-col">
        <h3 class="text-sm font-semibold text-ink">{{ r.name }}</h3>
        <p class="mt-1 flex-1 text-sm text-ink-muted">{{ r.desc }}</p>
        <BaseButton variant="primary" class="mt-4" :disabled="busy === r.key" @click="run(r.path, r.file, r.key)">
          <AppIcon :icon="ArrowDownTrayIcon" class="size-4" /> {{ busy === r.key ? "Preparing…" : "Download" }}
        </BaseButton>
      </BaseCard>
    </div>

    <!-- Odometer accuracy -->
    <div class="space-y-3">
      <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 class="text-sm font-semibold text-ink">Odometer accuracy</h3>
          <p class="text-sm text-ink-muted">Driver-entered odometer vs. Samsara reading. See <GatedLink to="/odometer" class="font-medium text-link hover:text-link-hover">Odometer mismatches</GatedLink> for the fill-by-fill list.</p>
        </div>
        <div class="flex items-center gap-2">
          <AppSelect v-model="by" :options="[{ value: 'driver', label: 'By driver' }, { value: 'vehicle', label: 'By vehicle' }]" class="w-36" />
          <BaseButton
            size="sm"
            :disabled="busy === 'odo'"
            @click="run('/api/reports/odometer-accuracy.csv', 'fuelguard-odometer-accuracy.csv', 'odo', { by })"
          >
            <AppIcon :icon="CsvIcon" class="size-4" /> CSV
          </BaseButton>
        </div>
      </div>

      <DataTable
        :columns="accColumns"
        :rows="accTop"
        row-key="key"
        :loading="accLoading"
        :error="accError ? 'Could not load the odometer accuracy.' : null"
        :retrying="accLoading"
        empty-text="No verifiable odometer data yet (needs Samsara odometer readings). Run a Backfill to populate."
        @retry="loadAccuracy"
      >
        <template #cell-accuracyPct="{ value }">
          <span class="font-medium" :class="accTone(value)">{{ value != null ? `${value}%` : "—" }}</span>
        </template>
        <template #cell-avgDeviation="{ value }">{{ value != null ? `${value} mi` : "—" }}</template>
        <template #cell-maxDeviation="{ value }">{{ value != null ? `${value} mi` : "—" }}</template>
      </DataTable>
    </div>
  </div>
</template>
