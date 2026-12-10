import type { UserRole } from "../constants.js";
import type { FollowUpCategory } from "../followUpRules.js";
import { SAMSARA_FEED_IDS } from "../samsara/feedHealth.js";

/**
 * What every playbook declares (OPERATIONS-ORCHESTRATOR-PLAN D-ORC20). A playbook is code that handles one
 * kind of case start to finish; this is the shape the engine runs, so the runner (ORC-K3), the settings page
 * (ORC-K4) and the weekly health numbers (D-ORC26) read one declaration instead of each guessing.
 *
 * The gate stays the playbook's own pure function (`idleTextDecision` is the model: facts in, send or a
 * named hold out). What the engine adds around it is the part every playbook would otherwise re-implement
 * and get subtly different: the freshness check that runs FIRST (D-ORC6), and the limits (D-ORC11).
 */

export const OPS_SEVERITIES = ["critical", "high", "normal"] as const;
export type OpsSeverity = (typeof OPS_SEVERITIES)[number];

/**
 * One fact a gate reads, and how old it may be (D-ORC6). `source` names the connector whose feed-pulse
 * pauses this playbook when stale — `samsara`, `mcleod`, `efs` … — so one stale feed opens ONE
 * `connector_stale` case, not one per truck.
 */
/**
 * D-ORC36 (ORC-K6): where a fact comes from — a source with a freshness reader the breaker can ask. Derived from
 * the Samsara feed catalogue (`SAMSARA_FEED_IDS`, feedHealth.ts; the feed-pulse readers of D-ORC27), never
 * listed: a source whose freshness nothing reads could never open a breaker, so it is not a source here. A lane
 * that adds McLeod or FleetPal facts adds their freshness reader and their names together.
 */
export const OPS_FACT_SOURCES = [
  ...SAMSARA_FEED_IDS.map((id) => `samsara_${id}` as const),
  // Lane B audit B#9 (MAIN ruling 2026-12-09): FleetPal's collector, as the bills matcher reads it — its reader is
  // `readFleetpalPaperworkSyncedAt` (modules/fleetpal), its bound `FLEETPAL_PAPERWORK_FRESH_MS`, wired in opsRails.ts.
  "fleetpal" as const,
];
export type OpsFactSource = (typeof OPS_FACT_SOURCES)[number];

export interface OpsFactSpec<K extends string = string> {
  key: K;
  maxAgeMs: number;
  /** D-ORC36: the source the fact is read from; the runner's breaker for that source holds the run. */
  source: OpsFactSource;
}

export type OpsGateResult<H extends string> = { act: true } | { hold: H };

/** One rung of the escalation ladder; recipients are DERIVED from the role (D-ORC22, Q-ORC8). */
export interface OpsEscalationRung {
  afterMin: number;
  toRole: UserRole;
}

export interface OpsLimits {
  /** Most actions one driver may receive from this playbook per local day. */
  perDriverPerDay: number;
  /** Most actions this playbook may take for one org per day. A breach holds and opens one case (OWASP ASI08). */
  perOrgPerDay: number;
}

