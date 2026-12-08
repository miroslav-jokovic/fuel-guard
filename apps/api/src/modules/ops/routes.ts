import { Router, type Request, type Response } from "express";
import {
  OPS_SHADOW_DAYS_NEEDED,
  ACTION_REGISTRY,
  OPS_AI_DAILY_BUDGET_MICRO_USD,
  dayRangeInstants,
  shiftDay,
  todayInZone,
  actionReachesDriver,
  callerCanManage,
  canDecideHeldAction,
  effectiveEscalation,
  escalationMinutesProblem,
  heldActionSection,
  isAdmin,
  isModeRaise,
  isNarrowedToken,
  isRecordId,
  needsDeskConfirm,
  opsActionDecisionRequestSchema,
  opsCapRequestSchema,
  opsReviewSection,
  opsSettingsPatchSchema,
  orgPlaybookMode,
  playbookCeiling,
  switchPosition,
  type OpsActionDecisionResult,
  type OpsMode,
  type OpsPlaybookList,
  type OpsPlaybookSettingsView,
} from "@silvicom/shared";
import { requireAdminOnly, requireAuth, requireOrg } from "../../middleware/auth.js";
import { DEFAULT_STEP_UP_MAX_AGE_SEC, hasFreshAuth, stepUpRequired } from "../../middleware/requireFreshAuth.js";
import { apiError, asyncHandler, validateBody } from "../../lib/http.js";
import { getSupabaseAdmin } from "../../lib/supabaseAdmin.js";
import { getAppLocals } from "../../lib/appLocals.js";
import { writeAudit, type AuditEntry } from "../../lib/audit.js";
import type { AnyPlaybookRuntime } from "./runtime.js";
import { readAiSpendSince, readWorkerWeeks } from "./weekReads.js";
import { readShadowCount, type ShadowWrongFacts } from "./shadowDays.js";
import { decideAction, OpsWriteRefused, readActionForDecision, readGlobalSwitch, readOrgModes, readPlaybookSettings, saveSettings } from "./settingsStore.js";

/**
 * `/api/ops` — the orchestrator's settings, switch and confirmation API (OPERATIONS-ORCHESTRATOR-PLAN
 * ORC-K4b; D-ORC11, D-ORC28, Q-ORC6, Q-ORC7). API only: the screen is lane R's (`/settings/operations`).
 *
 *  · `GET  /playbooks` — every playbook the runner loads: its name, review section, the org's effective mode, and
 *    whether this caller may configure it (`ops.playbooks`) or review it (manages that section). Open to the org.
 *  · `GET  /playbooks/:key/settings` — mode, pilot, holdout, limits, escalation minutes, the org cap, the
 *    global switch (read-only), and where the worker's switch stands (D-ORC50).
 *  · `PUT  /playbooks/:key/settings` — pilot, holdout, limits, minutes, and the switch: `off · shadow · on`,
 *    stored as `off · watch · act`. Lowering is the kill switch and asks nothing; raising asks for a fresh sign-in
 *    (D-ORC50; the v1 `/promote` evidence ladder is gone, audit 2026-12-04 B1).
 *  · `PUT  /cap` — the org's cap over every playbook (row `*`).
 *    These three are the admin's alone (`ops.playbooks`, Q-ORC7). Every change is audited, and a mode change
 *    also writes its `ops_promotions` row in the same transaction (0701).
 *  · `POST /actions/:id/confirm` and `…/reject` — a person decides an action a run prepared in `confirm`.
 *    Gated in the handler by Q-ORC23's `canDecideHeldAction`: the managers of the section whose desk lists the
 *    run's case, plus admins, never the action's preparer. The section is a fact of the row's playbook, so no
 *    static gate can express it (routeLedger.ts OPEN_ROUTES). Settings, the switch and the cap stay the
 *    admin's: confirming one message is operations, changing how far a check may act is policy.
 *
 * The playbooks are the ones the runner loads, handed in by `orchestration/opsRegistry.ts` — the one list,
 * so a playbook has settings exactly when it has runs, and this module imports no playbook (D-ORC1).
 */

/** A playbook's declaration in a list: its facts type erased, as `AnyPlaybookRuntime` erases it (runtime.ts). */
type AnyContract = AnyPlaybookRuntime["contract"];
export interface OpsRouterDeps {
  contracts(): readonly AnyContract[];
  /** The carrier's zone: the review day is the carrier's day (D-ORC31). */
  timezone(orgId: string): Promise<string>;
  /**
   * D-ORC111: the instant the release that put this worker in Shadow went live (opsRegistry.ts
   * `OPS_SHADOW_COUNTS_FROM`, the briefing's own source). Undefined = none named, and its Shadow days are not counted.
   */
  shadowSince?(playbookKey: string): string | undefined;
  /**
   * D-ORC118: the wrong-fact cases the worker's own comparison reader finds in a window (opsRegistry.ts
   * `opsShadowComparisons`, lane P's — the briefing's own reader). Undefined = the worker has none, and its count is
   * not stopped by one.
   */
  shadowWrongFacts?(playbookKey: string, orgId: string): ShadowWrongFacts | undefined;
}

