import {
  CORRELATION_THRESHOLDS, RECON_STATUS_LABELS,
  FUEL_EXCEPTION_STATUS_LABELS, type FuelExceptionStatus,
  isLowStock, type StockLevel,
  ASSET_STATUS_LABELS, type AssetStatus,
  ASSET_MOVEMENT_REASON_LABELS, movesHolder, type AssetMovementReason,
  KIT_STATE_LABELS, type KitState,
  type FileChipKind, type CaseColour,
} from "@silvicom/shared";
// Modern "soft" badge styling — light fill + subtle inset ring — used consistently across the app.
// Tones are semantic (design tokens), not raw palette colors: danger > caution > warning > success…
const SOFT = {
  danger: "bg-danger-50 text-danger-700 ring-1 ring-inset ring-danger-600/20",
  caution: "bg-caution-50 text-caution-700 ring-1 ring-inset ring-caution-600/20",
  warning: "bg-warning-50 text-warning-700 ring-1 ring-inset ring-warning-600/20",
  success: "bg-success-50 text-success-700 ring-1 ring-inset ring-success-600/20",
  info: "bg-info-50 text-info-700 ring-1 ring-inset ring-info-600/20",
  brand: "bg-brand-50 text-brand-700 ring-1 ring-inset ring-brand-600/20",
  neutral: "bg-surface-subtle text-ink-muted ring-1 ring-inset ring-edge",
} as const;

export type BadgeTone = keyof typeof SOFT;

/**
 * Base classes for a pill badge; combine with a tone from the helpers below.
 *
 * Deliberately NO `capitalize` (removed 2026-08-20, recruiting plan R0b): the transform title-cased
 * every word, so the label maps' sentence-case strings rendered wrong — "No response" became
 * "No Response" — and the copy rule (contract §7.1) lost to a utility class. Labels own their
 * casing. A badge that still renders a raw machine token adds `capitalize` at its own call site;
 * each such site is a vocabulary that has not been mapped yet, which is exactly why it should stay
 * visible rather than papered over here.
 */
export const BADGE_BASE = "inline-flex items-center gap-1 rounded-detail px-2 py-0.5 text-xs font-medium";

/** D-ORC9's case colours onto tones (resolved success, waiting caution, unresolved danger, no data neutral): the desk and the Operations page. */
export const CASE_COLOUR_TONE: Record<CaseColour, BadgeTone> = { green: "success", yellow: "caution", red: "danger", gray: "neutral" };

/** Soft badge classes for a semantic tone (unknown keys fall back to neutral). */
export const toneClass = (key: string): string => SOFT[key as BadgeTone] ?? SOFT.neutral;

export function severityTone(sev: string): string {
  return toneClass(sev === "critical" ? "danger" : sev === "high" ? "caution" : sev === "medium" ? "warning" : "neutral");
}

export function statusTone(status: string): string {
  return toneClass(
    status === "open" ? "brand" : status === "investigating" ? "warning" : status === "resolved" ? "success" : "neutral",
  );
}

/** Fuel-log transaction status: alert | review | verified | clear. */
export function txnStatusTone(status: string): string {
  return toneClass(status === "alert" ? "danger" : status === "review" ? "warning" : status === "verified" ? "success" : "neutral");
}

/**
 * A Med-Stop test outcome (MEDSTOP-PLAN F-4/F-5; `medstopTestOutcome` in shared decides the outcome).
 * A violation is danger, a dilute or an unrecognised wording is a warning to review, a negative is
 * success; everything else (cancelled, not-a-refusal, a medical exam, pending) is neutral.
 */
export function medstopOutcomeTone(outcome: string): string {
  return toneClass(
    outcome === "positive" || outcome === "refusal" ? "danger"
      : outcome === "negative_dilute" || outcome === "unrecognised" ? "warning"
      : outcome === "negative" ? "success"
      : "neutral",
  );
}

export function inviteTone(status: string): string {
  return toneClass(status === "pending" ? "warning" : status === "accepted" ? "success" : "neutral");
}

