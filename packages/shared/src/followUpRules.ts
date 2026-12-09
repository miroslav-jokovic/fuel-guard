/**
 * The warning desk's rule catalogue (docs/plans/maintenance/WARNING-DESK-PLAN.md D-WD10–D-WD12).
 *
 * ── THE ONE PLACE A DEFAULT IS DECIDED ───────────────────────────────────────────────────────────
 * A rule says which Samsara warnings count, how many times a problem must repeat before a person
 * follows it up (the "Nth time"), over how many days, and where the line sorts. The database stores
 * only an admin's override (`follow_up_rules`, 0653); every default is computed here — the fixed
 * kinds below, and one kind per Samsara alert configuration whose default is DERIVED from its trigger
 * type ids. A configuration added in Samsara tomorrow therefore arrives with a sensible default and
 * nothing to code; a copied list of configuration ids would be a second source of truth.
 *
 * ── WHERE EVERY NUMBER COMES FROM ────────────────────────────────────────────────────────────────
 * Each default was run against the live account's last 30 days (plan §1.6): together they open ≈ 22
 * follow-ups per working day — one person's list, with room. The trigger ids are Samsara's
 * (GET /alerts/configurations; developers.samsara.com/reference/getconfigurations).
 *
 * Pure: no clock, no I/O.
 */

/**
 * `idling` joined with ORC-C4 (OPERATIONS-ORCHESTRATOR-PLAN D-ORC41): 0684 put it in both CHECKs, and production
 * has carried 0684 since the 2026-12-02 release. Its cases are listed on the maintenance desk's Idling tab
 * above the stops (followUpDesks.ts). No Samsara rule defaults to it; an idling case is a playbook's.
 */
export const FOLLOW_UP_CATEGORIES = ["maintenance", "safety", "compliance", "route", "idling"] as const;
export type FollowUpCategory = (typeof FOLLOW_UP_CATEGORIES)[number];

export const FOLLOW_UP_SEVERITIES = ["urgent", "high", "normal"] as const;
export type FollowUpSeverity = (typeof FOLLOW_UP_SEVERITIES)[number];

export const WARNING_SOURCES = ["alert", "safety", "dvir", "atis", "lamp", "hos"] as const;
export type WarningSource = (typeof WARNING_SOURCES)[number];

export const WARNING_SUBJECTS = ["truck", "trailer", "driver"] as const;
export type WarningSubject = (typeof WARNING_SUBJECTS)[number];

/**
 * What a CASE may be about (`follow_ups.subject_kind`, 0653 widened by 0695 — OPERATIONS-ORCHESTRATOR-PLAN
 * D-ORC7): Samsara's three warning subjects, plus a fuel `card` and a `connector` (a data feed gone stale —
 * one case for the office, not one per truck, D-ORC6). A warning is still only ever about the first three
 * (`WARNING_SUBJECTS`, `samsara_warnings`' CHECK). The warning-desk matrix pins this list to the CHECK.
 * Since 0747 (REPAIR-WORKER-PLAN D-RW49) also a `repair_bill`: a bill the bills worker hands to a person when it
 * found no unit to raise the case on; its key is the `repair_bill_mails` id.
 */
export const FOLLOW_UP_SUBJECTS = [...WARNING_SUBJECTS, "card", "connector", "repair_bill"] as const;
export type FollowUpSubject = (typeof FOLLOW_UP_SUBJECTS)[number];

/**
 * The signal table a playbook's case points at (the case's source kind, 0695, D-ORC7). The signal keeps its
 * own lifecycle there; the case is the thing people work. Null on a rule line: its source is its rule's
 * warnings. Pinned to the CHECK by the warning-desk matrix.
 */
export const FOLLOW_UP_SOURCE_KINDS = [
  "samsara_warning", "idle_episode", "card_fraud_incident", "fuel_exception", "tpms_episode", "connector",
] as const;
export type FollowUpSourceKind = (typeof FOLLOW_UP_SOURCE_KINDS)[number];
/** The signal a case came from, in the desk's words (ORC-C3: "its source"). */
export const FOLLOW_UP_SOURCE_KIND_LABELS: Record<FollowUpSourceKind, string> = {
  samsara_warning: "Samsara warning",
  idle_episode: "Idle stop",
  card_fraud_incident: "Card fraud alert",
  fuel_exception: "Fuel exception",
  tpms_episode: "Tire pressure readings",
  connector: "Data feed",
};

