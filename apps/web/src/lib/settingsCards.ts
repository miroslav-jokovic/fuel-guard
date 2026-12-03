import {
  AdjustmentsHorizontalIcon,
  AdsIcon,
  AtIcon,
  BellIcon,
  BooksCheckIcon,
  BuildingOffice2Icon,
  ChatIcon,
  ClipboardDocumentCheckIcon,
  PrinterIcon,
  ClipboardDocumentListIcon,
  LicenseIcon,
  ConnectIcon,
  LockIcon,
  DatabaseSyncIcon,
  DevicePhoneMobileIcon,
  MapIcon,
  RadarIcon,
  ReeferTruckIcon,
  ReportChartIcon,
  UsersIcon,
  TrophyIcon,
  type Icon,
} from "@silvicom/ui/icons";
import { SURFACES, moduleEnabled, surfaceAllowed, type ModuleSet, type SectionClaim, type SurfaceClaim, type UserRole } from "@silvicom/shared";

/**
 * The Settings directory's cards — what each LOOKS like, and nothing about who sees it
 * (SETTINGS-PERMISSIONS-PLAN.md SP1).
 *
 * Until SP1 every card carried its own `show:` expression — `session.admin`, `session.can("roster")`,
 * `session.admin || session.readOnly` — which made this page the fourth home of each screen's gate,
 * beside the route meta, the API and the RLS policy. Nine of those were `session.admin`, and that is
 * why nine screens could not be offered on the Permissions page: nothing on it could move them.
 *
 * So the card and the screen now ask one question. `SettingsPage.vue` finds each card's surface in
 * the catalogue and shows it exactly when `surfaceAllowed` would let the router open it. What stays
 * here is presentation only — the icon (which cannot live in `shared`, for `navIcons.ts`'s reason),
 * the sentence under the name, and which of the page's two blocks it sits in. Array order is card
 * order. `apps/web/src/pages/SettingsPage.test.ts` holds the split: every screen the catalogue says
 * is reached from Settings has a card, and every card names a real surface.
 */
export interface SettingsCard {
  /** A surface key — its label, path and gate are read from the catalogue, never restated here. */
  key: string;
  icon: Icon;
  desc: string;
  block: "config" | "reports";
}