export interface PlaybookContract<TFacts, THold extends string, TSignal = unknown> {
  /** Lower snake case, unique; also the policy principal's name (`policy:<key>`). */
  key: string;
  /**
   * The playbook's name in words — what every screen that lists it says (ORC-K6, for ORC-R2b's pages): "Idling",
   * never `idling`. Declared beside the key, so a list on the web is never a second registry of names.
   */
  label: string;
  /** Bumped on any change to the gate or actions; recorded on every step and audit row. */
  version: number;
  /**
   * D-ORC32: promotion evidence counts the CURRENT version's decisions only. A version that changed neither the
   * gate nor the facts may declare the oldest version whose decisions still count for it (`evidenceCarriesFrom:
   * 2` on version 3 counts versions 2 and 3). The declaration is a claim, so it needs its proof beside it: a
   * replay test showing identical decisions on that version's recorded facts (`detail.facts`, D-ORC31). It
   * must be below `version`; absent = this version alone.
   */
  evidenceCarriesFrom?: number;
  /**
   * Whether this playbook's runs are about a vehicle (D-ORC34). Absent = true, which is the safe reading: a
   * vehicle-subject playbook cannot leave Watch without a non-empty pilot and holdout (0703), and only pilot
   * vehicles are ever above Watch (`effectiveMode`). A playbook about a connector or a card declares `false`,
   * so the lists — which are lists of vehicles — never keep it in Watch for ever.
   */
  vehicleSubjects?: boolean;
  /** Source tables it reads signals from (`samsara_warnings`, `idle_episodes`, …). */
  signals: readonly string[];
  facts: readonly OpsFactSpec<Extract<keyof TFacts, string>>[];
  /** Every hold reason the gate can return. Each needs a gate test (D-ORC20 "a test per hold reason"). */
  holdReasons: readonly THold[];
  gate(facts: TFacts): OpsGateResult<THold>;
  /**
   * The hold reasons that mean "not yet" rather than "no" (ORC-K3b). On one of these the runner records the
   * hold and asks the gate again after `holdRecheckMin`; the run stays open (YELLOW) and the re-check spends
   * none of `maxAttempts`, which counts the playbook's own acts. Every other hold ends the run `held` (GRAY).
   *
   * Why the gate cannot just say so itself: a hold reason's meaning is fixed per playbook, not per call —
   * idling's `counting` (under 20 minutes) is always "ask again", its `stopped` (the driver replied STOP)
   * never is — so it is declared once beside `holdReasons` and the settings page and the weekly numbers
   * read the same list (D-ORC20). The idling gate is the case that needed it: IDLE-TEXTS re-asks every
   * minute, and an engine that ended the run at the first "counting" would open a new run per truck per
   * minute instead (2026-12-03, owner ruling "engine fix first").
   */
  recheckHolds?: readonly THold[];
  /** Minutes until a `recheckHolds` hold is asked again. Required when `recheckHolds` is non-empty. */
  holdRecheckMin?: number;
  /**
   * Each hold reason in words, for the desk's run history and the settings page (ORC-K4b, asked for in
   * orchestrator-log/2026-12-03-ORC-C3.md finding 4). The words belong beside the keys they name: a map
   * per playbook on the desk would be a second registry, and the desk showed `counting` as the key with
   * spaces until a playbook said what it means. A hold left out still shows as its key, so declaring
   * labels is never a precondition for a playbook to run; a label for a key that is not a hold reason, or
   * an empty one, is refused at load like any other inconsistent declaration.
   */
  holdLabels?: Partial<Record<THold, string>>;
  /** Action keys from the capability registry (`ACTION_REGISTRY`). */
  actions: readonly string[];
  recheckAfterMin: number;
  /**
   * How long a decided action may wait for its moment (D-ORC38, ORC-K6): an executor that answers "not now"
   * (quiet hours, a 429's Retry-After, the app's motion lock, a suppression) defers the action instead of
   * spending it, and a deferral that would end later than this many minutes after the FIRST one ends the action
   * `expired` (0704 `ops_defer_action`). Absent = `recheckAfterMin`: a decision is never kept longer than the
   * playbook takes to decide again on fresh facts, so a playbook that never said how long its decisions keep gets
   * the shortest bound it already declared, never an engine-wide guess. Idling's is "until the next window opens"
   * (lane P declares it); the gate re-runs before every deferred send either way (`opsDeferredMaxMin`).
   */
  maxDeferMin?: number;
  maxAttempts: number;
  escalation: readonly OpsEscalationRung[];
  caseCategory: FollowUpCategory;
  severityOf(signal: TSignal): OpsSeverity;
  /** The figures its weekly section reports, by name — computed by shared functions the pages use (D-ORC25). */
  weeklyReport: { metrics: readonly string[] };
  limits: OpsLimits;
}