export interface FollowUpRule {
  key: string;
  label: string;
  source: WarningSource;
  subject: WarningSubject;
  enabled: boolean;
  /** Open a follow-up at this many warnings… */
  thresholdCount: number;
  /** …inside this many days. */
  windowDays: number;
  /**
   * For a warning that is a STATE rather than an event (an open defect, an engine lamp): it counts
   * only once it has been active this long. 0 = counts as soon as it happens.
   */
  minActiveHours: number;
  /** An episode shorter than this is not a warning at all (the ATIS lamp's own 10-minute definition). */
  minDurationMinutes: number;
  category: FollowUpCategory;
  severity: FollowUpSeverity;
  /** What to say and ask on the call (D-WD28) — the catalogue's, never an admin's (see `CallScript`). */
  script: CallScript;
}

/**
 * The two lines at the top of a line's drawer (WARNING-DESK-V2-PLAN D-WD28): *Say* is what the office
 * tells the driver the warning is, *Ask* is the question that turns the call into an answer.
 *
 * Why in the catalogue and not a table: the words are part of the rule, like its threshold, and one
 * carrier uses them. Q-WD14 (owner ruling 2026-11-28): Claude drafts them from the rule and Samsara's own
 * wording, the safety manager approves them in one review, and a correction is an edit here. Admin
 * editing waits until a second carrier needs different words — `FollowUpRuleOverride` deliberately has
 * no script.
 *
 * Register: short sentences a driver understands on a bad phone line, and that a reader whose first
 * language is not English can say aloud. No blame in *Say*; *Ask* is open, never yes/no alone.
 */
export interface CallScript {
  say: string;
  ask: string;
}

/** The fixed kinds — the sources that are not Samsara alert configurations. */
export const FIXED_RULES: readonly FollowUpRule[] = [
  // Trailer tire losing air: 20 follow-ups / 30 days at 3 in 7 (§1.2). Samsara: lamp on > 10 min.
  { key: "atis", label: "Trailer tire losing air (ATIS lamp)", source: "atis", subject: "trailer", enabled: true,
    thresholdCount: 3, windowDays: 7, minActiveHours: 0, minDurationMinutes: 10, category: "maintenance", severity: "normal",
    script: { say: "Samsara shows the tire-pressure lamp on your trailer keeps coming on. A tire may be losing air.",
      ask: "At your next stop, can you check the trailer tires and tell me which one is low? Do you need a tire shop on your route?" } },
  { key: "safety_serious", label: "Serious driving event", source: "safety", subject: "driver", enabled: true,
    thresholdCount: 1, windowDays: 1, minActiveHours: 0, minDurationMinutes: 0, category: "safety", severity: "high",
    script: { say: "The camera recorded a serious driving event on your truck. I am calling to hear what happened.",
      ask: "Are you and the truck OK? What happened at that moment?" } },
  { key: "safety_other", label: "Repeated driving events", source: "safety", subject: "driver", enabled: true,
    thresholdCount: 3, windowDays: 7, minActiveHours: 0, minDurationMinutes: 0, category: "safety", severity: "normal",
    script: { say: "The camera recorded several driving events for you this week, like following too close or hard braking.",
      ask: "What is making the drive hard right now — traffic, the route, the schedule? What can you do differently on this trip?" } },
  { key: "hos_driving", label: "Hours of service — driving limit broken", source: "hos", subject: "driver", enabled: true,
    thresholdCount: 1, windowDays: 1, minActiveHours: 0, minDurationMinutes: 0, category: "compliance", severity: "high",
    script: { say: "Your logs show you went over a driving-hours limit.",
      ask: "What kept you driving past the limit? Do you need help planning your next break or your stops?" } },
  // One warning per driver-DAY (D-WD19), so 5 means "5 of the last 7 days not certified". Measured
  // 2026-11-28 once the duplicates were counted out: 3 in 7 is 83 drivers, 5 in 7 is 33 — a day's calls
  // beside every other rule (Q-WD13, owner ruling 2026-11-28: as recommended).
  { key: "hos_unsubmitted", label: "Hours of service — logs not submitted", source: "hos", subject: "driver", enabled: true,
    thresholdCount: 5, windowDays: 7, minActiveHours: 0, minDurationMinutes: 0, category: "compliance", severity: "normal",
    script: { say: "Your logs for several days this week are not certified in the ELD.",
      ask: "Can you certify them today? Is something stopping you — the app, the tablet, or a log you think is wrong?" } },
  // 44 of 46 open defects were older than 3 days on 2026-11-26 — "reported and never fixed".
  { key: "dvir_open", label: "Defect reported and not fixed", source: "dvir", subject: "truck", enabled: true,
    thresholdCount: 1, windowDays: 30, minActiveHours: 48, minDurationMinutes: 0, category: "maintenance", severity: "normal",
    script: { say: "An inspection report shows a defect on this unit that is still not marked fixed.",
      ask: "Is the defect still there? If it was repaired, who repaired it and when?" } },
  { key: "lamp_stop", label: "Red STOP lamp on", source: "lamp", subject: "truck", enabled: true,
    thresholdCount: 1, windowDays: 30, minActiveHours: 0, minDurationMinutes: 0, category: "maintenance", severity: "urgent",
    script: { say: "Samsara shows the red STOP lamp on your truck. That lamp means a serious engine problem.",
      ask: "Where are you now, and can you pull over safely? What does the dash show?" } },
  { key: "lamp_amber", label: "Check-engine lamp on for days", source: "lamp", subject: "truck", enabled: true,
    thresholdCount: 1, windowDays: 30, minActiveHours: 72, minDurationMinutes: 0, category: "maintenance", severity: "normal",
    script: { say: "Samsara shows the check-engine lamp on your truck has been on for several days.",
      ask: "Does the truck drive normally — power, temperature, no smoke or new noise? When can it come to the shop?" } },
];

