<script setup lang="ts">
import { computed, ref } from "vue";
import {
  DataTable,
  type DataTableColumn,
  AppButton,
  AppAvatar,
  AppCheckbox,
  AppIconChip,
  AppSegmentedControl,
  AppTabs,
} from "@silvicom/ui";
import { FuelCardIcon, TruckIcon, UserGroupIcon, ShieldCheckIcon } from "@silvicom/ui/icons";
import SidebarNavSection from "@/layouts/sidebar/SidebarNavSection.vue";
import BreadcrumbTrail from "@/components/ui/BreadcrumbTrail.vue";
import CaseTimeline, { type NearMiss } from "@/features/anomalies/CaseTimeline.vue";
import type { Crumb } from "@/lib/breadcrumbs";
import { useSidebarSections } from "@/composables/useSidebarSections";
import type { NavGroup } from "@/lib/nav";
import { BADGE_BASE, toneClass } from "@/lib/badges";
import { metrics, rows, shippedRows } from "./labSpecimens";

type ActionMode = "graphite" | "gold";
type SidebarMode = "dark" | "light";

/**
 * Breadcrumb specimens (G2). The real `BreadcrumbTrail` component with hand-written trails, because the
 * pages that grow a trail in production are all behind the auth wall and this route is the only one
 * that renders production components without a session (D-DS13). The three-level case is the real
 * `/hazmat` chain; the one-crumb case must render nothing at all.
 *
 * ⚠ The `to` paths are the real ones and deliberately NOT `/__design-system`. Pointing a specimen at
 * the route it is rendered on makes `RouterLink` mark it `aria-current="page"`, which put the
 * current-page marker on the FIRST crumb here and read as a bug in the component. It was a bug in
 * the specimen. Production is unaffected — a parent is never the current route, and `/settings`
 * while on `/settings/audit` is an inclusive match, which RouterLink does not treat as current.
 */
// A three-level specimen, no longer copied from the router: D-H17 deleted the hazmat board and the
// app's deepest real trail is two. The specimen stays three deep because that is what it is for.
// Lab-only state for the checkbox rulers below — one of each so the checked and unchecked boxes can
// be compared against the same baseline.
const labCheckA = ref(false);
const labSegment = ref("view");
const labSegmentOptions = [
  { value: "none", label: "None" },
  { value: "view", label: "View" },
  { value: "manage", label: "Manage" },
];
const labCheckB = ref(true);
const labCheckC = ref(false);
const labTab = ref("exports");
const labTabs = [
  { value: "drivers", label: "Drivers" },
  { value: "exports", label: "Exports", badge: 12 },
  { value: "audit", label: "Audit" },
];

const labTrailDeep: Crumb[] = [
  { label: "Settings", to: "/settings" },
  { label: "Users", to: "/settings/users" },
  { label: "Specimen user", to: "/settings/users/specimen" },
];
const labTrailTwo: Crumb[] = [
  { label: "Settings", to: "/settings" },
  { label: "Audit Log", to: "/settings/audit" },
];
const labTrailOne: Crumb[] = [{ label: "Dashboard", to: "/" }];

/**
 * Near-miss timeline specimen (G3). The real `CaseTimeline` with hand-written entries, for the same
 * reason the breadcrumb specimen exists: the only surface that renders this in production is an
 * anomaly's Entity-history panel, which needs a live case behind the auth wall (D-DS13, and Q-UI2 —
 * no seeded case is guaranteed to carry a non-empty window).
 *
 * The scores straddle CORRELATION_THRESHOLDS.review deliberately, so both marker tones are visible:
 * a clear fill whose signals SUM past the lone-review weight reads warning, one below it neutral.
 */
const labNearMisses: NearMiss[] = [
  { fueledAt: "2026-08-21T04:12:00Z", score: 72, signals: ["odometer_regression", "odometer_stale"] },
  { fueledAt: "2026-08-17T22:48:00Z", score: 58, signals: ["odometer_daily_cap"] },
  { fueledAt: "2026-08-11T06:30:00Z", score: 44, signals: ["odometer_missing"] },
];

