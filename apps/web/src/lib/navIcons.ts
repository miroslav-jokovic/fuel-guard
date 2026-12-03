import {
  AdsIcon,
  ArchiveBoxIcon,
  AtIcon,
  BeakerIcon,
  MicroscopeIcon,
  CurrencyDollarIcon,
  DocumentTextIcon,
  ChartAverageIcon,
  GaugeIcon,
  PhoneIcon,
  RouteIcon,
  CheckCircleIcon,
  ClipboardDocumentCheckIcon,
  ClipboardDocumentListIcon,
  ClockIcon,
  Cog6ToothIcon,
  CubeIcon,
  BoltIcon,
  ExceptionLedgerIcon,
  IftaLedgerIcon,
  InvoiceIcon,
  ExclamationTriangleIcon,
  HomeIcon,
  LoadsIcon,
  PaperAirplaneIcon,
  MapIcon,
  OdometerIcon,
  PetrolPumpIcon,
  ReconciliationIcon,
  ReportChartIcon,
  FuelCardIcon,
  ShieldCheckIcon,
  RoadIcon,
  TollRoadIcon,
  ShieldExclamationIcon,
  HazmatPlacardIcon,
  ToolboxIcon,
  UnitKitIcon,
  TrailerIcon,
  TrophyIcon,
  TruckIcon,
  TruckStopIcon,
  UserGroupIcon,
  UserListIcon,
  ChatIcon,
  PencilSquareIcon,
  ChecklistIcon,
  WrenchIcon,
  UsersIcon,
  VehicleIcon,
  TrainingIcon,
  FlagIcon,
  type Icon,
} from "@silvicom/ui/icons";

/**
 * The sidebar's glyphs, keyed by surface — the half of the catalogue that cannot live in
 * `packages/shared` (D-SURF3, SURFACE-ENTITLEMENTS-PLAN.md S1).
 *
 * Shared depends on `zod` alone and is compiled for React Native for `apps/driver`; importing Vue
 * icon components there would break that build, and `packages/ui` does not depend on shared either.
 * So the permission facts live in `SURFACES` and the pictures live here.
 *
 * This is NOT a second home for a permission — an icon is not one. It IS the exact point where an
 * author who has not read that decision concludes "the catalogue can't live in shared" and
 * duplicates the whole thing web-side. `lint:surfaces` asserts these keys are exactly the
 * catalogue's, in both directions, so the split cannot silently drift.
 */