const KEY_RE = /^[a-z][a-z0-9_]{1,40}$/;

/** Hold reasons the ENGINE emits before or after the gate. A playbook may not reuse them for its own. */
export const OPS_ENGINE_HOLDS = ["stale_fact", "missing_fact", "driver_limit", "org_limit"] as const;
export type OpsEngineHold = (typeof OPS_ENGINE_HOLDS)[number];

/**
 * D-ORC35 (ORC-K6): the engine's one suppression, read before every driver-facing action. Each holds the driver's
 * message — never an office case (D-ORC10: urgent office cases still open) — and is re-checked every
 * `OPS_SUPPRESSION_RECHECK_MIN`. Kept apart from `OPS_ENGINE_HOLDS` because those END a run and these never do.
 */
/**
 * `duty_unknown` (D-ORC71, ORC-W1): the driver's duty status is older than `HOS_FRESH_MS` (10 min, the idle gate's own
 * bound) or there is none — unknown, and unknown holds like `driving` (49 CFR 392.80 forbids texting while driving,
 * and "not known" cannot rule it out). Its own name, so the desk says "not known" rather than "is driving"; not the
 * idle gate's `hos_unknown`, which is a playbook's hold and may not be an engine's too.
 */
/**
 * `duty_disagree` (D-ORC118, 2026-12-06): Samsara's live HOS clock and the driver's ELD log say different duty statuses
 * for now. On 12-05 the live clock said on duty three times while the log said off duty (once inside a break the fixed
 * rule would have excused). Neither is trusted alone: the message holds until they agree.
 */
export const OPS_SUPPRESSION_HOLDS = ["in_shop", "inactive", "driving", "duty_unknown", "duty_disagree"] as const;
export type OpsSuppressionHold = (typeof OPS_SUPPRESSION_HOLDS)[number];
export const OPS_SUPPRESSION_RECHECK_MIN = 15;

/**
 * What an executor may answer besides a result (D-ORC38, ORC-K6): `opted_out` — the driver opted out of the
 * message's category (D-ORC37, lane M's outcome) — is a recorded hold, not a failure, and spends no attempt.
 */
export const OPS_EXECUTION_HOLDS = ["opted_out"] as const;
export type OpsExecutionHold = (typeof OPS_EXECUTION_HOLDS)[number];

/** D-ORC38: the run waits for a deferral's time (a Samsara 429 on its read, an action not to be sent yet). */
export const OPS_DEFERRED_HOLD = "deferred";

/**
 * D-ORC36: every run reading a source whose breaker is open waits with this hold, without gathering. It never
 * ends the run: the breaker closes on the first fresh read, and the run asks again.
 */
export const OPS_BREAKER_HOLD = "connector_stale";

/**
 * D-ORC118 (2026-12-06, owner's wrong fact #4 of 12-05): right before an action, the truck's position is read again
 * from the live map's own row (`vehicle_positions`) and compared with the one the decision used (`positionRecheck`,
 * positionRecheck.ts). `position_stale`: that row is missing or older than the idle gate's `POSITION_FRESH_MS`;
 * `position_changed`: the truck is more than `SAME_PLACE_METERS` from where the decision put it. Both WAIT — the
 * next look gathers fresh facts and decides again — and spend no attempt.
 */
export const OPS_POSITION_HOLDS = ["position_stale", "position_changed"] as const;
export type OpsPositionHold = (typeof OPS_POSITION_HOLDS)[number];

/** The engine's holds that WAIT rather than end a run (ORC-K6), for the desk's words (followUpCaseDetail.ts). */
export type OpsEngineWaitHold = OpsSuppressionHold | OpsPositionHold | OpsExecutionHold | typeof OPS_DEFERRED_HOLD | typeof OPS_BREAKER_HOLD;