const ceilingOf = (c: AnyContract): OpsMode => playbookCeiling(c.actions.flatMap((k) => (ACTION_REGISTRY[k] ? [ACTION_REGISTRY[k]!.risk] : [])));
/**
 * Whether any of the playbook's actions reaches a driver, read off each action's declared target — recorded on the
 * switch's audit row, so "who turned on a worker that texts drivers" is one query. An action missing from the
 * registry counts as reaching one: what nobody can read is never assumed harmless.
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
 * What a switch change records on its `ops_promotions` row (0714 writes one for every mode change, now simply the
 * audit of who flipped it): the version and whether it messages drivers, derived from the declaration. Any other
 * change carries nothing — 0714 no longer reads the lists' `vehicleSubjects` (D-ORC64).
 */
function switchRecord(c: AnyContract, patch: { mode?: unknown }): Record<string, unknown> | null {
  return patch.mode ? { playbookVersion: c.version, driverFacing: reachesDriver(c), ceiling: ceilingOf(c) } : null;
}

async function buildView(admin: ReturnType<typeof getSupabaseAdmin>, deps: OpsRouterDeps, orgId: string, c: AnyContract): Promise<OpsPlaybookSettingsView> {
  // ORC-R5b: today's AI spend and D-ORC58's week, on the carrier's days, as the turn's own budget check and the
  // briefing email read them (D-ORC67; `readWorkerWeeks`, the email's reader — one reader, no copy).
  const zone = await deps.timezone(orgId);
  const day = todayInZone(new Date(), zone);
  const weekFrom = shiftDay(day, -6);
  const today = () => readAiSpendSince(admin, orgId, c.key, dayRangeInstants(day, day, zone).start);
  const week = async () => {
    const range = dayRangeInstants(weekFrom, day, zone);
    const { mode: _mode, ...figures } = (await readWorkerWeeks(admin, orgId, [c.key], range.start, range.endExclusive)).get(c.key)!;
    return { from: weekFrom, to: day, ...figures };
  };
  // ORC-I2 on the page (owner 12-05: "seen first"): the Shadow days the weekly briefing counts, by the same reader, from
  // the same declared release — FINISHED days only, through yesterday, because the count gates the switch — and
  // stopped, as the email's is, by a wrong-fact case after that release (D-ORC118, `readShadowCount`).
  const shadowDays = async () => {
    const since = deps.shadowSince?.(c.key);
    if (!since) return { counted: 0, since: null, wrongFactOn: null };
    const from = todayInZone(new Date(since), zone);
    return readShadowCount(admin, orgId, c.key, from, shiftDay(day, -1), zone, since, deps.shadowWrongFacts?.(c.key, orgId));
  };
  const [{ own, cap }, global, spend, thisWeek, shadow] = await Promise.all([readPlaybookSettings(admin, orgId, c.key), readGlobalSwitch(admin), today(), week(), shadowDays()]);
  const mode = own?.mode ?? "watch";
  const ceiling = ceilingOf(c);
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
    switch: { position: switchPosition(mode), raiseNeedsFreshSignIn: true },
    aiToday: { ...spend, ceilingMicroUsd: OPS_AI_DAILY_BUDGET_MICRO_USD },
    week: thisWeek,
    shadowDays: { ...shadow, needed: OPS_SHADOW_DAYS_NEEDED },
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
        // D-RW41: an action whose person approves its RECORD is never decided here — the runner does not hold it for
        // the desk, and a desk "yes" would be a second approval path that skips the named permission (D-RW24). Read
        // off the declaration through the runner's own predicate, before anyone's role is asked: nobody decides it
        // here, the admin included.
        if (!needsDeskConfirm(ac)) {
          const where = ac.recordApproval?.where;
          res.status(409).json(apiError("conflict", where ? `This is approved on ${where}, not here.` : "This action asks no one to confirm it on the desk."));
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
      if (c) res.json(await buildView(admin(req), deps, req.auth!.orgId!, c));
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
      // D-ORC50: the switch. Lowering it — or turning coverage off — is the kill switch and asks for nothing. Anything
      // that widens what automation may do (a raise, or `pilotAll` on, D-ORC64) asks for a fresh sign-in: the
      // account's most consequential setting must not be taken by a stolen or unattended session. The repo's step-up
      // proof is a password grant in the last five minutes (requireFreshAuth.ts). No evidence is computed (D-ORC59).
      const raise = patch.mode !== undefined && from !== undefined && isModeRaise(from, patch.mode);
      if (raise && patch.mode === "confirm") {
        res.status(400).json(apiError("invalid_request", "Confirm is not a switch position: a worker is off, in Shadow or on (D-ORC50)."));
        return;
      }
      if ((raise || patch.pilotAll === true) && !hasFreshAuth(req)) {
        stepUpRequired(res, DEFAULT_STEP_UP_MAX_AGE_SEC, raise ? "Turning a check up needs you to sign in again." : "Letting a check act on every truck needs you to sign in again.");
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
        const saved = await saveSettings(db, { orgId, playbookKey: c.key, userId: req.auth!.userId, patch, from: from ?? null, evidence: switchRecord(c, patch), note: note ?? null });
        await audited(db, {
          orgId,
          actorId: req.auth!.userId,
          action: patch.mode ? (raise ? "ops.mode.raise" : "ops.mode.lower") : "ops.settings.change",
          entity: patch.mode ? "ops_promotions" : "ops_playbook_settings",
          entityId: saved.promotionId ?? undefined,
          meta: { playbook: c.key, changed: patch, from: from ?? null, note: note ?? null },
        });
      } catch (e) {
        if (refused(res, e)) return;
        throw e;
      }
      res.json(await buildView(db, deps, orgId, c));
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
  return router;
}