export const SURFACE_ICONS: Record<string, Icon> = {
  dashboard: HomeIcon,
  chat: ChatIcon,
  notes: PencilSquareIcon,
  // ORC-R2: the Operations page — every check, case colour and feed on one board.
  "ops.overview": BoltIcon,
  // ORC-R1: past operations briefings — a report of figures. (Billing wears the document, Fleet report the average.)
  "ops.briefings": ReportChartIcon,
  // ORC-R2b: grading a check's decisions — a verdict, ticked.
  "ops.review": CheckCircleIcon,

  "fuel.log": PetrolPumpIcon,
  "fuel.cards": FuelCardIcon,
  "fuel.spend": ReconciliationIcon,
  "fuel.invoices": InvoiceIcon,
  "fuel.exceptions": ExceptionLedgerIcon,
  "fuel.ifta": IftaLedgerIcon,

  // LM8. Neither MapIcon (Fuel Planning wears it, three rows down and in this same group) nor
  // RadarIcon (Detection coverage wears it on the Settings index) — U5/D-UI6 is the record of what
  // one glyph on two unrelated items costs a reader.
  "dispatch.loads": LoadsIcon,
  "dispatch.messages": PaperAirplaneIcon,
  "dispatch.assignments": ClipboardDocumentCheckIcon,
  "dispatch.fuel-planning": MapIcon,
  "dispatch.truck-stops": TruckStopIcon,
  "dispatch.lumper-cases": ArchiveBoxIcon, // freight coming off the trailer; no other item uses the box
  // Out of route follow-ups (D-WD13): the path a truck left. The live map's route toggle is a button, not a menu row.
  "dispatch.route-follow-ups": RouteIcon,
  "dispatch.broker-mail": AtIcon, // an email address: the broker mail in a dispatcher's Outlook; no other item uses the @

  "safety.alerts": ExclamationTriangleIcon,
  // Safety's follow-up desk (D-ORC41): driving events Samsara keeps flagging. Not the shop desk's phone — no
  // two items wear one glyph (nav.test.ts).
  "safety.follow-ups": FlagIcon,
  "safety.driver-performance": TrophyIcon,
  "safety.idling": ClockIcon,
  // A microscope for the DOT testing program (MEDSTOP-PLAN §7A.7). It wore the test tube until the
  // owner's review 2026-10-13: that is Fuel's section glyph, and both are on screen at once in the
  // sidebar — the argument "they never sit side by side in one group" did not survive being looked at.
  "safety.drug-alcohol": MicroscopeIcon,
  "safety.roadside-inspections": RoadIcon,
  "safety.training": TrainingIcon,
  "safety.placard-calculator": HazmatPlacardIcon,
  "safety.hazmat-review": ShieldExclamationIcon,

  // ⚠ U5/D-UI6: Applicants rendered Building02Icon — a BUILDING, for the person applying. The LABEL
  // is deliberately untouched: RECRUITING-SYSTEM-PLAN R9 owns the word and renames it when the
  // recruiter board lands (D-UI8).
  // ⚠ Screening readiness and the inquiry queue lost their icons at B4 with their nav entries
  // (D-HUI8). `check-surfaces.mjs` requires the two key sets to match EXACTLY in both directions,
  // so an icon left behind for a surface that is no longer in the nav fails the gate — which is the
  // gate doing its job: a glyph nothing renders is the first half of a sidebar entry coming back.
  "recruitment.applicants": UserListIcon,

  // Q-APX18 (a): the Ads workspace's one entry. The megaphone is Settings' "Ads control" card's glyph already, and
  // nothing in the menu wears it, so the entry and the card it absorbed read as one place.
  "ads.overview": AdsIcon,

  "fleet.vehicles": VehicleIcon,
  "fleet.trailers": TrailerIcon,
  "fleet.drivers": UserGroupIcon,
  "fleet.odometer": OdometerIcon,

  "finance.fleet-report": ChartAverageIcon,
  "finance.billing": DocumentTextIcon,
  "finance.tolls": TollRoadIcon,

  // The shop's home. It kept `GaugeIcon` through I4's relabel from "Repair spend" to "Shop": a gauge
  // reads as "the shop at a glance", which is what the page became, and the glyph is unique in the
  // menu already. Changing it would have been churn without a reason (D-UI6 is about COLLISIONS).
  "maintenance.repair-spend": GaugeIcon,
  // A part is a discrete thing on a shelf. `CubeIcon` is unused anywhere else in the menu — the last
  // time two live nav items shared a glyph (Driver qualification and Assignments, U5/D-UI6), the
  // collapsed rail is where that failure was worst.
  "maintenance.parts": CubeIcon,
  // An asset is a thing with a number on it, kept in a box or on a truck. `ToolboxIcon` is unused
  // anywhere else in the menu; see the barrel for why it is not the wrench the group wears. A row
  // again since M7 (Q-MX7), after M1 had made it a child of Trucks & trailers.
  "maintenance.assets": ToolboxIcon,
  // What each truck is CARRYING, which is a different question from the truck itself — `TruckIcon`
  // is the fleet group's and `VehicleIcon` is Vehicles'. See the barrel for the whole note.
  "maintenance.units": UnitKitIcon,
  "maintenance.inspections": ChecklistIcon,
  // The warning desk is worked by phone (WARNING-DESK-PLAN D-WD16): calls, not texts. No other item wears it.
  "maintenance.follow-ups": PhoneIcon,

  "admin.settings": Cog6ToothIcon,
  "admin.users": UsersIcon,
};

/** The icon shown for a labelled group in the collapsed rail. Keyed by `SURFACE_GROUPS[].key`. */
export const GROUP_ICONS: Record<string, Icon> = {
  fuel: BeakerIcon,
  dispatch: MapIcon,
  safety: ShieldCheckIcon,
  recruitment: ClipboardDocumentListIcon,
  ads: AdsIcon,
  fleet: TruckIcon,
  finance: CurrencyDollarIcon,
  maintenance: WrenchIcon,
  admin: Cog6ToothIcon,
};