/**
 * Safety behaviours serious enough to follow up the FIRST time (D-WD11). Everything else counts
 * toward `safety_other`. Names are Samsara's `behaviorLabels[].label`.
 */
export const SERIOUS_SAFETY_BEHAVIOURS: ReadonlySet<string> = new Set([
  "Crash", "RanRedLight", "ForwardCollisionWarning", "SevereSpeeding", "Drowsy", "MobileUsage",
  "NoSeatbelt", "ObstructedCamera", "DidNotYield",
]);

/** HOS violation types that are a broken driving limit (`hos_driving`); `unsubmittedLogs` is its own. */
export const HOS_DRIVING_TYPES: ReadonlySet<string> = new Set([
  "shiftDrivingHours", "shiftHours", "cycleHoursOn", "restbreakMissed",
]);

/** Severity order for sorting and for raising a line (never lowering it). */
export const FOLLOW_UP_SEVERITY_RANK: Record<FollowUpSeverity, number> = { urgent: 0, high: 1, normal: 2 };

export function higherSeverity(a: FollowUpSeverity, b: FollowUpSeverity): FollowUpSeverity {
  return FOLLOW_UP_SEVERITY_RANK[a] <= FOLLOW_UP_SEVERITY_RANK[b] ? a : b;
}

/** A Samsara alert configuration as the rule card needs it. */
export interface AlertConfigurationSummary {
  id: string;
  name: string;
  isEnabled: boolean;
  triggerTypeIds: number[];
  /**
   * An Out of route trigger's own distance (`triggerParams.outOfRoute.maxOffRouteMeters`; ours is
   * 9,656 m = 6 mi, measured 2026-11-27). The off-route map judges against this, so a change made in
   * Samsara moves our verdict with it (OUT-OF-ROUTE-MAP-ANALYSIS D-ORM4). Absent on any other alert.
   */
  outOfRouteMeters?: number;
}

/** Samsara's Out of route trigger type. */
export const OUT_OF_ROUTE_TRIGGER = 1027;

/**
 * Samsara's idling trigger type. Its rule stays off on the desk (below), but its incidents are still
 * COLLECTED: the idle-text detector attaches each to its own episode as evidence (IDLE-TEXTS D-IT1).
 */
export const IDLE_ALERT_TRIGGER = 1019;