/** Every hold reason the engine writes itself; a playbook may not declare one of these as its own. */
const ENGINE_OWNED_HOLDS: readonly string[] = [...OPS_ENGINE_HOLDS, ...OPS_SUPPRESSION_HOLDS, ...OPS_POSITION_HOLDS, ...OPS_EXECUTION_HOLDS, OPS_DEFERRED_HOLD, OPS_BREAKER_HOLD];

export class PlaybookContractError extends Error {
  constructor(key: string, problem: string) {
    super(`Playbook "${key}": ${problem}`);
    this.name = "PlaybookContractError";
  }
}

/** Declares a playbook, refusing an inconsistent declaration at module load. */
export function definePlaybook<TFacts, THold extends string, TSignal = unknown>(
  p: PlaybookContract<TFacts, THold, TSignal>,
): PlaybookContract<TFacts, THold, TSignal> {
  const fail = (problem: string): never => {
    throw new PlaybookContractError(p.key, problem);
  };
  if (!KEY_RE.test(p.key)) fail("key must be lower snake case, 2–41 characters");
  if (typeof p.label !== "string" || !p.label.trim() || p.label.length > 80) fail("label must name the playbook in 1–80 characters");
  if (!Number.isInteger(p.version) || p.version < 1) fail("version must be an integer ≥ 1");
  if (p.evidenceCarriesFrom !== undefined && (!Number.isInteger(p.evidenceCarriesFrom) || p.evidenceCarriesFrom < 1 || p.evidenceCarriesFrom >= p.version)) {
    fail("evidenceCarriesFrom must be an integer ≥ 1 and below version");
  }
  if (p.signals.length === 0) fail("must read at least one signal");
  const factKeys = p.facts.map((f) => f.key);
  if (new Set(factKeys).size !== factKeys.length) fail("fact keys must be unique");
  for (const f of p.facts) {
    if (!Number.isFinite(f.maxAgeMs) || f.maxAgeMs <= 0) fail(`fact "${f.key}" needs a positive maxAgeMs`);
    if (!(OPS_FACT_SOURCES as readonly string[]).includes(f.source)) fail(`fact "${f.key}" reads "${f.source}", which is not a source with a freshness reader (OPS_FACT_SOURCES)`);
  }
  if (new Set(p.holdReasons).size !== p.holdReasons.length) fail("hold reasons must be unique");
  for (const h of p.holdReasons) if (ENGINE_OWNED_HOLDS.includes(h)) fail(`hold "${h}" is the engine's`);
  for (const h of p.recheckHolds ?? []) if (!p.holdReasons.includes(h)) fail(`re-check hold "${h}" is not one of its hold reasons`);
  if (new Set(p.recheckHolds ?? []).size !== (p.recheckHolds ?? []).length) fail("re-check holds must be unique");
  if ((p.recheckHolds?.length ?? 0) > 0) {
    if (!Number.isInteger(p.holdRecheckMin) || p.holdRecheckMin! < 1) fail("holdRecheckMin must be an integer ≥ 1 when it has re-check holds");
  } else if (p.holdRecheckMin !== undefined) fail("holdRecheckMin needs at least one re-check hold");
  for (const [h, label] of Object.entries(p.holdLabels ?? {}) as [string, string | undefined][]) {
    if (!(p.holdReasons as readonly string[]).includes(h)) fail(`hold label "${h}" is not one of its hold reasons`);
    if (typeof label !== "string" || !label.trim()) fail(`hold label "${h}" must say something`);
  }
  if (new Set(p.actions).size !== p.actions.length) fail("actions must be unique");
  if (!Number.isInteger(p.recheckAfterMin) || p.recheckAfterMin < 1) fail("recheckAfterMin must be an integer ≥ 1");
  if (p.maxDeferMin !== undefined && (!Number.isInteger(p.maxDeferMin) || p.maxDeferMin < 1)) fail("maxDeferMin must be an integer ≥ 1");
  if (!Number.isInteger(p.maxAttempts) || p.maxAttempts < 1) fail("maxAttempts must be an integer ≥ 1");
  for (let i = 0; i < p.escalation.length; i++) {
    const rung = p.escalation[i]!;
    if (!Number.isInteger(rung.afterMin) || rung.afterMin < 1) fail("escalation afterMin must be an integer ≥ 1");
    if (i > 0 && rung.afterMin <= p.escalation[i - 1]!.afterMin) fail("escalation rungs must rise in afterMin");
  }
  for (const n of ["perDriverPerDay", "perOrgPerDay"] as const) {
    if (!Number.isInteger(p.limits[n]) || p.limits[n] < 1) fail(`limits.${n} must be an integer ≥ 1`);
  }
  return p;
}