const actionMode = ref<ActionMode>("graphite");
const sidebarMode = ref<SidebarMode>("light");
const actionDescription = computed(() =>
  actionMode.value === "graphite"
    ? "Gold is identity; graphite is the primary action."
    : "Gold is both identity and the primary action.",
);

/**
 * Shipped primitives, rendered with the REAL components and the REAL tokens — deliberately not the
 * `--prototype-*` vocabulary the A/B lab above uses. This section exists because /__design-system
 * is the only route that renders production components without a login, which makes it the only
 * place a layout change can be checked in a browser (D-DS13). Keep the columns representative of a
 * real page: text, quantities, a sortable quantity and a control column.
 */
const shippedColumns: DataTableColumn[] = [
  { key: "unit", label: "Unit", width: "sm", card: "title" },
  { key: "driver", label: "Driver", width: "lg", card: "sentence" },
  { key: "gallons", label: "Gallons", numeric: true, sortable: true, width: "md", card: "figure" },
  { key: "amount", label: "Amount", numeric: true, width: "md", card: "meta" },
  { key: "mpg", label: "MPG", numeric: true, width: "xs", card: "figure" },
  { key: "status", label: "Status", width: "sm", card: "status" },
];

/** Every tone the badge vocabulary defines, so a re-theme can be read rather than inferred. */
const shippedTones = ["danger", "caution", "warning", "success", "info", "brand", "neutral"] as const;

/**
 * The sidebar's accordion, on the one route that renders without a login.
 *
 * `AppShell` itself cannot come here — it needs the router, the session store and three live
 * queries — but `SidebarNavSection` is the piece the change is actually in, and it takes plain
 * props. This is the difference between shipping the sidebar verified and shipping it blind, which
 * is the one thing this work has avoided throughout.
 */
/** Every lab section is labelled, so narrow the nullable label away rather than assert past it. */
const labNavGroups: (NavGroup & { label: string })[] = [
  { key: "lab-fuel", label: "Fuel", items: [
    { show: true, name: "Fuel log", to: "/lab-fuel-log", key: "lab-fuel-log", icon: FuelCardIcon },
    { show: true, name: "Transactions", to: "/lab-transactions", key: "lab-transactions", icon: FuelCardIcon, badge: 24 },
  ]},
  { key: "lab-safety", label: "Safety", items: [
    { show: true, name: "Driver files", to: "/lab-driver-files", key: "lab-driver-files", icon: ShieldCheckIcon },
    { show: true, name: "Hazmat", to: "/lab-hazmat", key: "lab-hazmat", icon: ShieldCheckIcon, badge: 7 },
  ]},
  { key: "lab-fleet", label: "Fleet", items: [
    { show: true, name: "Vehicles", to: "/lab-vehicles", key: "lab-vehicles", icon: TruckIcon },
    { show: true, name: "Drivers", to: "/lab-drivers", key: "lab-drivers", icon: UserGroupIcon },
  ]},
];
/**
 * The lab pretends you are standing on Fuel log, so the opens-where-you-are rule is visible too. The
 * keys are `lab-` prefixed because the section answers are module state shared with the real sidebar
 * (D-SB3): a lab key of `fuel` would open or close the real Fuel section.
 */
const labCurrent = "/lab-fuel-log";
const { isOpen: labSectionOpen, toggle: labToggleSection } = useSidebarSections(() => "lab-fuel");
const labIsCurrent = (to: string) => to === labCurrent;
</script>

