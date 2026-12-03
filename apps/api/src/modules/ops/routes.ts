import { Router, type Request, type Response } from "express";
import {
  ACTION_REGISTRY,
  OPS_MODES,
  OPS_MODE_RANK,
  actionReachesDriver,
  callerCanManage,
  canDecideHeldAction,
  effectiveEscalation,
  escalationMinutesProblem,
  evidenceVersions,
  heldActionSection,
  isAdmin,
  isNarrowedToken,
  isRecordId,
  opsActionDecisionRequestSchema,
  opsCapRequestSchema,
  opsPromoteRequestSchema,
  opsReviewSection,
  opsSettingsPatchSchema,
  orgPlaybookMode,
  playbookCeiling,
  promotionVerdict,
  type OpsActionDecisionResult,
  type OpsMode,
  type OpsPlaybookList,
  type OpsPlaybookSettingsView,
} from "@silvicom/shared";
import { requireAdminOnly, requireAuth, requireOrg } from "../../middleware/auth.js";
import { DEFAULT_STEP_UP_MAX_AGE_SEC, hasFreshAuth, requireFreshAuth, stepUpRequired } from "../../middleware/requireFreshAuth.js";
import { apiError, asyncHandler, validateBody } from "../../lib/http.js";
import { getSupabaseAdmin } from "../../lib/supabaseAdmin.js";
import { getAppLocals } from "../../lib/appLocals.js";
import { writeAudit, type AuditEntry } from "../../lib/audit.js";
import type { AnyPlaybookRuntime } from "./runtime.js";
import { mountReviewRoutes } from "./reviewRoutes.js";
import { decideAction, OpsWriteRefused, readActionForDecision, readGlobalSwitch, readOrgModes, readPlaybookSettings, readPromotionEvidence, saveSettings } from "./settingsStore.js";

/**
 * `/api/ops` — the orchestrator's settings, promotion and confirmation API (OPERATIONS-ORCHESTRATOR-PLAN
 * ORC-K4b; D-ORC11, D-ORC28, Q-ORC6, Q-ORC7). API only: the screen is lane R's (`/settings/operations`).
 *
 *  · `GET  /playbooks` — every playbook the runner loads: its name, review section, the org's effective mode, and
 *    whether this caller may configure it (`ops.playbooks`) or review it (manages that section). Open to the org.
 *  · `GET  /playbooks/:key/settings` — mode, pilot, holdout, limits, escalation minutes, the org cap, the
 *    global switch (read-only), and the promotion evidence with the next rung's verdict.
 *  · `PUT  /playbooks/:key/settings` — pilot, holdout, limits, minutes, and a mode that goes DOWN.
 *  · `POST /playbooks/:key/promote` — one rung up, only when `promotionVerdict` allows it on the evidence,
 *    with a fresh sign-in, a pilot and a holdout, and counsel's attestation for a driver-facing `act` (D-ORC34).
 *  · `PUT  /cap` — the org's cap over every playbook (row `*`).
 *    These four are the admin's alone (`ops.playbooks`, Q-ORC7). Every change is audited, and a mode change
 *    also writes its `ops_promotions` row in the same transaction (0701).
 *  · `POST /actions/:id/confirm` and `…/reject` — a person decides an action a run prepared in `confirm`.
 *    Gated in the handler by Q-ORC23's `canDecideHeldAction`: the managers of the section whose desk lists the
 *    run's case, plus admins, never the action's preparer. The section is a fact of the row's playbook, so no
 *    static gate can express it (routeLedger.ts OPEN_ROUTES). Settings, promotion and the cap stay the
 *    admin's: confirming one message is operations, changing how far a check may act is policy.
 *  · `GET /reviews/sample` and `POST /reviews` — the review ledger (ORC-K5, D-ORC31), reviewRoutes.ts.
 *
 * The playbooks are the ones the runner loads, handed in by `orchestration/opsRegistry.ts` — the one list,
 * so a playbook has settings exactly when it has runs, and this module imports no playbook (D-ORC1).
 */