/**
 * What a truck is doing on the live map: moving | stopped | parked | offline (LM8, D-LM9, D-LM24).
 *
 * Descriptive rather than a severity ramp. `offline` is NOT amber, and that is the one ruling here
 * with a number behind it: 54 of 199 trucks rendered offline the day the board first had data, and a
 * page that is a fifth alarm-coloured teaches its reader to stop reading colour. `stopped` is `info`
 * and not `warning` for the reason D-LM9 refuses the word `idle` — an instantaneous "engine on,
 * speed 0" is not a judgement about a driver, and the `idle` module owns the judgement that is.
 *
 * ⚠ `parked` WAS the second grey and is now amber (D-LM24). The objection above is about POPULATION,
 * so it was re-measured rather than inherited: production, 2026-09-16, stopped 123 · offline 59 ·
 * moving 17 · **parked 1**. `parked` is a ten-minute transitional band — heard from 5 to 15 minutes
 * ago — that almost nothing is ever in, so amber there colours half a percent of a board rather than
 * a fifth of it, and the "stop reading colour" failure the sentence above guards against needs volume.
 *
 * ⚠ The map's marker colours are the SAME four decisions in a different medium and live in
 * `features/livemap/liveMapLayer.ts`, because a maplibre layer needs a concrete colour string rather
 * than a class. They are token classes there too, and they must be changed together — this pair is
 * why: the rail shows a census DOT from that file next to a state BADGE from this one, so the two
 * disagreeing is visible in one glance, in one column.
 */
export function vehicleStateTone(state: string): string {
  return toneClass(
    state === "moving" ? "success" : state === "stopped" ? "info" : state === "parked" ? "warning" : "neutral",
  );
}

/**
 * A near-miss fill's timeline marker (G3) — a fill whose case stayed CLEAR but whose combined score
 * reached `entityRisk.ts`'s NEAR_THRESHOLD_SCORE.
 *
 * The breakpoint is `CORRELATION_THRESHOLDS.review` (60) and is not a design choice: a case is
 * levelled `review` when a SINGLE signal weighs >= 60, so a fill whose signals SUM past 60 while no
 * one of them reaches it is a fill the engine deliberately let through. That is the near miss worth
 * a warning marker. Below it the score is elevated but nothing individually came close, so it stays
 * neutral - colouring every near miss alike would make the list say nothing.
 *
 * WARNING: deliberately NOT `toneClass`. Those are pill classes - a pale `bg-*-50` fill plus `ring-1
 * ring-inset` - which are right behind 11px of text and invisible as an 8px dot; the first cut
 * shipped that way and the markers could not be seen against the card. A marker needs a solid fill.
 * The neutral case uses the `edge-strong` ROLE rather than a `neutral-*` ramp, per the token
 * contract: roles for neutrals, ramps only for status and brand tints.
 */
const MARKER = {
  warning: "bg-warning-600",
  neutral: "bg-edge-strong",
  // Added for the asset history (I8): an ordinary move is a fact rather than a warning, and the
  // neutral dot is already spoken for by the end of a thing's life.
  info: "bg-info-600",
} as const;

export function nearMissMarker(score: number): string {
  return score >= CORRELATION_THRESHOLDS.review ? MARKER.warning : MARKER.neutral;
}

/** Declined-attempt suspicion: alert | review | clear. */

export function suspicionTone(level: string | null | undefined): string {
  return toneClass(level === "alert" ? "danger" : level === "review" ? "warning" : "neutral");
}

// ── Driver qualification (DQF plan D4): one vocabulary, mapped in exactly one place ───────────
//
// D4 collapsed four status vocabularies into this file; no .vue file carries a DQ status string of
// its own. One word changed since (DRIVER-PAGE-REDESIGN-PLAN Q-DP3 (c), owner 2026-12-05): D4 read
// `missing` and `expired` both as "Blocked". On 2026-12-01, 196 of 196 active drivers had 0 papers
// in 360 (the paper is in a cabinet) and were dispatched daily, so every row read a red "Blocked"
// the office knew was false, and the expired items drowned in it. A missing paper now reads
// "Missing" (neutral); only an expired one is red. Dispatch is the API's hold, not a badge.
// `dqFileBadge` keeps D4's words: it is a verdict on a driver, not a description of one paper.

