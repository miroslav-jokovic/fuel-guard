import { z } from "zod";
import { modeCeilingForRisk, type ActionRisk } from "../capabilities/action.js";

/**
 * How far a playbook may go, per org × playbook (OPERATIONS-ORCHESTRATOR-PLAN D-ORC11, ruled Q-ORC6).
 *
 * | Mode      | AI-NATIVE D-AIN7 | What happens                                                         |
 * |-----------|------------------|----------------------------------------------------------------------|
 * | `off`     | L0               | Nothing runs                                                         |
 * | `watch`   | pre-L4 shadow    | Detect + verify, record what it WOULD do, send nothing. The default |
 * | `confirm` | L3               | Prepare the action; a person with its section confirms; then it runs |
 * | `act`     | L4               | Act within owner-set limits as `policy:<key>`, with kill switch      |
 *
 * D-AIN7 stays the canon; these names are the orchestrator's words for its rungs (plan §1 glossary).
 */
export const OPS_MODES = ["off", "watch", "confirm", "act"] as const;
export type OpsMode = (typeof OPS_MODES)[number];
export const opsModeSchema = z.enum(OPS_MODES);

/** Rank for comparisons, so no caller restates the order. */
export const OPS_MODE_RANK: Readonly<Record<OpsMode, number>> = { off: 0, watch: 1, confirm: 2, act: 3 };

/** A new playbook starts here for every org (D-ORC11). */
export const OPS_DEFAULT_MODE: OpsMode = "watch";

const lower = (a: OpsMode, b: OpsMode): OpsMode => (OPS_MODE_RANK[a] <= OPS_MODE_RANK[b] ? a : b);

/**
 * The mode one action on one vehicle actually runs in — read before EVERY action, never cached from run
 * start (D-ORC11 "kill switches are read before every action").
 *
 * Applied in this order, each only ever LOWERING the mode:
 *   1. the global kill switch (`ops.disabled`) → `off`;
 *   2. the org × playbook setting;
 *   3. the holdout list → at most `watch` (matched vehicles kept unmessaged on purpose, to measure);
 *   4. the pilot list → a vehicle outside it is at most `watch`. An EMPTY pilot list means NOBODY (D-ORC34,
 *      audit A1, amended 2026-12-03). Until then it meant the whole fleet (lane K's K0 reading), which made
 *      "the owner has not chosen a pilot yet" and "the owner chose everybody" the same row. Going fleet-wide
 *      is now its own explicit owner act, `pilotAll` (a settings column, migration 0703),
 *      taken after the pilot week proves the effect; the holdout still applies under it;
 *   5. the action's risk ceiling → `money`/`irreversible` never above `confirm` (D-ORC13).
 *
 * `vehicleId` null (an org-level subject — a connector, a card) skips 3 and 4: pilot and holdout are lists of
 * vehicles, and treating "no vehicle" as "not in the pilot" would silently keep every non-vehicle playbook
 * in `watch` forever.
 *
 * Changing 4 changes nothing that runs today: no org has a playbook above `watch` (every promotion out of
 * Watch was refused `evidence_not_recorded` until ORC-K5), and in `watch` the pilot list is never read.
 */
export interface ModeInputs {
  globalDisabled: boolean;
  orgMode: OpsMode;
  pilotVehicleIds: readonly string[];
  holdoutVehicleIds: readonly string[];
  /** The owner's explicit fleet-wide act (D-ORC34). Absent = false: the pilot list alone decides. */
  pilotAll?: boolean;
  vehicleId: string | null;
  actionRisk: ActionRisk;
}

/**
 * The switches as the runner reads them before every action (`OpsStore.readSwitches`, D-ORC11), less the limits,
 * which decide no mode.
 */
export interface OpsModeSwitches {
  globalDisabled: boolean;
  playbookMode: OpsMode | null;
  orgCap: OpsMode | null;
  pilotVehicleIds: readonly string[];
  holdoutVehicleIds: readonly string[];
  /** D-ORC34's fleet-wide act. Required here, unlike on `ModeInputs`: a reader that drops it would disagree. */
  pilotAll: boolean;
}