/** A playbook's declaration in a list: its facts type erased, as `AnyPlaybookRuntime` erases it (runtime.ts). */
type AnyContract = AnyPlaybookRuntime["contract"];
export interface OpsRouterDeps {
  contracts(): readonly AnyContract[];
  /** The carrier's zone: the evidence's calendar span and the review day are the carrier's days (D-ORC32). */
  timezone(orgId: string): Promise<string>;
}

const nextRung = (mode: OpsMode): OpsMode | null => OPS_MODES[OPS_MODE_RANK[mode] + 1] ?? null;
const ceilingOf = (c: AnyContract): OpsMode => playbookCeiling(c.actions.flatMap((k) => (ACTION_REGISTRY[k] ? [ACTION_REGISTRY[k]!.risk] : [])));
/**
 * Whether any of the playbook's actions reaches a driver (D-ORC34: counsel reviews driver messages before
 * `act`), read off each action's declared target. An action missing from the registry counts as reaching one:
 * what nobody can read is never assumed harmless, and 0703 fails closed the same way.
 */
const reachesDriver = (c: AnyContract): boolean => c.actions.some((k) => !ACTION_REGISTRY[k] || actionReachesDriver(ACTION_REGISTRY[k]!));

async function audited(admin: ReturnType<typeof getSupabaseAdmin>, entry: AuditEntry): Promise<void> {
  // A change to how far automation may go must never be unattributable; a failed audit write is shouted about.
  if (!(await writeAudit(admin, entry))) console.error("[ops] settings change recorded WITHOUT an audit row", { orgId: entry.orgId, action: entry.action, meta: entry.meta });
}

function refused(res: Response, e: unknown): boolean {
  if (!(e instanceof OpsWriteRefused)) return false;
  const [status, code] = e.code === "OP002" ? [409, "conflict"] : e.code === "P0002" ? [404, "not_found"] : e.code === "42501" ? [403, "forbidden"] : [400, "invalid_request"];
  res.status(status).json(apiError(code, e.message));
  return true;
}

/**
 * What a plain settings save tells 0707 `ops_save_settings`. D-ORC34's lists hold above Watch, not only on leaving
 * it (engine audit 2026-12-03, defect 5), so an edit to a list says whether this playbook is about vehicles at all —
 * derived from its declaration, exactly as the promotion passes it — and 0707 holds a vehicle playbook's lists to
 * the rule and leaves the rest alone. A lowering carries an empty record; any other change carries nothing.
 */
function settingsEvidence(c: AnyContract, patch: { mode?: unknown; pilotVehicleIds?: unknown; holdoutVehicleIds?: unknown }): Record<string, unknown> | null {
  if (patch.pilotVehicleIds !== undefined || patch.holdoutVehicleIds !== undefined) return { vehicleSubjects: c.vehicleSubjects !== false };
  return patch.mode ? {} : null;
}

async function buildView(admin: ReturnType<typeof getSupabaseAdmin>, orgId: string, c: AnyContract, timezone: string): Promise<OpsPlaybookSettingsView> {
  const [{ own, cap }, global] = await Promise.all([readPlaybookSettings(admin, orgId, c.key), readGlobalSwitch(admin)]);
  const mode = own?.mode ?? "watch";
  const evidence = await readPromotionEvidence(admin, orgId, { key: c.key, versions: evidenceVersions(c) }, mode, timezone);
  const ceiling = ceilingOf(c);
  const to = nextRung(mode);
  const verdict = to ? promotionVerdict(mode, to, evidence.counts, ceiling, evidence.unrecorded) : null;
  // D-ORC34's list preconditions, shown with the evidence so the screen says why before the owner asks; 0703
  // `ops_save_settings` refuses the same promotion on its own, so this is the explanation, not the guard.
  const leavesWatch = to !== null && OPS_MODE_RANK[mode] <= OPS_MODE_RANK.watch && OPS_MODE_RANK[to] > OPS_MODE_RANK.watch;
  const lists = leavesWatch && c.vehicleSubjects !== false
    ? [...((own?.pilotVehicleIds ?? []).length === 0 ? ["pilot_empty"] : []), ...((own?.holdoutVehicleIds ?? []).length === 0 ? ["holdout_empty"] : [])]
    : [];
  const refusals = [...(verdict && !verdict.allowed ? verdict.refusals : []), ...lists];
  return {
    playbook: { key: c.key, version: c.version, actions: [...c.actions], ceiling, declared: { limits: { ...c.limits }, escalation: c.escalation.map((r) => ({ ...r })) } },
    settings: {
      mode,
      saved: own !== null,
      pilotVehicleIds: own?.pilotVehicleIds ?? [],
      holdoutVehicleIds: own?.holdoutVehicleIds ?? [],
      pilotAll: own?.pilotAll ?? false,
      limits: own?.limits ?? null,
      escalationMinutes: own?.escalationMinutes ?? null,
      updatedAt: own?.updatedAt ?? null,
    },
    orgCap: cap,
    global,
    effective: {
      mode: orgPlaybookMode(own?.mode ?? null, cap),
      limits: { ...c.limits, ...(own?.limits ?? {}) },
      escalation: effectiveEscalation(c.escalation, own?.escalationMinutes ?? null),
    },
    evidence,
    promotion: to && verdict
      ? { to, allowed: refusals.length === 0, refusals, needsAttestation: to === "act" && reachesDriver(c), needsFreshSignIn: true }
      : null,
  };
}

