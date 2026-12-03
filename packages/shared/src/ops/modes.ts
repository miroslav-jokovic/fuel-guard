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
 *   4. the pilot list → when it is non-empty, a vehicle outside it is at most `watch`. An EMPTY pilot list
 *      means the setting applies fleet-wide (lane K decision, `orchestrator-log/2026-12-02-ORC-K0.md`) —
 *      the owner narrows by adding vehicles, rather than having to list the whole fleet to widen;
 *   5. the action's risk ceiling → `money`/`irreversible` never above `confirm` (D-ORC13).
 *
 * `vehicleId` null (an org-level subject — a connector, a card) skips 3 and 4: pilot and holdout are lists of
 * vehicles, and treating "no vehicle" as "not in the pilot" would silently keep every non-vehicle playbook
 * in `watch` forever.
 */
export interface ModeInputs {
  globalDisabled: boolean;
  orgMode: OpsMode;
  pilotVehicleIds: readonly string[];
  holdoutVehicleIds: readonly string[];
  vehicleId: string | null;
  actionRisk: ActionRisk;
}

export function effectiveMode(i: ModeInputs): OpsMode {
  if (i.globalDisabled) return "off";
  let mode = i.orgMode;
  if (i.vehicleId !== null) {
    if (i.holdoutVehicleIds.includes(i.vehicleId)) mode = lower(mode, "watch");
    else if (i.pilotVehicleIds.length > 0 && !i.pilotVehicleIds.includes(i.vehicleId)) mode = lower(mode, "watch");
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
 * The evidence a promotion needs (Q-ORC6, ruled "as D-ORC11"). Our numbers — no authoritative industry
 * threshold exists (plan §3) — and changing them is a ruling, not a tweak.
 */
export const OPS_PROMOTION_RULES = {
  /** ≥ 100 decisions reviewed, ≥ 95% "the problem was real". */
  watchToConfirm: { minReviewed: 100, minRealRate: 0.95 },
  /** ≥ 100 confirmed actions, ≥ 98% approved unchanged, and zero harmful sends. */
  confirmToAct: { minConfirmed: 100, minUnchangedRate: 0.98, maxHarmful: 0 },
} as const;

/** What D-ORC26's playbook health measures, as the promotion screen shows it. */
export const opsPromotionEvidenceSchema = z.object({
  /** `watch` decisions a person reviewed. */
  reviewed: z.number().int().nonnegative(),
  /** Of those, how many the reviewer said were a real problem. */
  real: z.number().int().nonnegative(),
  /** `confirm` actions a person decided on. */
  confirmed: z.number().int().nonnegative(),
  /** Of those, approved exactly as prepared. */
  approvedUnchanged: z.number().int().nonnegative(),
  /** Actions that reached a person and should not have. One is enough to refuse `act`. */
  harmful: z.number().int().nonnegative(),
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
  | "harmful_sends"
  | "evidence_inconsistent"
  | "evidence_not_recorded";

export type OpsEvidenceField = keyof OpsPromotionEvidence;

/**
 * The evidence each promotion reads (D-ORC11). A field the schema has no record of yet is passed to
 * `promotionVerdict` as UNRECORDED, and a promotion that needs it is refused `evidence_not_recorded` — never
 * counted as zero. Zero would be a lie both ways: zero reviews refuses honestly, but zero HARMFUL sends would
 * pass a check nothing measured (ORC-K4b; orchestrator-log/2026-12-03-ORC-K4b.md names what is missing).
 */
export const OPS_PROMOTION_NEEDS: Readonly<Record<"confirm" | "act", readonly OpsEvidenceField[]>> = {
  confirm: ["reviewed", "real"],
  act: ["confirmed", "approvedUnchanged", "harmful"],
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
 * - `ceiling` is the highest risk ceiling among the playbook's actions (`modeCeilingForRisk`); promoting
 *   above it would record a mode `effectiveMode` will never honour, which is a lie on the settings page.
 * - `unrecorded` names evidence nothing in the schema records yet (`OPS_PROMOTION_NEEDS`, ORC-K4b).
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
  }
  if (to === "act") {
    const r = OPS_PROMOTION_RULES.confirmToAct;
    if (evidence.confirmed < r.minConfirmed) refusals.push("too_few_confirmed");
    if (evidence.confirmed === 0 || evidence.approvedUnchanged / evidence.confirmed < r.minUnchangedRate) refusals.push("unchanged_rate_below_threshold");
    if (evidence.harmful > r.maxHarmful) refusals.push("harmful_sends");
  }
  return refusals.length ? { allowed: false, refusals } : { allowed: true };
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