/**
 * `effectiveMode`'s inputs from the switches: the ONE place they are put together. The runner (`actOne`) and
 * IDLE-TEXTS' handover (`idlingHandover.ts`) both build them here, so the two can never read the same switches
 * into different modes — before ORC-P2's fix the handover dropped `pilotAll`, and a fleet-wide promotion would
 * have had both the playbook and idle texts message one driver.
 */
export function modeInputsFromSwitches(sw: OpsModeSwitches, vehicleId: string | null, actionRisk: ActionRisk): ModeInputs {
  return {
    globalDisabled: sw.globalDisabled,
    orgMode: orgPlaybookMode(sw.playbookMode, sw.orgCap),
    pilotVehicleIds: sw.pilotVehicleIds,
    holdoutVehicleIds: sw.holdoutVehicleIds,
    pilotAll: sw.pilotAll,
    vehicleId,
    actionRisk,
  };
}

export function effectiveMode(i: ModeInputs): OpsMode {
  if (i.globalDisabled) return "off";
  let mode = i.orgMode;
  if (i.vehicleId !== null) {
    if (i.holdoutVehicleIds.includes(i.vehicleId)) mode = lower(mode, "watch");
    else if (!i.pilotAll && !i.pilotVehicleIds.includes(i.vehicleId)) mode = lower(mode, "watch");
  }
  return lower(mode, modeCeilingForRisk(i.actionRisk));
}

/**
 * The org's own mode for one playbook: its row (no row = `watch`, D-ORC11) under the org's cap row `'*'`
 * (no row = no cap). The cap only ever lowers — it is the org-wide kill switch (0691).
 */
export function orgPlaybookMode(playbookMode: OpsMode | null, orgCap: OpsMode | null): OpsMode {
  const own = playbookMode ?? OPS_DEFAULT_MODE;
  return orgCap === null ? own : lower(own, orgCap);
}

// ─── Promotion ─────────────────────────────────────────────────────────────────────────────────

/**
 * The evidence a promotion needs (Q-ORC6, ruled "as D-ORC11", sharpened by D-ORC32 on 2026-12-03). Our
 * numbers — no authoritative industry threshold exists (plan §3) — and changing them is a ruling, not a tweak.
 *
 * `minSpanDays` (D-ORC32): the sample must span at least seven CALENDAR days in the carrier's own zone, first
 * decision's day to last decision's day inclusive, so one unusual day cannot carry a promotion.
 */
export const OPS_PROMOTION_RULES = {
  /** ≥ 100 decisions reviewed, ≥ 95% "the problem was real", over ≥ 7 calendar days, zero harmful. */
  watchToConfirm: { minReviewed: 100, minRealRate: 0.95, minSpanDays: 7, maxHarmful: 0 },
  /** ≥ 100 confirmed actions, ≥ 98% approved unchanged, over ≥ 7 calendar days, and zero harmful sends. */
  confirmToAct: { minConfirmed: 100, minUnchangedRate: 0.98, minSpanDays: 7, maxHarmful: 0 },
} as const;

/**
 * What D-ORC26's playbook health measures, as the promotion screen shows it. Counted for the playbook's
 * CURRENT version only (plus the versions it declares `evidenceCarriesFrom`, D-ORC32), from when it entered
 * its current mode (ORC-K4b). Every field is computed by 0703 `ops_promotion_evidence`; how each is defined
 * is said there, once.
 */