/**
 * Samsara's tire-pressure trigger type — the truck's own TPMS reporting a tire low or leaking over J1939.
 * Measured 2026-12-04: the one configuration carrying it is "Tire Pressure Low or Leak – J1939/R141" (73
 * incidents in 60 days), and no other configuration does. The collector stores each incident's trigger ids
 * in `samsara_warnings.detail.triggerIds`, so the daily briefing finds truck tire incidents by this id, never
 * by the configuration's name, which the carrier may rename in Samsara tomorrow. A trailer has no TPMS
 * here: its tire signal is the ATIS lamp, the fixed `atis` rule above.
 */
export const TIRE_PRESSURE_TRIGGER = 1043;

/** Alert configurations whose incidents are collected though no desk rule counts them: the idle ones (D-IT1). */
export function isEvidenceOnlyAlert(config: AlertConfigurationSummary): boolean {
  return config.isEnabled && config.triggerTypeIds.includes(IDLE_ALERT_TRIGGER);
}

/**
 * Trigger ids whose alerts are OFF by default, each with the reason (plan §1.6):
 * 1019 idling (owner ruling — the idle module's), 1003 temperature (reefer, 0 incidents), 5016
 * towing-zone geofence (real-time, already pushed to the driver and the role), 5033/5039/1023 safety
 * behaviours (read directly as safety events — counting the alert too would double them), 5005 DVIR
 * submitted (read directly as defects), 1013/1021/1022 engine on/off and movement on their own.
 */
const OFF_BY_DEFAULT = new Set([IDLE_ALERT_TRIGGER, 1003, 5016, 5017, 5033, 5039, 1023, 5005, 1013, 1021, 1022]);
/** Named trigger ids: speed (1000, 5022), critically low fuel (1005), panic button (1034), dashcam disconnected (1012/1046/1045). */
const SPEED_TRIGGERS = new Set([1000, 5022]);
const LOW_FUEL_TRIGGERS = new Set([1005]);
const PANIC_TRIGGERS = new Set([1034]);
const DASHCAM_TRIGGERS = new Set([1012, 1046, 1045]);
/** Trigger ids that are about the driver rather than the truck: speed and low fuel. */
const DRIVER_TRIGGERS = new Set([...SPEED_TRIGGERS, ...LOW_FUEL_TRIGGERS]);
/** Out of route (1027) is the dispatch-shared category (D-WD13). */
const ROUTE_TRIGGERS = new Set([OUT_OF_ROUTE_TRIGGER]);
const SAFETY_TRIGGERS = SPEED_TRIGGERS;
/** The panic button is urgent the first time; a disconnected dashcam is followed up once. */
const URGENT_ONCE = PANIC_TRIGGERS;
const ONCE = new Set([...PANIC_TRIGGERS, ...DASHCAM_TRIGGERS]);

export function alertRuleKey(configurationId: string): string {
  return `alert:${configurationId}`;
}

/**
 * The derived default for one Samsara alert configuration. A configuration Samsara reports as
 * disabled is off here too — there is nothing to collect.
 */
export function alertRuleDefault(config: AlertConfigurationSummary): FollowUpRule {
  const ids = config.triggerTypeIds;
  const any = (set: Set<number>) => ids.some((id) => set.has(id));
  const once = any(ONCE);
  return {
    key: alertRuleKey(config.id),
    label: config.name,
    source: "alert",
    subject: any(DRIVER_TRIGGERS) ? "driver" : "truck",
    // On when at least one trigger is one the desk counts: "battery below 12 V AND engine off" is a
    // battery alert, even though engine-off on its own is not worth a call.
    enabled: config.isEnabled && ids.some((id) => !OFF_BY_DEFAULT.has(id)),
    thresholdCount: once ? 1 : 3,
    windowDays: 7,
    minActiveHours: 0,
    minDurationMinutes: 0,
    category: any(ROUTE_TRIGGERS) ? "route" : any(SAFETY_TRIGGERS) ? "safety" : "maintenance",
    severity: any(URGENT_ONCE) ? "urgent" : "normal",
    script: alertScript(config.name, ids),
  };
}