export interface DqBadge {
  label: string;
  tone: BadgeTone;
}

/** Per-requirement state (DqItemState) → On file / Expiring / Expired / Missing (Q-DP3). */
export function dqItemBadge(state: string): DqBadge {
  switch (state) {
    case "current":
      return { label: "On file", tone: "success" };
    case "expiring":
      return { label: "Expiring", tone: "warning" };
    case "expired":
      return { label: "Expired", tone: "danger" };
    case "missing":
      return { label: "Missing", tone: "neutral" };
    default:
      return { label: state, tone: "neutral" };
  }
}

/**
 * A roster expiry cell — CDL, medical card, hazmat endorsement (R4, D-ROS9).
 *
 * ── WHY `urgent` IS PART OF THE ANSWER AND NOT A TEMPLATE'S DECISION ─────────────────────────────
 * A tinted pill on every row of every one of these three columns is 60 pills on a 20-row page, and
 * a badge that appears everywhere stops meaning anything — the same argument `archivedBadge` records
 * for returning null on a live row. So a date that is simply fine renders as PLAIN TEXT, and only a
 * date that needs a phone call is tinted.
 *
 * That rule lives here rather than in the cell template because it is a vocabulary decision, and the
 * design contract's rule is that no `.vue` file carries one. A caller reads `urgent` and renders;
 * it never re-decides what counts as urgent.
 *
 * ── WHY "Missing" IS DANGER AND AN ABSENT REQUIREMENT IS NOTHING ────────────────────────────────
 * A missing CDL blocks dispatch today, so it is not a quiet cell. But a requirement that does not
 * APPLY — hazmat at a carrier without the module — must render as "—", never as "Missing": the
 * projection omits it entirely (`dqRosterCells`), so a null cell here means "not asked of this
 * driver", which is the truth rather than an accusation.
 */
export interface DqExpiryBadge extends DqBadge {
  /** Render tinted when true; plain text when false. */
  urgent: boolean;
}

export function dqExpiryBadge(
  cell: { state: string; goodUntil: string | null; expiryUnknown: boolean } | undefined,
  formatDay: (iso: string) => string,
): DqExpiryBadge | null {
  if (!cell) return null; // the requirement does not apply to this driver — the cell reads "—"
  if (cell.state === "missing") return { label: "Missing", tone: "danger", urgent: true };
  // Evidence on file that records no expiry is a data defect, not an eternal licence (D-DQ6).
  if (cell.expiryUnknown) return { label: "No expiry on file", tone: "warning", urgent: true };
  if (!cell.goodUntil) return null;
  const label = formatDay(cell.goodUntil);
  if (cell.state === "expired") return { label, tone: "danger", urgent: true };
  if (cell.state === "expiring") return { label, tone: "warning", urgent: true };
  return { label, tone: "neutral", urgent: false };
}

/**
 * Archived, or not (migration 0235).
 *
 * A one-value vocabulary, and it lives here for the same reason the five-value ones do: the rule is
 * that no `.vue` file carries a status literal or a local tone `Record`, and "the label is obvious"
 * is exactly the argument that put `STATE_TONE` in a component for four months. `neutral` because
 * archiving is not a warning about the person — it is a fact about which list they are on.
 *
 * Returns null when the row is live, so a caller renders nothing rather than an "Active" badge that
 * would appear on every row of the default view and mean nothing.
 */
export function archivedBadge(archivedAt: string | null | undefined): DqBadge | null {
  return archivedAt ? { label: "Archived", tone: "neutral" } : null;
}

/**
 * An office member's suspension (Q-SET12, migration 0393) → badge, or null for an active member.
 *
 * Null rather than "Active" for `archivedBadge`'s reason: a badge on every row of the Users page
 * would mean nothing. `warning`, not `danger` — a suspension is a reversible hold on access, and the
 * page's red is kept for the one act that is not (Remove). `null`/`undefined` both read as active,
 * because an API on the previous build sends no `suspendedAt` at all.
 */