// ─── The engine's checks around the gate ───────────────────────────────────────────────────────

/**
 * D-ORC6: every gate's first check is the freshness of each fact it reads. `observedAt` is when each fact
 * was true at its source (sample time, not fetch time); null or absent = missing. Returns the FIRST failing
 * fact in declaration order, so the hold names the most basic one, as `idleTextDecision` does.
 */
export function freshnessHold(
  facts: readonly OpsFactSpec[],
  observedAt: Readonly<Record<string, string | null | undefined>>,
  now: Date,
): { hold: "stale_fact" | "missing_fact"; fact: string } | null {
  for (const f of facts) {
    const at = observedAt[f.key];
    const t = at ? Date.parse(at) : NaN;
    if (!Number.isFinite(t)) return { hold: "missing_fact", fact: f.key };
    if (now.getTime() - t > f.maxAgeMs) return { hold: "stale_fact", fact: f.key };
  }
  return null;
}

/** The versions whose decisions count as this version's promotion evidence (D-ORC32), oldest first. */
export function evidenceVersions(p: Pick<PlaybookContract<unknown, string, unknown>, "version" | "evidenceCarriesFrom">): { from: number; to: number } {
  return { from: p.evidenceCarriesFrom ?? p.version, to: p.version };
}

/** D-ORC38: how many minutes after its first deferral a decided action may still be sent (`maxDeferMin`). */
export function opsDeferredMaxMin(p: Pick<PlaybookContract<unknown, string, unknown>, "maxDeferMin" | "recheckAfterMin">): number {
  return p.maxDeferMin ?? p.recheckAfterMin;
}

/** True when the gate's hold means "ask again later" for this playbook (ORC-K3b), never for an engine hold. */
export function isRecheckHold(p: Pick<PlaybookContract<unknown, string, unknown>, "recheckHolds">, hold: string): boolean {
  return (p.recheckHolds ?? []).includes(hold);
}

/** The words for one of a playbook's own hold reasons, or null when it declares none for it (ORC-K4b). */
export function playbookHoldLabel(p: Pick<PlaybookContract<unknown, string, unknown>, "holdLabels">, hold: string): string | null {
  return (p.holdLabels as Readonly<Record<string, string | undefined>> | undefined)?.[hold] ?? null;
}

/** D-ORC11 limits, checked immediately before an action. Counts are actions already taken today. */
export function limitHold(limits: OpsLimits, counts: { driverToday: number | null; orgToday: number }): "driver_limit" | "org_limit" | null {
  if (counts.orgToday >= limits.perOrgPerDay) return "org_limit";
  if (counts.driverToday !== null && counts.driverToday >= limits.perDriverPerDay) return "driver_limit";
  return null;
}

/**
 * The verify step as the engine runs it: freshness first, then the playbook's own gate. A stale fact never
 * reaches the gate, so no gate can forget D-ORC6.
 */
export function decide<TFacts, THold extends string>(
  p: PlaybookContract<TFacts, THold, unknown>,
  facts: TFacts,
  observedAt: Readonly<Record<string, string | null | undefined>>,
  now: Date,
): { act: true } | { hold: THold | "stale_fact" | "missing_fact"; fact?: string } {
  const stale = freshnessHold(p.facts, observedAt, now);
  if (stale) return stale;
  return p.gate(facts);
}
