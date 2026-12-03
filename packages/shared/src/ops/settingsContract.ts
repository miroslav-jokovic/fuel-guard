import { z } from "zod";
import { USER_ROLES } from "../constants.js";
import { APP_SECTIONS } from "../auth.js";
import { FOLLOW_UP_CATEGORIES } from "../followUpRules.js";
import { recordId } from "../recordId.js";
import { OPS_RUN_STATES } from "./runState.js";
import { OPS_ACTION_STATUSES } from "./actionState.js";
import { opsModeSchema, opsPromotionEvidenceSchema, type OpsEvidenceField } from "./modes.js";

/**
 * The wire contract of the orchestrator's settings, promotion and confirmation API (OPERATIONS-ORCHESTRATOR-PLAN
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
 * `escalationMinutes` back to the declaration. `mode` here may only go DOWN — lowering a mode is the kill
 * switch and asks for nothing (D-ORC11); going up is `POST …/promote`, with its evidence.
 */
export const opsSettingsPatchSchema = z
  .object({
    mode: opsModeSchema.optional(),
    pilotVehicleIds: z.array(recordId()).max(500).optional(),
    holdoutVehicleIds: z.array(recordId()).max(500).optional(),
    limits: opsLimitsSchema.nullable().optional(),
    escalationMinutes: z.array(z.number().int().min(1).max(100_000)).max(20).nullable().optional(),
    /**
     * D-ORC34, Q-ORC15 (ORC-K6): the explicit fleet-wide act — every truck in the run's mode, not only the pilot
     * list. Only on a playbook in confirm or act (0703 `ops_save_settings` refuses it otherwise, and clears it
     * when the mode falls below confirm). Turning it ON widens what automation may do as much as a promotion
     * does, so the route asks for the same fresh sign-in; turning it off is a kill switch and asks for nothing.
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

/**
 * Counsel's review of driver messages (Q-ORC4, D-ORC34): a promotion to `act` of a playbook with a driver-facing
 * action carries its reference and date, and 0703 `ops_save_settings` refuses one without it. The owner
 * commissions the review; the system records that it was cited, by whom and when, on the promotion row.
 */
export const opsCounselAttestationSchema = z
  .object({
    reference: z.string().trim().min(3).max(200),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A date as YYYY-MM-DD"),
  })
  .strict();
export type OpsCounselAttestation = z.infer<typeof opsCounselAttestationSchema>;

/** `POST /api/ops/playbooks/:key/promote` — one rung up from `from`, only with evidence (D-ORC11, D-ORC34). */
export const opsPromoteRequestSchema = z
  .object({ from: opsModeSchema, note: z.string().trim().max(1000).optional(), attestation: opsCounselAttestationSchema.optional() })
  .strict();
export type OpsPromoteRequest = z.infer<typeof opsPromoteRequestSchema>;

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

const EVIDENCE_FIELDS = [
  "reviewed", "real", "reviewedDays", "confirmed", "approvedUnchanged", "confirmedDays", "harmful", "harmUnchecked",
] as const satisfies readonly OpsEvidenceField[];

/** What a promotion would read now (D-ORC26, D-ORC32), and what nothing records yet (`OPS_PROMOTION_NEEDS`). */
export const opsEvidenceViewSchema = z.object({
  counts: opsPromotionEvidenceSchema,
  /** Fields the schema has no record of. They are 0 in `counts` and refuse any promotion that needs them. */
  unrecorded: z.array(z.enum(EVIDENCE_FIELDS)),
  /** Counted from when the playbook entered its current mode; null when it has always been in it. */
  since: z.string().nullable(),
  /** The playbook versions counted (D-ORC32): the current one, from `evidenceCarriesFrom` when it declares one. */
  versions: z.object({ from: z.number().int().positive(), to: z.number().int().positive() }),
  /** The Wilson 95% lower bound beside each rate (`wilsonLowerBound`); null with nothing counted. */
  lowerBound: z.object({ real: z.number().nullable(), approvedUnchanged: z.number().nullable() }),
  /** Prepared actions nobody decided before their run ended: reported, never counted (D-ORC32). */
  expired: z.number().int().nonnegative(),
});
export type OpsEvidenceView = z.infer<typeof opsEvidenceViewSchema>;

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
  evidence: opsEvidenceViewSchema,
  /** The next rung up from the saved mode and whether it may be taken now; null at the top. */
  promotion: z
    .object({
      to: opsModeSchema,
      allowed: z.boolean(),
      /** Evidence refusals (`promotionVerdict`) and the list preconditions (D-ORC34: `pilot_empty`, `holdout_empty`). */
      refusals: z.array(z.string()),
      /** The request must cite counsel's review (D-ORC34): `act` of a playbook with a driver-facing action. */
      needsAttestation: z.boolean(),
      /** Every promotion needs a fresh sign-in (D-ORC34); the API answers `step_up_required` without one. */
      needsFreshSignIn: z.literal(true),
    })
    .nullable(),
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
