<script setup lang="ts">
import { computed } from "vue";
import { liveMapToQuery, type DispatchBoardRow } from "@silvicom/shared";
import { AppButton as BaseButton, QueryState, FactList, type Fact } from "@silvicom/ui";
import SlideOver from "@/components/SlideOver.vue";
import TimelineRail, { type TimelineEntry } from "@/components/ui/TimelineRail.vue";
import { useLoadRoute } from "@/composables/useLoadRoute";
import { BADGE_BASE, hosStatusBadge, onTimeBadge, stopMarker, toneClass } from "@/lib/badges";
import { formatDateTime } from "@/lib/format";
import { offRouteWords } from "@/lib/loadRouteWords";
import { useCanMarkHomeTime } from "@/components/homeTime/useHomeTime";
import { useHomeTimeDrawer } from "@/components/homeTime/useHomeTimeDrawer";
import { dispatcherLabel, durationWords, legalDriveLeft, stopPlace } from "./dispatchBoardView";
import { useLoadDetailQuery, type DispatchStopDetail } from "./useDispatchLoads";
import LoadRateFacts from "./LoadRateFacts.vue";

/**
 * One truck's detail, opened from its board row (DISPATCH-BOARD-PLAN DB6, D-DB2 research item 7: "the
 * board never navigates away"). Everything the row compresses into a cell, at full length: the current
 * load's stops with what happened at each, the four HOS clocks, the route, and the way out to the load,
 * the truck and the driver.
 *
 * ── WHAT IS FETCHED, AND WHEN ────────────────────────────────────────────────────────────────────
 * The row already holds the clocks and our ETA, so those draw at once. The stops and the route are read
 * only while the drawer is open, for the one load in it: the board polls every minute for every truck,
 * and the route is a HERE call on a cold cache plus a fuel plan (useLoadRoute) — per row it would be
 * two hundred of them a minute. The stops come from the load page's own reader (`GET /api/dispatch/
 * loads/:id`), so the drawer and the load page cannot describe one stop two ways.
 *
 * ── TWO ETAS, AND WHICH ONE COUNTS (D-DB4) ───────────────────────────────────────────────────────
 * Our ETA (distance at a planning speed, plus a reset when the drive clock runs out) is the one the
 * on-time verdict uses, and it is shown with its basis. McLeod's `eta_at` is typed by a person — 36 of
 * them were more than six hours in the past on 2026-10-09 — so it appears per stop as a reference,
 * labelled as McLeod's, and never decides anything.
 *
 * "On the map" opens the Dashboard's Dispatch tab with `?truck=<unit>`, the same key this drawer's own
 * URL uses; the map selects and frames that truck, then drops the parameter. A truck with no position
 * gets no link — the map has nothing to show for it.
 *
 * ── HOME TIME IS THE FIRST SECTION (HOME-TIME-PLAN D-HT8) ────────────────────────────────────────
 * One line per seat: whether that driver is home and until when, and the button that opens his
 * home-time drawer — "Mark home time" for whoever holds the permission (D-HT7), "Open" on a period
 * that exists, for anybody. Two clicks from a board row to the form. Pressing it closes this drawer:
 * the board shows one dialog at a time (`useHomeTimeDrawer`).
 */
const props = defineProps<{
  row: DispatchBoardRow | null;
  zone: string;
  fleets: ReadonlyArray<{ code: string; dispatcherId: string | null }>;
}>();
const emit = defineEmits<{ close: [] }>();

const at = (iso: string | null | undefined) => formatDateTime(iso, "—", props.zone);

const homeTime = useHomeTimeDrawer();
const canMarkHomeTime = useCanMarkHomeTime();
/** Each seat with its home time, if any; the words are the row's own state said at full length. */
const seats = computed(() => {
  const r = props.row;
  if (!r) return [];
  return [r.driver, r.coDriver]
    .filter((s): s is { id: string; name: string } => s != null)
    .map((s) => {
      // `?? []`: a web bundle newer than the API it reaches gets rows without the list during a deploy.
      const h = (r.homeTimes ?? []).find((x) => x.driverId === s.id) ?? null;
      const words = !h
        ? "Not on home time."
        : h.state === "scheduled"
          ? `Scheduled from ${at(h.startAt)}, back ${at(h.expectedReturnAt)}.`
          : h.state === "overdue"
            ? `Overdue: was due back ${at(h.expectedReturnAt)}.`
            : `Home until ${at(h.expectedReturnAt)}.`;
      return { ...s, home: h, words };
    });
});