export const opsPromotionEvidenceSchema = z.object({
  /** Act decisions (`would_act`, `acted`, `awaiting_confirm`) a person reviewed (D-ORC31). */
  reviewed: z.number().int().nonnegative(),
  /** Of those, how many EVERY reviewer's newest verdict said were a real problem. */
  real: z.number().int().nonnegative(),
  /** Calendar days the reviewed decisions span, first to last inclusive (D-ORC32). */
  reviewedDays: z.number().int().nonnegative(),
  /** `confirm` actions a person decided on: approved (final approval) or rejected (0701). */
  confirmed: z.number().int().nonnegative(),
  /** Of those, approved exactly as prepared (D-ORC32: a rejected or edited one counts against). */
  approvedUnchanged: z.number().int().nonnegative(),
  /** Calendar days the decided actions span, first to last inclusive (D-ORC32). */
  confirmedDays: z.number().int().nonnegative(),
  /** Sends the machine checker or a reviewer found harmful (D-ORC33). One is enough to refuse. */
  harmful: z.number().int().nonnegative(),
  /**
   * Sends whose machine harm check is missing or could not see every fact it needs. "Zero harmful" over sends
   * nobody could check is a number nothing measured (ORC-K4b's rule), so one is enough to refuse.
   */
  harmUnchecked: z.number().int().nonnegative(),
});
export type OpsPromotionEvidence = z.infer<typeof opsPromotionEvidenceSchema>;

export type PromotionRefusal =
  | "same_mode"
  | "skips_a_rung"
  | "above_risk_ceiling"
  | "too_few_reviewed"
  | "real_rate_below_threshold"
  | "too_few_confirmed"
  | "unchanged_rate_below_threshold"
  | "span_too_short"
  | "harmful_sends"
  | "harm_unchecked"
  | "evidence_inconsistent"
  | "evidence_not_recorded";

export type OpsEvidenceField = keyof OpsPromotionEvidence;

/**
 * The evidence each promotion reads (D-ORC11, D-ORC32). A field the schema has no record of is passed to
 * `promotionVerdict` as UNRECORDED, and a promotion that needs it is refused `evidence_not_recorded` — never
 * counted as zero. Zero would be a lie both ways: zero reviews refuses honestly, but zero HARMFUL sends would
 * pass a check nothing measured (ORC-K4b). Since ORC-K5 (0703: `ops_reviews`, the harm checks) every field is
 * recorded; the mechanism stays for the next field a rule adds before its record exists.
 */
export const OPS_PROMOTION_NEEDS: Readonly<Record<"confirm" | "act", readonly OpsEvidenceField[]>> = {
  confirm: ["reviewed", "real", "reviewedDays", "harmful", "harmUnchecked"],
  act: ["confirmed", "approvedUnchanged", "confirmedDays", "harmful", "harmUnchecked"],
};

export type PromotionVerdict = { allowed: true } | { allowed: false; refusals: PromotionRefusal[] };

/**
 * May the owner move a playbook from `from` to `to`? Returns EVERY refusal, not the first, so the screen
 * can say all of what is missing at once.
 *
 * - Going DOWN is always allowed and needs no evidence: lowering a mode is the kill switch, and a kill
 *   switch that asks for numbers is not one.
 * - Going UP is one rung at a time. `off → watch` needs nothing (watch sends nothing). `watch → confirm`
 *   and `confirm → act` need their evidence.
 * - The thresholds are on the RATE itself (Q-ORC6's numbers stand, D-ORC32); the Wilson lower bound
 *   (`wilsonLowerBound`) is shown beside it so 95 of 100 reads as "at least ~89%", not used to refuse.
 * - `ceiling` is the highest risk ceiling among the playbook's actions (`modeCeilingForRisk`); promoting
 *   above it would record a mode `effectiveMode` will never honour, which is a lie on the settings page.
 * - `unrecorded` names evidence nothing in the schema records yet (`OPS_PROMOTION_NEEDS`, ORC-K4b).
 * - The preconditions that are not evidence (pilot and holdout lists, the counsel attestation, the fresh
 *   sign-in, D-ORC34) are the route's and 0703 `ops_save_settings`' — they are facts about the request, not
 *   about the playbook's record.
 */