export const SETTINGS_CARDS: readonly SettingsCard[] = [
  { key: "admin.settings.org", icon: BuildingOffice2Icon, desc: "Profile, allowed domains, and operating hours.", block: "config" },
  { key: "safety.carrier-records", icon: LicenseIcon, desc: "PHMSA registration, operating authority, and the insurance and IFTA every truck's file counts.", block: "config" },
  { key: "admin.settings.notifications", icon: BellIcon, desc: "The carrier's alerts, on or off, and who is emailed.", block: "config" },
  // Users is a SIDEBAR entry as well as a card, which is why it is named here rather than being one
  // of the catalogue's `reachedFrom` screens.
  { key: "admin.users", icon: UsersIcon, desc: "Invite teammates and manage roles.", block: "config" },
  { key: "admin.settings.permissions", icon: LockIcon, desc: "What each role can reach, and exactly what a given member sees.", block: "config" },
  { key: "admin.settings.driver-app", icon: DevicePhoneMobileIcon, desc: "Which features drivers see, app behavior, per-driver exceptions, and the minimum app version.", block: "config" },
  // The only way in: under Settings, not in the sidebar (owner's ruling 2026-09-28). A recruiter holds
  // `settings: none`, cannot open this page, and does not need the card.
  { key: "admin.recruiting", icon: BooksCheckIcon, desc: "How long application links stay open, the reminder, and who signs the handbook and the road test.", block: "config" },

  { key: "admin.recruiting.ads", icon: AdsIcon, desc: "What the recruiting ads may spend, when they pause themselves, and the switch that stops them.", block: "config" },
  { key: "admin.settings.data", icon: DatabaseSyncIcon, desc: "Samsara sync, re-sync, rebuild anomalies, and data-integrity status.", block: "config" },
  { key: "admin.settings.efs", icon: ConnectIcon, desc: "SOAP credentials, connection test, and per-feed sync for the direct EFS webservice.", block: "config" },
  { key: "admin.settings.mcleod-fleets", icon: ConnectIcon, desc: "Which McLeod dispatcher runs each fleet, and who each dispatcher is here. Builds the dispatch board's My fleet.", block: "config" },
  { key: "maintenance.inspectors", icon: ClipboardDocumentCheckIcon, desc: "Who may perform an annual inspection, and what each person is trained as.", block: "config" },
  { key: "maintenance.devices", icon: PrinterIcon, desc: "Label printers every device prints to without asking, the computer they hang off, and a scanner test.", block: "config" },
  { key: "admin.settings.fleetpal", icon: ConnectIcon, desc: "The FleetPal API key, the hourly repair-record sweep, and what each collection last brought in.", block: "config" },
  { key: "admin.settings.medstop", icon: ConnectIcon, desc: "The Med-Stop API key and its expiry, and the hourly read of the drug and alcohol roster and random pools.", block: "config" },
  { key: "admin.settings.card-control", icon: LockIcon, desc: "Who may put cards on hold and grant fuel overrides, and the EFS write-access check.", block: "config" },
  { key: "admin.settings.operations", icon: AdjustmentsHorizontalIcon, desc: "How far each automatic check may go on its own, its pilot and holdout trucks, its limits, and promotion with the evidence.", block: "config" },

  // Who may call the API, and what with (INTEGRATION-API-PLAN D-API17–D-API20). Only where Silvicom has
  // switched `api_access` on; an office member who is not an admin finds the request form here.

  { key: "admin.settings.api", icon: ConnectIcon, desc: "Tokens for the systems and companies you approve, what each may read and change, requests for access, and every token's calls.", block: "config" },

  { key: "admin.settings.broker-mail", icon: AtIcon, desc: "Whose Outlook the broker mail reader reads and why not, who is left out, and when an unanswered broker email is overdue.", block: "config" },
  // The warning desk's rules (WARNING-DESK-PLAN D-WD10): admin only, by the owner's ruling of 2026-11-26.
  { key: "maintenance.follow-ups.rules", icon: AdjustmentsHorizontalIcon, desc: "Which Samsara warnings open a follow-up for the shop, and how many times a problem must repeat first.", block: "config" },
  { key: "admin.settings.thresholds", icon: AdjustmentsHorizontalIcon, desc: "The limits that decide when a fill is flagged, and the AI second opinion.", block: "config" },
  { key: "admin.settings.driver-performance", icon: TrophyIcon, desc: "How safety, efficiency and idling are weighted into a driver's score.", block: "config" },
  { key: "admin.settings.fuel-planning", icon: MapIcon, desc: "The tank rules, the stations the planner may use, emergencies, prices, and the default load and truck.", block: "config" },
  { key: "admin.settings.audit", icon: ClipboardDocumentListIcon, desc: "Who did what, and when.", block: "config" },
  { key: "chat.compliance", icon: ChatIcon, desc: "Review office chat for an HR, legal or safety matter. Every look is recorded.", block: "config" },
  { key: "chat.teams", icon: ChatIcon, desc: "Make office chat teams and archive them, including teams you are not in.", block: "config" },
  // Reporting & detection-health surfaces — moved off the daily sidebar into Settings.
  { key: "admin.reports", icon: ReportChartIcon, desc: "Fuel spend, MPG, and anomaly summaries to review or export.", block: "reports" },
  { key: "admin.coverage", icon: RadarIcon, desc: "How many fills could be checked against Samsara, truck by truck.", block: "reports" },
  { key: "admin.reefer-coverage", icon: ReeferTruckIcon, desc: "Which trucks have reefer-fueling detection enabled.", block: "reports" },
  { key: "admin.recall-audit", icon: ClipboardDocumentCheckIcon, desc: "Check a sample of unflagged fills to measure what the system misses.", block: "reports" },
];

/**
 * The cards a caller may open, with their catalogue name and path — moved here out of
 * `SettingsPage.vue` when the ⌘K palette became the second reader (SIDEBAR-REDESIGN-PLAN.md D-SB1).
 * The page and the palette ask this one function, so a screen cannot be on the directory and missing
 * from search, or the other way round: the same `surfaceAllowed` the router guard asks.
 *
 * And the org's modules, as the sidebar asks them (`canReachSurface`): a screen whose catalogue entry
 * names a module is not offered to a company that does not have it. Until API-3 (INTEGRATION-API-PLAN
 * D-API20, "appears only when `api_access` is on") no Settings card named a module but Chat teams,
 * which is why this filter never needed them; `modules` null — still loading — offers none of those.
 */
export function visibleSettingsScreens(
  role: UserRole | null,
  sections: SectionClaim | null,
  surfaces: SurfaceClaim | null,
  modules: ModuleSet | null,
): (SettingsCard & { name: string; to: string })[] {
  return SETTINGS_CARDS.flatMap((c) => {
    const s = SURFACES.find((x) => x.key === c.key);
    if (!s || !surfaceAllowed(s, role, sections, surfaces)) return [];
    if (s.module && !moduleEnabled(modules, s.module)) return [];
    return [{ ...c, name: s.label, to: s.path }];
  });
}