const loadId = computed(() => props.row?.current?.loadId ?? null);
const detail = useLoadDetailQuery(loadId);
const route = useLoadRoute(loadId);

const stops = computed<DispatchStopDetail[]>(() => [...(detail.data.value?.stops ?? [])].sort((a, b) => a.seq - b.seq));
/** The stops on the shared rail, in McLeod's sequence (`order="given"`), each found again by its key. */
const stopEntries = computed<TimelineEntry[]>(() =>
  stops.value.map((s) => ({ key: s.id, at: arrivedAt(s) ?? s.appointment_start ?? "", marker: stopMarker(arrivedAt(s) !== null) })),
);
const stopById = computed(() => new Map(stops.value.map((s) => [s.id, s])));

/** What happened at a stop, McLeod's record first (LR7) and the driver app's beside it. */
function arrivedAt(s: DispatchStopDetail): string | null {
  return s.actual_arrival_at ?? s.arrived_at ?? null;
}
function apptWindow(s: DispatchStopDetail): string {
  if (!s.appointment_start) return "No appointment window";
  return s.appointment_end ? `${at(s.appointment_start)} → ${at(s.appointment_end)}` : at(s.appointment_start);
}

/** The four clocks as facts (D-US6). A clock Samsara did not report is a blank, so FactList draws its dash. */
const clocks = computed<Fact[]>(() => {
  const h = props.row?.hos;
  if (!h) return [];
  const clock = (label: string, ms: number | null | undefined): Fact => ({
    label,
    value: ms != null && Number.isFinite(ms) ? durationWords(ms) : null,
    numeric: true,
  });
  return [
    clock("Drive", h.driveRemainingMs),
    clock("Shift", h.shiftRemainingMs),
    clock("Cycle", h.cycleRemainingMs),
    clock("Until break", h.breakRemainingMs),
  ];
});

const routeSummary = computed(() => {
  const r = route.data.value;
  if (!r) return null;
  // "Still ahead" is the server's: on the line the truck is on, which off the plan is a route from the
  // truck — planned minus covered read as the whole trip for an off-route truck (V2 plan §5).
  return {
    line: `${Math.round(r.distanceMiles)} mi pickup to delivery · ${Math.round(r.aheadMiles)} mi still ahead · about ${durationWords(r.aheadHours * 3_600_000)} of driving left`,
    offRoute: offRouteWords(r),
    fuel: r.fuelStops[0] ?? null,
    fuelNote: r.fuelNote,
    hazmatNotApplied: r.hazmatNotApplied,
  };
});

const title = computed(() => (props.row ? `Truck ${props.row.unitNumber}` : "Truck"));
const description = computed(() => {
  const r = props.row;
  if (!r) return undefined;
  const who = r.driver?.name ?? r.current?.driverName ?? "No driver";
  return [who, r.inShop ? "In shop" : (r.fleetCode ?? "No fleet")].join(" · ");
});
</script>