export function suspendedBadge(suspendedAt: string | null | undefined): DqBadge | null {
  return suspendedAt ? { label: "Suspended", tone: "warning" } : null;
}

/**
 * A stock line's level (INVENTORY-PLAN.md I4, D-INV4).
 *
 * ── IT ASKS `isLowStock`; IT DOES NOT RE-IMPLEMENT IT ──────────────────────────────────────────
 * The comparison is `inventoryRules.ts`'s, and that file exists precisely because the low-stock
 * card, the low-stock filter and the API must agree about the same shelf. A `quantity <= reorder`
 * written here would be a second definition with a delay fuse: the day the rule grows a lead-time
 * term, the badge and the list it sits in would disagree and each would look right on its own.
 *
 * ── A NULL REORDER POINT IS NO BADGE AT ALL, EVEN ON AN EMPTY SHELF ───────────────────────────
 * This is the rule's own deliberate half, carried through to the pixel: nobody has said what
 * "enough" means for this part, so the system has not established there is too little of it, and a
 * red pill would report a shortage the shop never defined. An empty shelf with no reorder point is
 * visible as a zero on-hand, which is the honest signal and is what the quantity column already
 * shows. Same reasoning as `archivedBadge` returning null on a live row: a badge that appears on
 * every row means nothing.
 *
 * `Out` and `Low` are split because they are two different phone calls — one is "order more before
 * we run out", the other is "a truck is waiting and there are none".
 */
export function stockLevelBadge(stock: StockLevel): DqBadge | null {
  if (!isLowStock(stock)) return null;
  return stock.quantityOnHand === 0
    ? { label: "Out", tone: "danger" }
    : { label: "Low", tone: "warning" };
}

/**
 * An asset's status (INVENTORY-PLAN.md I8, D-INV24).
 *
 * ── THE LABELS ARE SHARED'S; ONLY THE TONE IS DECIDED HERE ────────────────────────────────────
 * `ASSET_STATUS_LABELS` is the one spelling of these five words and the driver app (I13) reads the
 * same map. A label typed here would be a second vocabulary with a delay fuse — the failure the
 * recruiting plan's R0b fixed across three files.
 *
 * ── `in_service` GETS NO BADGE, AND THAT IS THE POINT ─────────────────────────────────────────
 * A badge that appears on every row means nothing (`archivedBadge` and `stockLevelBadge` both make
 * the same call). Nearly every asset a shop owns is in service, so the pill is reserved for the
 * ones that are NOT — the tablet at the repair shop, the strap nobody can find, the thing that has
 * been written off. That is also why the list can be scanned: the coloured rows are the exceptions.
 *
 * `in_repair` is `warning` and not `neutral` because D-INV24 makes it a gap in a truck's kit: the
 * tablet is still unit 654's and it is still missing FROM 654, which is exactly what a kit check
 * needs to shout about. `lost` is `danger` — an unresolved fact somebody has to chase — while
 * `retired` is `neutral`, because a decision that was taken deliberately is not an alarm.
 */
export function assetStatusBadge(status: AssetStatus): DqBadge | null {
  if (status === "in_service") return null;
  const tone: BadgeTone =
    status === "lost" ? "danger" : status === "in_repair" ? "warning" : status === "spare" ? "info" : "neutral";
  return { label: ASSET_STATUS_LABELS[status], tone };
}

/**
 * A unit's kit against what it should hold (INVENTORY-PLAN.md I9, D-INV12).
 *
 * ── `complete` GETS NO BADGE ──────────────────────────────────────────────────────────────────
 * The same rule `assetStatusBadge` and `stockLevelBadge` follow: a badge on every row means nothing,
 * so the pill is reserved for the units somebody has to do something about. A fleet whose kits are
 * all complete shows a clean list, and the coloured rows are the walk to make.
 *
 * `short` is `danger` and `extra` is `neutral`, which is `deriveKitStatus`'s own asymmetry made
 * visible: a missing strap is a load that cannot be secured, and a spare chain is at worst untidy.
 *
 * ⚠ Its label is TWO WORDS ("Extra items"), so a caller must render it with `BADGE_BASE` and not
 * with `AppBadge` — that primitive carries `capitalize` and would title-case it on screen while the
 * source read correctly. Recorded here because this helper is where the next author will look.
 */