/**
 * The call script for an alert kind (D-WD28), DERIVED from its trigger type ids like every other default
 * here, so a configuration added in Samsara tomorrow arrives with words to say. The most pressing trigger
 * wins (a panic button before anything else); a configuration with none of the named triggers (battery,
 * cranking, fault codes) is read back by its own Samsara name, which is the wording the driver's dash
 * and Samsara's app already use.
 */
function alertScript(name: string, ids: readonly number[]): CallScript {
  const any = (set: Set<number>) => ids.some((id) => set.has(id));
  if (any(PANIC_TRIGGERS)) {
    return { say: "The panic button was pressed in your truck.",
      ask: "Are you safe right now? Do you need police, an ambulance or roadside help?" };
  }
  if (any(DASHCAM_TRIGGERS)) {
    return { say: "The dash camera in your truck is disconnected.",
      ask: "Is the camera cable plugged in and is its light on? Can you reconnect it now, or does the truck need the shop?" };
  }
  if (any(ROUTE_TRIGGERS)) {
    return { say: "Samsara shows your truck off the planned route several times.",
      ask: "Are you on a detour, at a fuel stop or at a shop? Do you need the route sent to you again?" };
  }
  if (any(SPEED_TRIGGERS)) {
    return { say: "Samsara recorded your truck over our fleet's speed limit several times this week.",
      ask: "What is pushing the speed — the appointment time, the road, the truck's governor? What do you need to keep it under the limit?" };
  }
  if (any(LOW_FUEL_TRIGGERS)) {
    return { say: "Samsara shows your truck ran very low on fuel several times this week.",
      ask: "Where will you fuel next? Do you need a fuel stop added to your route, or is the fuel card working?" };
  }
  return { say: `Samsara sent the alert "${name}" for your truck several times this week.`,
    ask: "Did you see a warning on the dash? Does the truck drive normally, and when can it come to the shop?" };
}

/** An admin's stored override, as `follow_up_rules` holds it. */
export interface FollowUpRuleOverride {
  ruleKey: string;
  enabled: boolean;
  thresholdCount: number;
  windowDays: number;
  minActiveHours: number;
  category: FollowUpCategory;
  severity: FollowUpSeverity;
}

/**
 * Every rule in force for an org: the fixed kinds plus one per alert configuration, each with the
 * admin's override applied where there is one. An override for a configuration Samsara no longer
 * lists is dropped — there is nothing left for it to count.
 */
export function resolveFollowUpRules(
  configs: readonly AlertConfigurationSummary[],
  overrides: readonly FollowUpRuleOverride[],
): FollowUpRule[] {
  const byKey = new Map(overrides.map((o) => [o.ruleKey, o]));
  const defaults = [...FIXED_RULES, ...configs.map(alertRuleDefault)];
  return defaults.map((rule) => {
    const o = byKey.get(rule.key);
    if (!o) return { ...rule };
    return {
      ...rule,
      enabled: o.enabled,
      thresholdCount: o.thresholdCount,
      windowDays: o.windowDays,
      minActiveHours: o.minActiveHours,
      category: o.category,
      severity: o.severity,
    };
  });
}

/** One warning as the evaluator reads it (a row of `samsara_warnings`, camel-cased). */
export interface DeskWarning {
  kind: string;
  subjectKind: WarningSubject;
  vehicleSamsaraId: string | null;
  trailerSamsaraId: string | null;
  driverSamsaraId: string | null;
  unitName: string | null;
  driverName: string | null;
  label: string;
  happenedAt: string;
  endedAt: string | null;
  stillActive: boolean;
}

/** The Samsara id a warning is ABOUT, for its rule's subject. null = it cannot be followed up. */
export function warningSubjectId(w: Pick<DeskWarning, "subjectKind" | "vehicleSamsaraId" | "trailerSamsaraId" | "driverSamsaraId">): string | null {
  if (w.subjectKind === "trailer") return w.trailerSamsaraId;
  if (w.subjectKind === "driver") return w.driverSamsaraId;
  return w.vehicleSamsaraId;
}

/** The display name of what a warning is about. */
export function warningSubjectName(w: Pick<DeskWarning, "subjectKind" | "unitName" | "driverName">): string | null {
  return w.subjectKind === "driver" ? w.driverName : w.unitName;
}