/**
 * `GET /playbooks` — the playbooks the runner loads, for every screen that lists them (ORC-K6, asked for by
 * ORC-R2b). Open to any member of the org: each row says what THIS caller may do with it, so the list itself
 * grants nothing — the settings and review routes keep their own gates (routeLedger.ts OPEN_ROUTES).
 */
function mountPlaybookList(router: Router, deps: OpsRouterDeps, admin: (req: Request) => ReturnType<typeof getSupabaseAdmin>): void {
  router.get(
    "/playbooks",
    asyncHandler(async (req, res) => {
      const { role, sections, orgId } = req.auth!;
      const modes = await readOrgModes(admin(req), orgId!);
      // `requireAdminOnly`'s own rule (middleware/auth.ts), from the same two shared predicates: the admin role,
      // on a session or a full-access token.
      const canConfigure = isAdmin(role ?? null) && !isNarrowedToken(sections ?? null);
      const body: OpsPlaybookList = {
        playbooks: deps.contracts().map((c) => {
          const reviewSection = opsReviewSection(c.caseCategory);
          return {
            key: c.key,
            version: c.version,
            label: c.label,
            caseCategory: c.caseCategory,
            reviewSection,
            effectiveMode: orgPlaybookMode(modes.get(c.key) ?? null, modes.get("*") ?? null),
            canConfigure,
            canReview: callerCanManage(role ?? null, reviewSection, sections ?? null),
          };
        }),
      };
      res.json(body);
    }),
  );
}

/**
 * `POST /actions/:id/confirm|reject` — a person decides a held action (ORC-K4b), gated by Q-ORC23's
 * `canDecideHeldAction`: the managers of the desk that lists the run's case, plus admins, never its preparer.
 */
