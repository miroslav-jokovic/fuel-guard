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
 * in `watch` forever. EXCEPT a driver-facing action (`driverFacing`): with no vehicle it is at most `watch`
 * (D-RW65, REPAIR-WORKER-PLAN §4e; lane R's audit R#1 — a trailer case texting the hauling truck's driver at the
 * org's full mode, outside the pilot, was the fail-open this closes).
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
  /**
   * The action reaches a driver (it names one). With no vehicle to read the pilot and holdout lists for, such an
   * action is at most `watch` (D-RW65): the lists are lists of vehicles, and a driver-facing action outside them
   * must fail closed. Absent = false, so org-level actions (a connector, a card, a FleetPal write) are unchanged.
   */
  driverFacing?: boolean;
}

export function effectiveMode(i: ModeInputs): OpsMode {
  if (i.globalDisabled) return "off";
  let mode = i.orgMode;
  if (i.vehicleId !== null) {
    if (i.holdoutVehicleIds.includes(i.vehicleId)) mode = lower(mode, "watch");
    else if (!i.pilotAll && !i.pilotVehicleIds.includes(i.vehicleId)) mode = lower(mode, "watch");
  } else if (i.driverFacing) mode = lower(mode, "watch");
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

// ─── The switch (D-ORC50) ──────────────────────────────────────────────────────────────────────

/**
 * A worker's switch, per worker per org: `off · shadow · on` (D-ORC50, superseding D-ORC11's confirm/act rungs and
 * D-ORC31–D-ORC34's evidence ladder). Stored in the existing modes — `shadow` is `watch`, `on` is `act` — so the
 * runner, the cap and the kill switches read exactly what they read before. `confirm` is no longer a position: it is
 * what an action's risk class asks (D-ORC49), and `effectiveMode` still caps a `money`/`irreversible` action there.
 *
 * No evidence threshold is computed anywhere: the evidence for turning a worker on is D-ORC59's replay and Shadow
 * report, read by the owner. What guards the raise is who may make it (the admin, `ops.playbooks`), a fresh sign-in,
 * and the audit row 0714 writes for every mode change — the route's, `modules/ops/routes.ts`.
 */
export const OPS_SWITCH_POSITIONS = ["off", "shadow", "on"] as const;
export type OpsSwitchPosition = (typeof OPS_SWITCH_POSITIONS)[number];
export const OPS_SWITCH_MODE: Readonly<Record<OpsSwitchPosition, OpsMode>> = { off: "off", shadow: "watch", on: "act" };

/**
 * D-ORC59 (2): a worker stays in Shadow on production for at least this many carrier days before it may be switched
 * on, counted from the release that carries W1 (D-ORC111). What counts as one is `readShadowDays` (ops/shadowDays.ts).
 */
export const OPS_SHADOW_DAYS_NEEDED = 3;

/** The switch position a stored mode reads as; null for `confirm`, a v1 rung no position names (D-ORC63 keeps it). */
export function switchPosition(mode: OpsMode): OpsSwitchPosition | null {
  return OPS_SWITCH_POSITIONS.find((p) => OPS_SWITCH_MODE[p] === mode) ?? null;
}

/** A mode change is a raise when it widens what automation may do; a raise needs a fresh sign-in, a lowering nothing. */
export const isModeRaise = (from: OpsMode, to: OpsMode): boolean => OPS_MODE_RANK[to] > OPS_MODE_RANK[from];

/**
 * The highest mode any of a playbook's actions allows (shown on the settings page as its ceiling).
 *
 * The HIGHEST, not the lowest: a fuel-exception playbook that messages a driver (`reversible`) and proposes
 * a card hold (`money`) may be switched on (`act`), because `effectiveMode` caps the card hold at `confirm`
 * per action anyway. Taking the lowest would keep the message in `confirm` for ever because of an action
 * it never calls on that run. A playbook with no actions can only observe, so its ceiling is `watch`.
 */
export function playbookCeiling(actionRisks: readonly ActionRisk[]): OpsMode {
  if (actionRisks.length === 0) return "watch";
  return actionRisks.some((r) => modeCeilingForRisk(r) === "act") ? "act" : "confirm";
}

/** The policy principal a playbook acts as (AI-NATIVE §10) — never a user's rights. */
export const policyPrincipal = (playbookKey: string): `policy:${string}` => `policy:${playbookKey}`;