const HOUR = 3_600_000;
const MINUTE = 60_000;

/**
 * Does this warning count toward its rule at `nowMs`? An episode shorter than the rule's minimum is
 * not a warning; a state warning counts only once it has been active long enough.
 */
export function warningCounts(rule: FollowUpRule, w: Pick<DeskWarning, "happenedAt" | "endedAt" | "stillActive">, nowMs: number): boolean {
  const start = Date.parse(w.happenedAt);
  const end = w.stillActive || !w.endedAt ? nowMs : Date.parse(w.endedAt);
  if (rule.minDurationMinutes > 0 && end - start < rule.minDurationMinutes * MINUTE) return false;
  if (rule.minActiveHours > 0 && (!w.stillActive || nowMs - start < rule.minActiveHours * HOUR)) return false;
  return true;
}

export type FollowUpDecision =
  | { open: false }
  | { open: true; firstAt: string; lastAt: string; count: number; activeCount: number };

/**
 * Should a NEW follow-up open for one (rule, subject)? `warnings` are the subject's warnings of this
 * rule, `countFrom` the moment counting starts again (the last closed follow-up's close, or null).
 * Opens when, inside any window of `windowDays` ending at the newest counting warning, at least
 * `thresholdCount` counting warnings happened. Pure.
 */
export function decideOpen(
  rule: FollowUpRule,
  warnings: readonly DeskWarning[],
  countFrom: string | null,
  nowMs: number,
): FollowUpDecision {
  if (!rule.enabled) return { open: false };
  const fromMs = countFrom ? Date.parse(countFrom) : -Infinity;
  const counting = warnings
    .filter((w) => Date.parse(w.happenedAt) > fromMs && warningCounts(rule, w, nowMs))
    .sort((a, b) => Date.parse(a.happenedAt) - Date.parse(b.happenedAt));
  if (counting.length === 0) return { open: false };
  const newestWarning = counting[counting.length - 1];
  if (!newestWarning) return { open: false };
  const newest = Date.parse(newestWarning.happenedAt);
  // A state rule (defect, lamp) is judged on what is active NOW, however old; an event rule on the
  // window ending at its newest warning, which must itself be inside the window from now.
  const windowMs = rule.windowDays * 24 * HOUR;
  if (rule.minActiveHours === 0 && nowMs - newest > windowMs) return { open: false };
  const inWindow = counting.filter((w) => Date.parse(w.happenedAt) > newest - windowMs);
  const first = inWindow[0];
  if (!first || inWindow.length < rule.thresholdCount) return { open: false };
  return {
    open: true,
    firstAt: first.happenedAt,
    lastAt: newestWarning.happenedAt,
    count: inWindow.length,
    activeCount: inWindow.filter((w) => w.stillActive).length,
  };
}

/** An ATIS lamp on this long is serious (D-WD12): the desk raises it to `high`, and the trailer tire worker reads it. */
export const ATIS_SERIOUS_AFTER_MS = 4 * HOUR;

/** Severity a line should carry given its warnings (D-WD12) — never lower than the rule's. */
export function warningSeverity(rule: FollowUpRule, warnings: readonly DeskWarning[], nowMs: number): FollowUpSeverity {
  let sev = rule.severity;
  for (const w of warnings) {
    if (w.kind.startsWith("safety") && w.label.split(", ").includes("Crash")) sev = higherSeverity(sev, "urgent");
    if (rule.key === "atis") {
      const end = w.stillActive || !w.endedAt ? nowMs : Date.parse(w.endedAt);
      if (end - Date.parse(w.happenedAt) >= ATIS_SERIOUS_AFTER_MS) sev = higherSeverity(sev, "high");
    }
  }
  return sev;
}

/** "Looks fixed — confirm": nothing still active and a quiet day since the last warning (D-WD6). */
export function looksFixed(activeCount: number, lastAt: string, nowMs: number): boolean {
  return activeCount === 0 && nowMs - Date.parse(lastAt) >= 24 * HOUR;
}

/** "Warned again after the call": a warning newer than the last contact (D-WD6). */
export function warnedAfterContact(lastAt: string, contactedAt: string | null): boolean {
  return contactedAt !== null && Date.parse(lastAt) > Date.parse(contactedAt);
}