export function kitStatusBadge(state: KitState): DqBadge | null {
  if (state === "complete") return null;
  return { label: KIT_STATE_LABELS[state], tone: state === "short" ? "danger" : "neutral" };
}

/**
 * An asset movement's marker on the history rail (I8).
 *
 * Solid fills, not `toneClass` — see `nearMissMarker` above for why pill classes are invisible as an
 * 8 px dot. Three tones for seven reasons, and the split is `movesHolder`'s: a REPORT is somebody
 * saying something is wrong and is the row a reader is scanning for, `retired` closes the thing's
 * life, and everything else is an ordinary move.
 *
 * ⚠ It asks `movesHolder`; it does not re-list the reporting reasons. That split is stated once in
 * `HOLDER_PRESERVING_REASONS`, and the day an eighth reason arrives a copy here would quietly render
 * it as an ordinary move.
 */
export function assetMovementMarker(reason: AssetMovementReason): string {
  if (!movesHolder(reason)) return MARKER.warning;
  return reason === "retired" ? MARKER.neutral : MARKER.info;
}

/**
 * A load stop's marker on the truck drawer's rail (DB6): the stops still ahead are what a dispatcher
 * reads the rail for, so they are coloured; a stop already reached is history and takes the plain dot.
 */
export function stopMarker(reached: boolean): string {
  return reached ? MARKER.neutral : MARKER.info;
}

/** The one spelling of what a movement was, for the rail's headline. */
export const assetMovementLabel = (reason: AssetMovementReason): string =>
  ASSET_MOVEMENT_REASON_LABELS[reason];

/** HOS duty status → badge (moved from DriversPage per D3 — the contract's §8 flagged the local
 *  map, and its -100/-700 pairs, as the violation). */
export function hosStatusBadge(status: string): DqBadge {
  switch (status) {
    case "driving":
      return { label: "Driving", tone: "info" };
    case "on_duty":
      return { label: "On duty", tone: "warning" };
    case "sleeper":
      return { label: "Sleeper", tone: "neutral" };
    case "off_duty":
      return { label: "Off duty", tone: "neutral" };
    case "yard_move":
      return { label: "Yard move", tone: "neutral" };
    case "personal_conveyance":
      return { label: "Personal", tone: "neutral" };
    default:
      return { label: "Unknown", tone: "neutral" };
  }
}

/**
 * The dispatch board's on-time verdict (`onTimeVerdict` in `@silvicom/shared`) → badge. One spelling
 * for every page that shows it — the board row and, from DB5b, the Loads page (D-DB6). "Unknown" is
 * neutral and never green: no appointment, or no ETA, is not on time.
 */
export function onTimeBadge(verdict: string): DqBadge {
  switch (verdict) {
    case "on_time":
      return { label: "On time", tone: "success" };
    case "at_risk":
      return { label: "At risk", tone: "warning" };
    case "late":
      return { label: "Late", tone: "danger" };
    default:
      return { label: "No ETA", tone: "neutral" };
  }
}

/** Driver-app access (active | disabled | none) → badge (moved from DriversPage per D3). */
export function appAccessBadge(access: string): DqBadge {
  switch (access) {
    case "active":
      return { label: "Active", tone: "success" };
    case "disabled":
      return { label: "Disabled", tone: "warning" };
    default:
      return { label: "—", tone: "neutral" };
  }
}