<template>
  <div class="lab-page">
    <header class="lab-controls" aria-label="Prototype controls">
      <div>
        <p class="lab-eyebrow">Development-only prototype</p>
        <h1>Silvicom 360 visual direction</h1>
        <p>{{ actionDescription }}</p>
      </div>

      <div class="lab-control-groups">
        <fieldset>
          <legend>Primary action</legend>
          <div class="lab-segmented">
            <button :aria-pressed="actionMode === 'graphite'" @click="actionMode = 'graphite'">
              Graphite
            </button>
            <button :aria-pressed="actionMode === 'gold'" @click="actionMode = 'gold'">Gold</button>
          </div>
        </fieldset>
        <fieldset>
          <legend>Sidebar</legend>
          <div class="lab-segmented">
            <button :aria-pressed="sidebarMode === 'light'" @click="sidebarMode = 'light'">
              Light
            </button>
            <button :aria-pressed="sidebarMode === 'dark'" @click="sidebarMode = 'dark'">
              Graphite
            </button>
          </div>
        </fieldset>
      </div>
    </header>

    <div class="prototype" :data-action="actionMode" :data-sidebar="sidebarMode">
      <aside class="prototype-sidebar">
        <div class="prototype-brand">
          <span class="prototype-brand-mark">F</span>
          <span>Silvicom 360</span>
        </div>
        <nav aria-label="Prototype navigation">
          <p>Workspace</p>
          <a href="#overview" class="is-active"><span>Overview</span><span>4</span></a>
          <a href="#transactions"><span>Transactions</span></a>
          <a href="#drivers"><span>Drivers</span></a>
          <p>Operations</p>
          <a href="#alerts"><span>Alerts</span><span>7</span></a>
          <a href="#compliance"><span>Compliance</span></a>
          <a href="#settings"><span>Settings</span></a>
        </nav>
        <div class="prototype-account">
          <span class="prototype-avatar">MJ</span>
          <span><strong>Miroslav</strong><small>Administrator</small></span>
        </div>
      </aside>

      <main class="prototype-main">
        <header class="prototype-topbar">
          <span>Dashboard</span>
          <div>
            <button class="prototype-icon-button" aria-label="Open notifications">3</button>
          </div>
        </header>

        <div class="prototype-content">
          <section id="overview" class="prototype-page-header">
            <div>
              <p class="lab-eyebrow">Tuesday, August 11</p>
              <h2>Fleet overview</h2>
              <p>Monitor fuel performance, exceptions, and data confidence.</p>
            </div>
            <div class="prototype-actions">
              <button class="prototype-secondary">Export</button>
              <button class="prototype-primary">Review alerts</button>
            </div>
          </section>

          <section class="prototype-metrics" aria-label="Priority metrics">
            <article
              v-for="metric in metrics"
              :key="metric.label"
              :class="{ attention: metric.attention }"
            >
              <div class="prototype-metric-heading">
                <span>{{ metric.label }}</span>
                <i aria-hidden="true" />
              </div>
              <strong>{{ metric.value }}</strong>
              <small>{{ metric.change }}</small>
            </article>
          </section>

          <section id="transactions" class="prototype-workspace">
            <div class="prototype-workspace-toolbar">
              <div>
                <h3>Recent transactions</h3>
                <p>1,204 transactions · updated 4 minutes ago</p>
              </div>
              <div class="prototype-filters">
                <label>
                  <span>Search transactions</span>
                  <input type="search" placeholder="Vehicle, driver, station…" />
                </label>
                <label>
                  <span>Status</span>
                  <select>
                    <option>All statuses</option>
                    <option>Verified</option>
                    <option>Review</option>
                    <option>Alert</option>
                  </select>
                </label>
                <button class="prototype-secondary">More filters</button>
              </div>
            </div>
            <div class="prototype-table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Vehicle</th>
                    <th>Driver</th>
                    <th>Station</th>
                    <th>Amount</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="row in rows" :key="row.vehicle">
                    <td>
                      <strong>{{ row.vehicle }}</strong>
                    </td>
                    <td>{{ row.driver }}</td>
                    <td>{{ row.station }}</td>
                    <td class="numeric">{{ row.amount }}</td>
                    <td>
                      <span class="prototype-status" :data-status="row.status.toLowerCase()">{{
                        row.status
                      }}</span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <section id="settings" class="prototype-settings">
            <div>
              <h3>Driver performance</h3>
              <p>Example of the unified field and settings-section treatment.</p>
            </div>
            <form @submit.prevent>
              <label>
                <span>Normalization method</span>
                <select>
                  <option>Per 100 miles</option>
                  <option>Per driving hour</option>
                </select>
                <small>Used when comparing drivers with different workloads.</small>
              </label>
              <label>
                <span>Week starts on</span>
                <select>
                  <option>Monday</option>
                  <option>Sunday</option>
                </select>
              </label>
              <label>
                <span>Review period</span>
                <input type="text" value="Last 30 days" />
              </label>
              <div class="prototype-form-actions">
                <button class="prototype-secondary" type="button">Cancel</button>
                <button class="prototype-primary" type="submit">Save settings</button>
              </div>
            </form>
          </section>
        </div>
      </main>
    </div>

    <section class="lab-shipped">
      <h2>Shipped primitives</h2>
      <p>
        The real <code>DataTable</code> with the real design tokens — not the prototype vocabulary
        above. Words left, quantities right, headers following their column (D-DS1).
      </p>
      <DataTable :columns="shippedColumns" :rows="shippedRows" row-key="unit">
        <template #cell-status="{ value }">
          <span :class="[BADGE_BASE, toneClass(String(value) === 'Alert' ? 'danger' : String(value) === 'Review' ? 'warning' : 'success')]">
            {{ value }}
          </span>
        </template>
      </DataTable>

      <h3>Checkbox</h3>
      <p class="lab-shipped-note">
        Here because its alignment could not be seen any other way: it is block-level so stacked
        options cannot share a line, and the box sits on the FIRST line of a label rather than in the
        middle of a wrapped one. Both rulers below are the check — the box's centre must meet the
        first line's centre, whether the label wraps or not.
      </p>
      <div class="lab-shipped-row" style="flex-direction: column; align-items: stretch; gap: 0">
        <AppCheckbox v-model="labCheckA">Residue only — the packaging is empty but not cleaned</AppCheckbox>
        <AppCheckbox v-model="labCheckB">Marked “Limited Quantity” on the BOL</AppCheckbox>
        <AppCheckbox v-model="labCheckC">
          A deliberately long label that wraps onto a second line so the box can be seen holding its
          place beside the first one rather than drifting to the middle of the block
        </AppCheckbox>
      </div>

      <h3>Tab strip</h3>
      <p class="lab-shipped-note">
        The same well and pill as the segmented control below, read from one recipe rather than
        written twice (D-DT16). The ground is brand-tinted, not grey, and the selected tab reads as
        a raised object — surface, ring and elevation — rather than as a hole cut in a slab. The
        vertical rail gets neither: it sits on the page ground and marks its row instead.
      </p>
      <div class="lab-shipped-row">
        <AppTabs v-model="labTab" :tabs="labTabs" label="Qualification view" />
        <AppTabs v-model="labTab" :tabs="labTabs" label="Qualification rail" orientation="vertical" />
      </div>

      <h3>Segmented control</h3>
      <p class="lab-shipped-note">
        One answer from a short fixed set, every option visible, one tap to change — a radio group
        drawn as a strip, with the roving tabindex and arrow keys that role promises. The second one
        is <code>inherited</code>: the chosen value is shown outlined because it came from a lower
        layer (a person following their role), and choosing it anyway is still a real answer.
      </p>
      <div class="lab-shipped-row">
        <AppSegmentedControl v-model="labSegment" :options="labSegmentOptions" label="Fuel access" />
        <AppSegmentedControl v-model="labSegment" :options="labSegmentOptions" label="Fuel access, following the role" inherited />
        <AppSegmentedControl v-model="labSegment" :options="labSegmentOptions" label="Fuel access, locked" disabled />
      </div>

      <h3>Icon chip</h3>
      <p class="lab-shipped-note">
        Seven tones, two sizes, one glyph — the comparison that matters is across the row (D-DT17).
        A solid gradient down one hue's ramp with a white glyph on it, so the chip carries a tile's
        colour and the tile's ground can stay neutral. ⚠ The stops are different ramp STEPS in the
        two schemes: the dark ramps turn over between 300 and 400, so light's pair renders pale in
        dark. Switch the scheme here and the chips should read as equally solid, not paler.
      </p>
      <div class="lab-shipped-row">
        <AppIconChip v-for="tone in shippedTones" :key="tone" :icon="FuelCardIcon" :tone="tone" />
        <AppIconChip v-for="tone in shippedTones" :key="`sm-${tone}`" :icon="TruckIcon" :tone="tone" size="sm" />
      </div>

      <h3>Avatar</h3>
      <p class="lab-shipped-note">
        An initial in a circle, standing in for a person where a name is already on screen. One
        letter from an email, two from a name, by the same rule and with no special-casing of the
        <code>@</code>. Deliberately decorative — it carries no accessible name, because its only
        caller sits inside a control that already announces the address, and naming it there would
        make a screen reader say it twice.
      </p>
      <div class="lab-shipped-row">
        <AppAvatar label="miroslav@fuelguard.io" size="sm" />
        <AppAvatar label="miroslav@fuelguard.io" />
        <AppAvatar label="Marcus Reyes" />
        <AppAvatar :label="null" />
      </div>

      <h3>Breadcrumbs</h3>
      <p class="lab-shipped-note">
        Walked from <code>meta.parent</code>, never declared per route (D-DS17) — so a renamed route
        cannot leave a stale trail behind. The last crumb is the current page and is text, not a
        link. Below <code>sm</code> only the immediate parent survives; the back chevron in the
        header bar is the full-trail fallback on a phone, which is why it was not retired.
      </p>
      <div class="lab-shipped-row" style="flex-direction: column; align-items: flex-start; gap: 1rem">
        <BreadcrumbTrail :trail="labTrailDeep" />
        <BreadcrumbTrail :trail="labTrailTwo" />
        <!-- Renders nothing: one crumb is the current page, which the h1 beneath already says. -->
        <BreadcrumbTrail :trail="labTrailOne" />
      </div>

      <h3>Near-miss timeline</h3>
      <p class="lab-shipped-note">
        Fills whose case stayed <em>clear</em> while scoring above the near-miss floor — the history
        a reviewer holding a live case wants, and the one shape a filterable table serves badly. The
        marker turns warning at the weight a single signal would have needed to raise a review on its
        own, so a row of identical dots never pretends every near miss is the same.
      </p>
      <div class="lab-shipped-row" style="flex-direction: column; align-items: stretch">
        <CaseTimeline :entries="labNearMisses" :total="labNearMisses.length" :threshold="40" />
      </div>

      <h3>Sidebar sections</h3>
      <p class="lab-shipped-note">
        Collapsible sections, with the one holding the current page pinned open. A collapsed section
        keeps reporting its badge total, because otherwise closing it hides the fact that something
        inside needs attention.
      </p>
      <div class="lab-sidebar">
        <nav aria-label="Lab navigation">
          <ul class="flex flex-col gap-y-0.5">
            <SidebarNavSection
              v-for="group in labNavGroups"
              :key="group.key"
              :group="group"
              :open="labSectionOpen(group.key)"
              :is-current="labIsCurrent"
              :is-pinned="() => false"
              :pin-full="false"
              @toggle="labToggleSection(group.key)"
            />
          </ul>
        </nav>
      </div>

      <h3>Identity</h3>
      <div class="lab-shipped-row">
        <AppButton variant="primary">Add transaction</AppButton>
        <AppButton variant="secondary">Export</AppButton>
        <AppButton variant="soft">Filters</AppButton>
        <AppButton variant="ghost">Cancel</AppButton>
        <AppButton variant="danger">Archive</AppButton>
        <a class="text-link hover:text-link-hover text-sm font-medium" href="#">A link</a>
      </div>
      <div class="lab-shipped-row">
        <span v-for="tone in shippedTones" :key="tone" :class="[BADGE_BASE, toneClass(tone)]">{{ tone }}</span>
      </div>
      <div class="lab-shipped-row">
        <span class="rounded-control bg-brand-accent px-3 py-1.5 text-xs font-medium text-ink">brand-accent</span>
        <span class="rounded-control bg-brand-accent-soft px-3 py-1.5 text-xs font-medium text-ink">accent-soft</span>
        <span class="rounded-control bg-brand-accent-strong px-3 py-1.5 text-xs font-medium text-ink-inverse">accent-strong</span>
        <span class="rounded-control bg-action-primary px-3 py-1.5 text-xs font-medium text-action-primary-foreground">action</span>
        <span class="rounded-control bg-selected-surface px-3 py-1.5 text-xs font-medium text-ink">selected</span>
      </div>
    </section>
  </div>
</template>

<style scoped src="./design-system-lab.css"></style>
