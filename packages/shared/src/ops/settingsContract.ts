import { z } from "zod";
import { USER_ROLES } from "../constants.js";
import { APP_SECTIONS } from "../auth.js";
import { FOLLOW_UP_CATEGORIES } from "../followUpRules.js";
import { recordId } from "../recordId.js";
import { OPS_RUN_STATES } from "./runState.js";
import { OPS_ACTION_STATUSES } from "./actionState.js";
import { opsModeSchema, OPS_SWITCH_POSITIONS } from "./modes.js";

/**
 * The wire contract of the orchestrator's settings, switch and confirmation API (OPERATIONS-ORCHESTRATOR-PLAN
 * ORC-K4b; D-ORC11, D-ORC28, Q-ORC6, Q-ORC7). The API is lane K's; the screen at `/settings/operations` is
 * lane R's and parses these, so neither restates the other's shape (D-ARC2).
 *
 * Who may call what is the API's: the settings routes are the admin's alone (`ops.playbooks` in
 * ADMIN_ONLY_CAPABILITIES — Q-ORC7 "settings admin only"); confirming a held action needs `manage` on the
 * section of the desk that lists its case (Q-ORC23, `canDecideHeldAction` in deciders.ts), because the person
 * who knows whether the driver should get the message is the one who works that case, not whoever administers
 * the account — and not whoever holds the capability's own section without ever seeing the case.
 */

const posInt = z.number().int().min(1).max(100_000);

/** The owner's limit overrides (D-ORC11); a key left out keeps the playbook's declared limit. */
export const opsLimitsSchema = z.object({ perDriverPerDay: posInt.optional(), perOrgPerDay: posInt.optional() }).strict();

/**
 * `PUT /api/ops/playbooks/:key/settings`. A key left out is unchanged; `null` clears `limits` or
 * `escalationMinutes` back to the declaration. `mode` is the worker's switch (D-ORC50): lowering it is the kill
 * switch and asks for nothing; raising it (to `watch` = Shadow, or `act` = On) asks for a fresh sign-in and is
 * audited. `confirm` is refused as a raise: it is an action's risk class now, not a position.
 */
export const opsSettingsPatchSchema = z
  .object({
    mode: opsModeSchema.optional(),
    pilotVehicleIds: z.array(recordId()).max(500).optional(),
    holdoutVehicleIds: z.array(recordId()).max(500).optional(),
    limits: opsLimitsSchema.nullable().optional(),
    escalationMinutes: z.array(z.number().int().min(1).max(100_000)).max(20).nullable().optional(),
    /**
     * D-ORC64: which trucks the worker covers — every truck, not only the pilot list. Its own setting since 0714,
     * kept across switch changes. Turning it ON widens what automation may do as much as switching a worker on,
     * so the route asks for the same fresh sign-in; turning it off is a kill switch and asks for nothing.
     */
    pilotAll: z.boolean().optional(),
    /** The mode the owner saw. Required with `mode`, so two people changing it at once cannot both win. */
    from: opsModeSchema.optional(),
    note: z.string().trim().max(1000).optional(),
  })
  .strict()
  .refine((p) => Object.keys(p).some((k) => k !== "from" && k !== "note"), { message: "Nothing to change" })
  .refine((p) => p.mode === undefined || p.from !== undefined, { message: "Say which mode you are changing from" });
export type OpsSettingsPatch = z.infer<typeof opsSettingsPatchSchema>;

/** `PUT /api/ops/cap` — the org's cap over every playbook (0691 row `*`); it only ever lowers. */
export const opsCapRequestSchema = z.object({ mode: opsModeSchema, from: opsModeSchema, note: z.string().trim().max(1000).optional() }).strict();
export type OpsCapRequest = z.infer<typeof opsCapRequestSchema>;

/** `POST /api/ops/actions/:id/confirm` and `…/reject`. */
export const opsActionDecisionRequestSchema = z.object({ note: z.string().trim().max(1000).optional() }).strict();
export type OpsActionDecisionRequest = z.infer<typeof opsActionDecisionRequestSchema>;

export const opsActionDecisionResultSchema = z.object({
  actionStatus: z.enum(OPS_ACTION_STATUSES),
  runState: z.enum(OPS_RUN_STATES),
  /** Approvals recorded so far, and how many the action's contract needs (two for `second_approver`). */
  approvals: z.number().int().nonnegative(),
  approvalsNeeded: z.number().int().min(1).max(2),
});
export type OpsActionDecisionResult = z.infer<typeof opsActionDecisionResultSchema>;

const rungSchema = z.object({ afterMin: z.number().int().min(1), toRole: z.enum(USER_ROLES) });