/** Whole-file state (complete | incomplete | not_started) → the same three words. */
export function dqFileBadge(state: string): DqBadge {
  switch (state) {
    case "complete":
      return { label: "OK", tone: "success" };
    case "incomplete":
      return { label: "Blocked", tone: "danger" };
    case "not_started":
      return { label: "Not started", tone: "neutral" };
    default:
      return { label: state, tone: "neutral" };
  }
}

/**
 * A file's chip (UNIT-FILES-PLAN UF4): the word comes from `fileChip`, only the tone is decided here.
 * Expired is red because the unit is off the road; missing, date-only and not-dated are all work owed,
 * each a smaller job than the one before; expiring is the call to make this month.
 */
export function fileChipTone(kind: FileChipKind): BadgeTone {
  switch (kind) {
    case "expired":
      return "danger";
    case "missing":
      return "caution";
    case "date_only":
    case "not_dated":
    case "expiring":
      return "warning";
    case "complete":
      return "success";
    default:
      return "neutral";
  }
}

/**
 * A reconciliation row's status.
 *
 * The words come from `RECON_STATUS_LABELS` in `@silvicom/shared` — the machine token and the label
 * ship as a pair, so no `.vue` file carries a status literal — and only the TONE is decided here.
 *
 * The three tones say what a reader should do, not how bad the row sounds. A fill the vendor billed and
 * we never recorded is the fuel-theft surface and is the only red; a drifted or card-drifted match
 * AGREES about the money and is merely qualified, so it is neutral rather than a warning.
 */
export function reconStatusBadge(status: string): DqBadge {
  switch (status) {
    case "clean":
      return { label: RECON_STATUS_LABELS.clean, tone: "success" };
    case "missing_in_system":
      return { label: RECON_STATUS_LABELS.missing_in_system, tone: "danger" };
    case "missing_on_report":
      return { label: RECON_STATUS_LABELS.missing_on_report, tone: "caution" };
    case "amount_mismatch":
    case "gallon_mismatch":
    case "other":
      return { label: RECON_STATUS_LABELS[status], tone: "warning" };
    case "date_drift":
    case "card_drift":
    case "amount_unknown":
      return { label: RECON_STATUS_LABELS[status], tone: "neutral" };
    default:
      return { label: status, tone: "neutral" };
  }
}

/**
 * An exception's status, in the ledger and its slide-over.
 *
 * The words come from `FUEL_EXCEPTION_STATUS_LABELS` in `@silvicom/shared`; only the TONE is decided
 * here. What the tones say is *what a reader should do*, not how bad the row sounds:
 *
 *   open / investigating  — somebody's work, and warning is the colour of work outstanding
 *   disputed              — with the vendor now; ours to chase, not ours to decide
 *   credited              — settled in our favour, and the only success on this surface
 *   dismissed             — a decision, deliberately neutral rather than red: choosing not to pursue
 *                           $40 is good judgement, and colouring it as a loss would discourage it
 *   no longer found       — nobody decided anything; it stopped appearing. Neutral for that reason.
 */
export function fuelExceptionStatusBadge(status: string): DqBadge {
  const label = FUEL_EXCEPTION_STATUS_LABELS[status as FuelExceptionStatus] ?? status;
  switch (status) {
    case "open":
      return { label, tone: "warning" };
    case "investigating":
      return { label, tone: "info" };
    case "disputed":
      return { label, tone: "caution" };
    case "credited":
      return { label, tone: "success" };
    case "dismissed":
    case "resolved_by_reingest":
      return { label, tone: "neutral" };
    default:
      return { label, tone: "neutral" };
  }
}

/**
 * What KIND of money a finding is. Only the two recoverable-or-unexplained kinds carry weight:
 * `unrecorded` is fuel we cannot account for and is the fuel-theft surface, `overbilled` is money to
 * go and get back. `unbilled` is neither — the vendor may simply not have invoiced yet — so colouring
 * it as a problem would put a red row in front of somebody with nothing to do about it.
 */
export function fuelExceptionAmountTone(amountKind: string): string {
  if (amountKind === "unrecorded") return "text-danger-700";
  if (amountKind === "overbilled" || amountKind === "premium") return "text-caution-800";
  return "text-ink";
}