export function promotionVerdict(
  from: OpsMode,
  to: OpsMode,
  evidence: OpsPromotionEvidence,
  ceiling: OpsMode,
  unrecorded: readonly OpsEvidenceField[] = [],
): PromotionVerdict {
  if (from === to) return { allowed: false, refusals: ["same_mode"] };
  if (OPS_MODE_RANK[to] < OPS_MODE_RANK[from]) return { allowed: true };
  const refusals: PromotionRefusal[] = [];
  if (OPS_MODE_RANK[to] - OPS_MODE_RANK[from] > 1) refusals.push("skips_a_rung");
  if (OPS_MODE_RANK[to] > OPS_MODE_RANK[ceiling]) refusals.push("above_risk_ceiling");
  if ((to === "confirm" || to === "act") && OPS_PROMOTION_NEEDS[to].some((f) => unrecorded.includes(f))) refusals.push("evidence_not_recorded");
  if (evidence.real > evidence.reviewed || evidence.approvedUnchanged > evidence.confirmed) refusals.push("evidence_inconsistent");
  if (to === "confirm") {
    const r = OPS_PROMOTION_RULES.watchToConfirm;
    if (evidence.reviewed < r.minReviewed) refusals.push("too_few_reviewed");
    if (evidence.reviewed === 0 || evidence.real / evidence.reviewed < r.minRealRate) refusals.push("real_rate_below_threshold");
    if (evidence.reviewedDays < r.minSpanDays) refusals.push("span_too_short");
  }
  if (to === "act") {
    const r = OPS_PROMOTION_RULES.confirmToAct;
    if (evidence.confirmed < r.minConfirmed) refusals.push("too_few_confirmed");
    if (evidence.confirmed === 0 || evidence.approvedUnchanged / evidence.confirmed < r.minUnchangedRate) refusals.push("unchanged_rate_below_threshold");
    if (evidence.confirmedDays < r.minSpanDays) refusals.push("span_too_short");
  }
  if (to === "confirm" || to === "act") {
    // Both rungs: zero harmful (Q-ORC6; §8.3b's first-promotion gate 3 says it for watch → confirm too), and
    // every send checked. In Watch nothing is sent, so both are 0 there unless a reviewer flagged a send
    // made before a demotion back to Watch.
    const maxHarmful = to === "confirm" ? OPS_PROMOTION_RULES.watchToConfirm.maxHarmful : OPS_PROMOTION_RULES.confirmToAct.maxHarmful;
    if (evidence.harmful > maxHarmful) refusals.push("harmful_sends");
    if (evidence.harmUnchecked > 0) refusals.push("harm_unchecked");
  }
  return refusals.length ? { allowed: false, refusals } : { allowed: true };
}

/**
 * The lower end of the Wilson score 95% interval for `successes` of `n` (D-ORC32) — what the promotion screen
 * shows beside each rate, so a small sample's uncertainty is on the screen: 95 of 100 is "at least ~0.888".
 * Null for n = 0 (no rate, so no bound). z = 1.96 (two-sided 95%).
 */
export function wilsonLowerBound(successes: number, n: number, z = 1.959964): number | null {
  if (n <= 0) return null;
  const p = Math.min(Math.max(successes / n, 0), 1);
  const z2 = z * z;
  const centre = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return Math.max(0, (centre - margin) / (1 + z2 / n));
}

/**
 * The highest mode any of a playbook's actions allows — the `ceiling` argument above.
 *
 * The HIGHEST, not the lowest: a fuel-exception playbook that messages a driver (`reversible`) and proposes
 * a card hold (`money`) may be promoted to `act`, because `effectiveMode` caps the card hold at `confirm`
 * per action anyway. Taking the lowest would keep the message in `confirm` for ever because of an action
 * it never calls on that run. A playbook with no actions can only observe, so its ceiling is `watch`.
 */
export function playbookCeiling(actionRisks: readonly ActionRisk[]): OpsMode {
  if (actionRisks.length === 0) return "watch";
  return actionRisks.some((r) => modeCeilingForRisk(r) === "act") ? "act" : "confirm";
}

/** The policy principal a playbook acts as (AI-NATIVE §10) — never a user's rights. */
export const policyPrincipal = (playbookKey: string): `policy:${string}` => `policy:${playbookKey}`;