/** `GET /api/ops/playbooks/:key/settings`. */
export const opsPlaybookSettingsViewSchema = z.object({
  playbook: z.object({
    key: z.string(),
    version: z.number().int().positive(),
    actions: z.array(z.string()),
    /** The highest mode any of its actions allows (`playbookCeiling`). */
    ceiling: opsModeSchema,
    declared: z.object({ limits: z.object({ perDriverPerDay: posInt, perOrgPerDay: posInt }), escalation: z.array(rungSchema) }),
  }),
  settings: z.object({
    /** The org's row; `watch` with `saved: false` when the owner never changed anything (D-ORC11). */
    mode: opsModeSchema,
    saved: z.boolean(),
    pilotVehicleIds: z.array(z.string()),
    holdoutVehicleIds: z.array(z.string()),
    /** The fleet-wide act (D-ORC34, Q-ORC15): every truck runs in the mode, not only the pilot list. */
    pilotAll: z.boolean(),
    limits: opsLimitsSchema.nullable(),
    escalationMinutes: z.array(z.number().int()).nullable(),
    updatedAt: z.string().nullable(),
  }),
  /** The org's cap over every playbook (row `*`); null = no cap. */
  orgCap: opsModeSchema.nullable(),
  /** The platform-wide `ops.disabled` (0700). Read-only here: a console act, never an org's. */
  global: z.object({ disabled: z.boolean(), reason: z.string().nullable() }),
  effective: z.object({
    /** The row under the cap (`orgPlaybookMode`), before the global switch, pilot, holdout and risk ceiling. */
    mode: opsModeSchema,
    limits: z.object({ perDriverPerDay: posInt, perOrgPerDay: posInt }),
    escalation: z.object({ rungs: z.array(rungSchema), source: z.enum(["owner", "declared"]), ignored: z.enum(["rung_count", "not_whole_minutes", "not_rising"]).nullable() }),
  }),
  /**
   * The saved mode as the switch reads it (D-ORC50); null for a v1 `confirm` row, which the page shows as a mode
   * with no position — lowering it is still one click. Raising asks for a fresh sign-in (the API answers
   * `step_up_required` without one).
   */
  switch: z.object({ position: z.enum(OPS_SWITCH_POSITIONS).nullable(), raiseNeedsFreshSignIn: z.literal(true) }),
  /**
   * The AI budget used today, on the carrier's day (Q-ORC36's "budget used today", ORC-R5b): this playbook's model
   * turns, every worker's together, and the one daily ceiling they share (D-ORC53, `OPS_AI_DAILY_BUDGET_MICRO_USD`) —
   * the sums the turn's own budget check reads (`turnCostSince`), so the row and the refusal cannot disagree. Null
   * from an API older than this field.
   */
  aiToday: z
    .object({ playbookMicroUsd: z.number().nonnegative(), orgMicroUsd: z.number().nonnegative(), ceilingMicroUsd: z.number().nonnegative() })
    .nullable()
    .default(null),
  /**
   * D-ORC58's six figures for the seven carrier days ending today (today so far), read by `readWorkerWeeks` — the one
   * reader the briefing email's Automations block reads too (ORC-R5), so a row and the email count alike. Null from an
   * API older than this field.
   */
  week: z
    .object({
      from: z.string(),
      to: z.string(),
      closedAlone: z.number().int().nonnegative(),
      closedLegit: z.number().int().nonnegative(),
      escalated: z.number().int().nonnegative(),
      reopened: z.number().int().nonnegative(),
      fallbackTurns: z.number().int().nonnegative(),
      aiCostMicroUsd: z.number().nonnegative(),
    })
    .nullable()
    .default(null),
  /**
   * ORC-I2 (D-ORC59 (2), D-ORC111): finished carrier days in Shadow on production since the release that put the worker
   * in Shadow (`since`, its carrier day; null = no release named, then `counted` is 0), by `readShadowDays` — the
   * weekly briefing's reader — against the `needed` before it may be switched On. Null from an API older than this.
   * `wrongFactOn` (D-ORC118): the latest carrier day since that release with a wrong-fact case — then `counted` is 0
   * until the release that fixes it is declared; null when there is none.
   */
  shadowDays: z
    .object({ counted: z.number().int().nonnegative(), since: z.string().nullable(), needed: z.number().int().positive(), wrongFactOn: z.string().nullable().default(null) })
    .nullable()
    .default(null),
});
export type OpsPlaybookSettingsView = z.infer<typeof opsPlaybookSettingsViewSchema>;

/**
 * `GET /api/ops/playbooks` (ORC-K6, asked for by ORC-R2b): the playbooks the runner loads, each with what the
 * screens need to list it and what this caller may do with it. Derived from the one list `opsPlaybooks(env)`
 * builds, so the web never restates which playbooks exist (D-ARC2): a hard-coded list there was refused.
 */
export const opsPlaybookListItemSchema = z.object({
  key: z.string(),
  version: z.number().int().positive(),
  /** The playbook's name in words, from its declaration (`PlaybookContract.label`). */
  label: z.string(),
  caseCategory: z.enum(FOLLOW_UP_CATEGORIES),
  /** The section whose managers review its decisions and work its cases (`opsReviewSection`, D-ORC31, D-ORC41). */
  reviewSection: z.enum(APP_SECTIONS),
  /**
   * The org's effective mode: its row under the cap (`orgPlaybookMode`), `watch` when the owner never saved one
   * (D-ORC11) — the settings view's `effective.mode`, before the global switch, pilot, holdout and risk ceiling.
   */
  effectiveMode: opsModeSchema,
  /** The caller may open its settings (`ops.playbooks`, the admin's alone — Q-ORC7). */
  canConfigure: z.boolean(),
  /** The caller manages `reviewSection`, so may open its review sample (D-ORC31). */
  canReview: z.boolean(),
});
export type OpsPlaybookListItem = z.infer<typeof opsPlaybookListItemSchema>;

export const opsPlaybookListSchema = z.object({ playbooks: z.array(opsPlaybookListItemSchema) });
export type OpsPlaybookList = z.infer<typeof opsPlaybookListSchema>;