function mountActionDecisions(router: Router, deps: OpsRouterDeps, admin: (req: Request) => ReturnType<typeof getSupabaseAdmin>): void {
  for (const decision of ["confirm", "reject"] as const) {
    router.post(
      `/actions/:id/${decision}`,
      validateBody(opsActionDecisionRequestSchema),
      asyncHandler(async (req, res) => {
        const id = String(req.params.id);
        const orgId = req.auth!.orgId!;
        const db = admin(req);
        const action = isRecordId(id) ? await readActionForDecision(db, orgId, id) : null;
        if (!action) {
          res.status(404).json(apiError("not_found", "No such action"));
          return;
        }
        const ac = ACTION_REGISTRY[action.capability];
        if (!ac) {
          res.status(409).json(apiError("conflict", `"${action.capability}" is not in the capability registry, so nobody can be named to decide it.`));
          return;
        }
        // Q-ORC23: the managers of the desk that lists the case decide it, plus admins — the playbook's case
        // category, through the one shared rule the desk's buttons ask (`canDecideHeldAction`).
        const pb = deps.contracts().find((c) => c.key === action.playbookKey);
        if (!pb) {
          res.status(409).json(apiError("conflict", "This action's automatic check is not loaded, so nobody can be named to decide it."));
          return;
        }
        const { role, sections, userId } = req.auth!;
        if (!canDecideHeldAction({ role: role ?? null, sections: sections ?? null, userId }, { caseCategory: pb.caseCategory, principal: action.principal })) {
          res.status(403).json(apiError("forbidden", "Only the people who manage the desk that lists this case decide it, and never the person who prepared it."));
          return;
        }
        const { note } = opsActionDecisionRequestSchema.parse(req.body);
        const approvalsNeeded = ac.approval === "second_approver" ? 2 : 1;
        try {
          const out = await decideAction(db, { orgId, actionId: id, userId: req.auth!.userId, decision, approvalsNeeded, note: note ?? null });
          await audited(db, {
            orgId,
            actorId: req.auth!.userId,
            action: `ops.action.${decision}`,
            entity: "ops_action",
            entityId: id,
            meta: { capability: action.capability, playbook: pb.key, section: heldActionSection(pb.caseCategory), approvals: out.approvals, approvalsNeeded, runState: out.runState, note: note ?? null },
          });
          const body: OpsActionDecisionResult = { ...out, approvalsNeeded };
          res.json(body);
        } catch (e) {
          if (!refused(res, e)) throw e;
        }
      }),
    );
  }

}