<template>
  <SlideOver :open="row !== null" :title="title" :description="description" @close="emit('close')">
    <div v-if="row" class="space-y-6">
      <section v-if="seats.length" aria-labelledby="truck-home-time-heading" class="space-y-2" data-testid="truck-home-time">
        <h3 id="truck-home-time-heading" class="text-sm font-semibold text-ink">Home time</h3>
        <div v-for="s in seats" :key="s.id" class="flex items-center justify-between gap-3">
          <p class="min-w-0 text-sm" :class="s.home?.state === 'overdue' ? 'text-danger-700' : s.home ? 'text-ink' : 'text-ink-muted'">
            <template v-if="seats.length > 1"><span class="font-medium text-ink">{{ s.name }}</span> · </template>{{ s.words }}
          </p>
          <div v-if="s.home || canMarkHomeTime" class="shrink-0">
            <BaseButton :variant="s.home ? 'secondary' : 'primary'" size="sm" @click="homeTime.open(s.id)">
              {{ s.home ? "Open" : "Mark home time" }}
            </BaseButton>
          </div>
        </div>
      </section>

      <section aria-labelledby="truck-hos-heading" class="space-y-2">
        <div class="flex items-center justify-between gap-2">
          <h3 id="truck-hos-heading" class="text-sm font-semibold text-ink">Hours of service</h3>
          <span v-if="row.hos" :class="[BADGE_BASE, toneClass(hosStatusBadge(row.hos.status).tone)]">
            {{ hosStatusBadge(row.hos.status).label }}
          </span>
        </div>
        <template v-if="row.hos">
          <FactList :facts="clocks" data-testid="truck-hos-clocks" />
          <p class="text-xs text-ink-muted">
            {{ durationWords(legalDriveLeft(row)) }} of legal driving left, whichever clock runs out first. As of {{ at(row.hos.fetchedAt) }}.
          </p>
        </template>
        <p v-else class="text-sm text-ink-muted">No HOS clocks for this driver yet. Samsara reports them every five minutes.</p>
      </section>

      <section aria-labelledby="truck-load-heading" class="space-y-2">
        <h3 id="truck-load-heading" class="text-sm font-semibold text-ink">Current load</h3>
        <p v-if="!row.current" class="text-sm text-ink-muted">
          {{ row.inShop ? "In the shop, no load." : "Empty, no load on this truck." }}
        </p>
        <template v-else>
          <p class="text-sm">
            <BaseButton variant="link" :to="{ name: 'load-detail', params: { id: row.current.loadId } }" class="font-medium">
              {{ row.current.ref ?? "Load" }}
            </BaseButton>
            <span class="text-ink-muted"> · {{ row.current.customerName ?? "No customer" }}</span>
          </p>
          <p v-if="row.current.dispatcherId" class="text-xs text-ink-muted">
            Dispatched by {{ dispatcherLabel(row.current.dispatcherId, fleets) }}
          </p>
          <div class="flex flex-wrap items-center gap-2 text-sm" data-testid="truck-our-eta">
            <span :class="[BADGE_BASE, toneClass(onTimeBadge(row.onTime).tone)]">{{ onTimeBadge(row.onTime).label }}</span>
            <span v-if="row.eta" class="text-ink">
              Our ETA to {{ stopPlace(row.current.nextStop) || "the next stop" }}: {{ at(row.eta.at) }}
            </span>
            <span v-else class="text-ink-muted">No ETA: the truck or the stop has no position.</span>
          </div>
          <p v-if="row.eta" class="text-xs text-ink-muted">
            {{ row.eta.miles }} mi by distance at 50 mph{{ row.eta.restAdded ? ", including a 10-hour reset" : "" }}.
          </p>
        </template>
      </section>

      <!-- LOAD-RATES-PLAN D-RATE8: the current load's price, from the board row (a holder's only). -->
      <LoadRateFacts v-if="row.current" :charges="row.current.charges" />

      <section v-if="row.current" aria-labelledby="truck-stops-heading" class="space-y-2">
        <h3 id="truck-stops-heading" class="text-sm font-semibold text-ink">Stops</h3>
        <!-- A failed read is a failure with a Retry, not a caution notice (D-US5): a notice says
             something true about the load, and "the stops did not arrive" is not about the load. -->
        <QueryState
          compact
          :loading="detail.isLoading.value"
          :error="detail.isError.value ? detail.error.value : null"
          :retrying="detail.isFetching.value"
          loading-text="Loading the stops…"
          error-text="Could not load the stops."
          @retry="detail.refetch()"
        >
        <!-- The rail draws nothing for no entries, by design; the emptiness is said here. -->
        <p v-if="stopEntries.length === 0" class="text-sm text-ink-muted">McLeod lists no stops on this load.</p>
        <TimelineRail v-else :entries="stopEntries" order="given" data-testid="truck-stops">
          <template #entry="{ entry }">
            <template v-for="s in [stopById.get(entry.key)!]" :key="s.id">
              <div class="text-sm font-medium text-ink">
                {{ s.kind === "pickup" ? "Pickup" : "Delivery" }} · {{ s.location_name || s.name || "Unnamed" }}
              </div>
              <div class="text-xs text-ink-muted">{{ [s.city, s.state].filter(Boolean).join(", ") }}</div>
              <div class="text-xs text-ink-muted">{{ apptWindow(s) }}</div>
              <div v-if="arrivedAt(s)" class="text-xs text-ink-secondary">Arrived {{ at(arrivedAt(s)) }}</div>
              <div v-else-if="s.eta_at" class="text-xs text-ink-muted" data-testid="truck-mcleod-eta">
                McLeod ETA {{ at(s.eta_at) }} (typed in McLeod, for reference)
              </div>
            </template>
          </template>
        </TimelineRail>
        </QueryState>
      </section>

      <section v-if="row.current" aria-labelledby="truck-route-heading" class="space-y-2">
        <h3 id="truck-route-heading" class="text-sm font-semibold text-ink">Route</h3>
        <!-- ui-adoption: server-message — the route reader's own message says WHY it could not draw (no
             position, no stop coordinates), which "Could not draw this route." alone would hide. -->
        <QueryState
          compact
          :loading="route.isLoading.value"
          :error="route.isError.value ? route.error.value : null"
          :retrying="route.isFetching.value"
          loading-text="Planning the route…"
          @retry="route.refetch()"
        >
        <template v-if="routeSummary">
          <p class="text-sm text-ink" data-testid="truck-route-summary">{{ routeSummary.line }}</p>
          <p v-if="routeSummary.offRoute" class="text-xs text-caution-700">{{ routeSummary.offRoute }}</p>
          <p v-if="routeSummary.fuel" class="text-xs text-ink-muted">
            Next fuel stop: {{ routeSummary.fuel.name ?? routeSummary.fuel.brand ?? "Fuel stop" }},
            {{ [routeSummary.fuel.city, routeSummary.fuel.state].filter(Boolean).join(", ") }}, {{ Math.round(routeSummary.fuel.milesAhead) }} mi ahead
          </p>
          <p v-else-if="routeSummary.fuelNote" class="text-xs text-ink-muted">{{ routeSummary.fuelNote }}</p>
          <p v-if="routeSummary.hazmatNotApplied" class="text-xs text-caution-700">
            Routed without hazmat restrictions: no cleared hazmat record for this load yet.
          </p>
        </template>
        </QueryState>
      </section>

      <section aria-labelledby="truck-next-heading" class="space-y-1">
        <h3 id="truck-next-heading" class="text-sm font-semibold text-ink">Next load</h3>
        <p v-if="row.next" class="text-sm">
          <BaseButton variant="link" :to="{ name: 'load-detail', params: { id: row.next.loadId } }" class="font-medium">
            {{ row.next.ref ?? "Load" }}
          </BaseButton>
          <span class="text-ink-muted"> · {{ stopPlace(row.next.nextStop) || row.next.customerName || "—" }}</span>
        </p>
        <p v-else class="text-sm text-ink-muted">None planned behind the current load.</p>
        <p v-if="row.available?.place" class="text-xs text-ink-muted">Empties in {{ row.available.place }} at {{ at(row.available.at) }}.</p>
      </section>
    </div>

    <template #footer>
      <nav v-if="row" aria-label="Open" class="flex flex-wrap items-center justify-end gap-4 text-sm font-medium">
        <BaseButton v-if="row.position" variant="link" :to="{ name: 'dashboard', query: liveMapToQuery(row.unitNumber) }">
          On the map
        </BaseButton>
        <BaseButton variant="link" :to="{ name: 'vehicle-detail', params: { id: row.vehicleId } }">Truck page</BaseButton>
        <BaseButton v-if="row.driver" variant="link" :to="{ name: 'driver-detail', params: { id: row.driver.id } }">
          Driver page
        </BaseButton>
        <BaseButton v-if="row.current" variant="link" :to="{ name: 'load-detail', params: { id: row.current.loadId } }">
          Load page
        </BaseButton>
      </nav>
    </template>
  </SlideOver>
</template>