export function opsRouter(deps: OpsRouterDeps): Router {
  const router = Router();
  router.use(requireAuth, requireOrg);
  const admin = (req: Request) => getSupabaseAdmin(getAppLocals(req).env);
  const contract = (req: Request, res: Response): AnyContract | null => {
    const c = deps.contracts().find((p) => p.key === req.params.key) ?? null;
    if (!c) res.status(404).json(apiError("not_found", "No such automatic check"));
    return c;
  };
  const owner = requireAdminOnly("ops.playbooks");

  mountPlaybookList(router, deps, admin);

  router.get(
    "/playbooks/:key/settings",
    owner,
    asyncHandler(async (req, res) => {
      const c = contract(req, res);
      if (c) res.json(await buildView(admin(req), req.auth!.orgId!, c, await deps.timezone(req.auth!.orgId!)));
    }),
  );

  router.put(
    "/playbooks/:key/settings",
    owner,
    validateBody(opsSettingsPatchSchema),
    asyncHandler(async (req, res) => {
      const c = contract(req, res);
      if (!c) return;
      const { from, note, ...patch } = opsSettingsPatchSchema.parse(req.body);
      // D-ORC34, Q-ORC15: the fleet-wide act widens automation as far as a promotion does, so turning it ON asks
      // for the promotion's fresh sign-in. Turning it off, like lowering a mode, is a kill switch and asks nothing.
      if (patch.pilotAll === true && !hasFreshAuth(req)) {
        stepUpRequired(res, DEFAULT_STEP_UP_MAX_AGE_SEC, "Letting a check act on every truck needs you to sign in again.");
        return;
      }
      if (patch.mode !== undefined && from !== undefined && OPS_MODE_RANK[patch.mode] > OPS_MODE_RANK[from]) {
        res.status(409).json(apiError("promote_instead", "Raising a mode is a promotion: it needs its evidence (POST …/promote)."));
        return;
      }
      if (patch.escalationMinutes) {
        const problem = escalationMinutesProblem(c.escalation, patch.escalationMinutes);
        if (problem) {
          res.status(400).json(apiError("invalid_request", `Escalation minutes do not fit this check's ladder (${problem}).`));
          return;
        }
      }
      const orgId = req.auth!.orgId!;
      const db = admin(req);
      try {
        const saved = await saveSettings(db, { orgId, playbookKey: c.key, userId: req.auth!.userId, patch, from: from ?? null, evidence: settingsEvidence(c, patch), note: note ?? null });
        await audited(db, {
          orgId,
          actorId: req.auth!.userId,
          action: patch.mode ? "ops.mode.lower" : "ops.settings.change",
          entity: patch.mode ? "ops_promotions" : "ops_playbook_settings",
          entityId: saved.promotionId ?? undefined,
          meta: { playbook: c.key, changed: patch, from: from ?? null, note: note ?? null },
        });
      } catch (e) {
        if (refused(res, e)) return;
        throw e;
      }
      res.json(await buildView(db, orgId, c, await deps.timezone(orgId)));
    }),
  );

  // A fresh sign-in on every promotion (D-ORC34): raising how far automation may act is the account's most
  // consequential setting, so a stolen or unattended session must not be able to take it. The repo's step-up
  // proof is a password grant in the last five minutes (requireFreshAuth.ts) — inside D-ORC34's ten.
  router.post(
    "/playbooks/:key/promote",
    owner,
    requireFreshAuth(),
    validateBody(opsPromoteRequestSchema),
    asyncHandler(async (req, res) => {
      const c = contract(req, res);
      if (!c) return;
      const { from, note, attestation } = opsPromoteRequestSchema.parse(req.body);
      const orgId = req.auth!.orgId!;
      const db = admin(req);
      const timezone = await deps.timezone(orgId);
      const view = await buildView(db, orgId, c, timezone);
      if (view.settings.mode !== from) {
        res.status(409).json(apiError("conflict", `The mode is ${view.settings.mode} now, not ${from}.`));
        return;
      }
      if (!view.promotion) {
        res.status(409).json(apiError("conflict", "This check is already at the top rung."));
        return;
      }
      if (!view.promotion.allowed) {
        res.status(409).json({ ...apiError("promotion_refused", "The evidence does not allow this promotion yet."), refusals: view.promotion.refusals, evidence: view.evidence });
        return;
      }
      if (view.promotion.needsAttestation && !attestation) {
        res.status(409).json(apiError("attestation_required", "Acting on drivers' messages needs counsel's review: give its reference and date."));
        return;
      }
      // The evidence AS SHOWN goes on the promotion row (D-ORC11: "requires measured evidence shown on the screen"),
      // with the two facts 0703 reads off it — whether the playbook is about vehicles and whether it messages
      // drivers, each derived from the declaration, never asked of the owner — and counsel's attestation.
      const ev = view.evidence;
      const evidence = {
        ...ev.counts,
        unrecorded: ev.unrecorded,
        since: ev.since,
        versions: ev.versions,
        lowerBound: ev.lowerBound,
        expired: ev.expired,
        ceiling: view.playbook.ceiling,
        playbookVersion: c.version,
        vehicleSubjects: c.vehicleSubjects !== false,
        driverFacing: reachesDriver(c),
        ...(attestation ? { attestation } : {}),
      };
      try {
        const saved = await saveSettings(db, { orgId, playbookKey: c.key, userId: req.auth!.userId, patch: { mode: view.promotion.to }, from, evidence, note: note ?? null });
        await audited(db, {
          orgId,
          actorId: req.auth!.userId,
          action: "ops.mode.promote",
          entity: "ops_promotions",
          entityId: saved.promotionId ?? undefined,
          meta: { playbook: c.key, from, to: view.promotion.to, evidence, note: note ?? null },
        });
      } catch (e) {
        if (refused(res, e)) return;
        throw e;
      }
      res.json(await buildView(db, orgId, c, timezone));
    }),
  );

  router.put(
    "/cap",
    owner,
    validateBody(opsCapRequestSchema),
    asyncHandler(async (req, res) => {
      const { mode, from, note } = opsCapRequestSchema.parse(req.body);
      const orgId = req.auth!.orgId!;
      const db = admin(req);
      try {
        const saved = await saveSettings(db, { orgId, playbookKey: "*", userId: req.auth!.userId, patch: { mode }, from, evidence: {}, note: note ?? null });
        await audited(db, { orgId, actorId: req.auth!.userId, action: "ops.cap.change", entity: "ops_promotions", entityId: saved.promotionId ?? undefined, meta: { from, to: mode, note: note ?? null } });
        res.json({ orgCap: saved.mode });
      } catch (e) {
        if (!refused(res, e)) throw e;
      }
    }),
  );

  mountActionDecisions(router, deps, admin);
  mountReviewRoutes(router, deps, { admin, audited, refused });
  return router;
}
