import { Router, type Request, type Response } from "express";
import { z } from "zod";
import {
  alertRuleKey,
  FOLLOW_UP_CATEGORIES,
  followUpActionRequestSchema,
  policyActorName,
  recordId,
  type FollowUpActionRequest,
  type FollowUpActionRow,
  type FollowUpCategory,
  type FollowUpDetail,
  type FollowUpList,
  type FollowUpTruckCodes,
  type FollowUpVideo,
  type FollowUpWarning,
  OUT_OF_ROUTE_TRIGGER,
  type AlertConfigurationSummary,
  type OffRouteView,
  type WarningSubject,
} from "@silvicom/shared";
import { requireAnySection, requireAuth, requireOrg } from "../../../middleware/auth.js";
import { apiError, asyncHandler, validateBody } from "../../../lib/http.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import { readSamsaraSubjects } from "../../roster/index.js";
import { fetchSafetyEventVideo, listSubjectWarnings, NoSamsaraTokenError, type StoredWarning } from "../../samsara/index.js";
import { listOfficeMembers } from "../../org/index.js";
import { readOffRouteViewCached } from "../../livemap/index.js";
import { deskAccess } from "../access.js";
import {
  CLOSED_LIMIT,
  countOpenByCategory,
  readFollowUpRow,
  readFollowUpRows,
  readProblemHistory,
  readRecentCalls,
  sortLines,
  subjectIdsOf,
  toLine,
  type FollowUpRow,
} from "../lines.js";
import { actOn } from "../acts.js";
import { resolvedRules } from "../ruleViews.js";
import { hasTruckCodes, readFollowUpTruckCodes } from "../truckCodes.js";
import { followUpActsRouter, memberNames } from "./acts.js";
import { readCaseMessages, readCaseRuns, readCaseTimeline } from "../caseDetail.js";
import { followUpRulesRouter } from "./rules.js";

/**
 * `/api/follow-ups` — the warning desk (WARNING-DESK-PLAN WD4).
 *
 *  · `GET /` — the list. Maintenance › Follow-ups sees every category; Loads › Route follow-ups sees
 *    Route alone (D-WD13). Newest activity first — the latest warning on top (D-WD18).
 *  · `GET /:id` — one line, its warnings newest first and its action history, newest first.
 *  · `POST /:id/actions` — one act through `act_on_follow_ups` (0665), the only writer of status.
 *    Its `follow_up_actions` row IS the record of who told which driver what (D-WD9), so no second
 *    audit row is written beside it.
 *  · `POST /actions` — one act on up to 200 lines, all or none (WARNING-DESK-V2-PLAN D-WD26, D-WD30).
 *  · `GET /assignees?category=` — who a line can be given to: holders of its screen (D-WD22).
 *  · `GET /:id/video/:eventId` — a fresh signed link from Samsara, never stored (D-WD7).
 *  · `GET /:id/codes` — a maintenance follow-up's truck: Samsara's fault codes, never stored (D-ORM9).
 *  · `GET /:id/route/:warningId` — an Out of route warning on our own map, never stored (D-ORM1).
 *  · `/rules` — the admin's card (`./rules.ts`).
 *
 * The router-level gate is the union of the two sections behind the two screens; the screen itself —
 * and, for an action, the manage level behind the screen that matches the follow-up's category — is
 * asked per request (`deskAccess`).
 */

const listQuery = z.object({
  category: z.enum(["all", ...FOLLOW_UP_CATEGORIES]).default("all"),
  status: z.enum(["open", "closed"]).default("open"),
  mine: z.enum(["1", "true"]).optional(),
});

/** The rule keys of Samsara's Out of route alerts that carry their own distance (D-ORM4). */
function routeAlertKinds(configs: readonly AlertConfigurationSummary[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const c of configs) if (c.triggerTypeIds.includes(OUT_OF_ROUTE_TRIGGER) && c.outOfRouteMeters) out.set(alertRuleKey(c.id), c.outOfRouteMeters);
  return out;
}

function toWarning(w: StoredWarning, routeKinds: ReadonlyMap<string, number>): FollowUpWarning {
  const hasVideo = w.source === "safety" && w.detail.hasVideo === true;
  return {
    id: w.id,
    source: w.source as FollowUpWarning["source"],
    label: w.label,
    happenedAt: w.happenedAt,
    endedAt: w.endedAt,
    stillActive: w.stillActive,
    unitName: w.unitName,
    driverName: w.driverName,
    samsaraUrl: w.samsaraUrl,
    videoEventId: hasVideo ? w.sourceKey : null,
    coachingState: w.source === "safety" && typeof w.detail.eventState === "string" ? w.detail.eventState : null,
    routeMap: w.source === "alert" && routeKinds.has(w.kind) && w.vehicleSamsaraId !== null,
  };
}

/** The warnings that belong to one follow-up: its rule, its subject, from its first to its close. */
async function warningsOf(req: Request, orgId: string, f: FollowUpRow): Promise<StoredWarning[]> {
  // A card or a connector case (0695) is no Samsara subject: its signal is its source row, not warnings.
  if (f.subject_kind === "card" || f.subject_kind === "connector") return [];
  const admin = getSupabaseAdmin(getAppLocals(req).env);
  const from = Date.parse(f.first_at);
  const until = f.closed_at ? Date.parse(f.closed_at) : Infinity;
  const ws = await listSubjectWarnings(admin, orgId, {
    kind: f.rule_key,
    subjectKind: f.subject_kind as WarningSubject,
    subjectIds: [f.subject_samsara_id],
    sinceIso: new Date(from).toISOString(),
  });
  return ws
    .filter((w) => Date.parse(w.happenedAt) >= from && Date.parse(w.happenedAt) <= until)
    // Newest first, like the list and the history beside it (D-WD18): the warning that just came in is
    // the one the person opened the line to read.
    .sort((a, b) => Date.parse(b.happenedAt) - Date.parse(a.happenedAt));
}

interface ActionRecord {
  id: string;
  action: FollowUpActionRow["action"];
  note: string | null;
  actor_id: string | null;
  policy: string | null;
  created_at: string;
  assignee_id: string | null;
  due_at: string | null;
  outcome_code: FollowUpActionRow["outcomeCode"];
  snoozed_until: string | null;
  snooze_reason: FollowUpActionRow["snoozeReason"];
}

const isoOrNull = (v: string | null) => (v ? new Date(Date.parse(v)).toISOString() : null);

function toActionRow(a: ActionRecord, names: ReadonlyMap<string, string>): FollowUpActionRow {
  return {
    id: a.id,
    action: a.action,
    note: a.note,
    // 0695: a playbook acts as its policy principal, never as a person (AI-NATIVE §10).
    actorName: a.policy ? policyActorName(a.policy) : ((a.actor_id && names.get(a.actor_id)) ?? "A former member"),
    policy: a.policy ?? null,
    at: new Date(Date.parse(a.created_at)).toISOString(),
    assigneeName: a.assignee_id ? (names.get(a.assignee_id) ?? "A former member") : null,
    dueAt: isoOrNull(a.due_at),
    outcomeCode: a.outcome_code ?? null,
    snoozedUntil: isoOrNull(a.snoozed_until),
    snoozeReason: a.snooze_reason ?? null,
  };
}

export function followUpsRouter(): Router {
  const router = Router();
  router.use(requireAuth, requireOrg, requireAnySection(["maintenance", "view"], ["dispatch", "view"]));
  const adminOf = (req: Request) => getSupabaseAdmin(getAppLocals(req).env);

  router.use("/rules", followUpRulesRouter());

  /** Loads one follow-up the caller may SEE, or answers 404/403 and returns null. */
  async function visibleFollowUp(req: Request, res: Response): Promise<{ row: FollowUpRow; actsOn: FollowUpCategory[] } | null> {
    const id = recordId().safeParse(req.params.id);
    if (!id.success) {
      res.status(404).json(apiError("not_found", "That follow-up does not exist."));
      return null;
    }
    const access = await deskAccess(req);
    if (access.categories.length === 0) {
      res.status(403).json(apiError("surface_denied", "Your organisation has not given your role access to Follow-ups."));
      return null;
    }
    const row = await readFollowUpRow(adminOf(req), req.auth!.orgId!, id.data);
    // A category the caller cannot see answers as missing, so a dispatcher cannot probe for safety lines.
    if (!row || !access.categories.includes(row.category)) {
      res.status(404).json(apiError("not_found", "That follow-up does not exist."));
      return null;
    }
    return { row, actsOn: access.actsOn };
  }

  router.get(
    "/",
    asyncHandler(async (req, res) => {
      const q = listQuery.safeParse(req.query);
      if (!q.success) {
        res.status(400).json(apiError("bad_request", "Unknown category or status."));
        return;
      }
      const access = await deskAccess(req);
      const wanted = q.data.category === "all" ? access.categories : access.categories.filter((c) => c === q.data.category);
      if (access.categories.length === 0 || wanted.length === 0) {
        res.status(403).json(apiError("surface_denied", "Your organisation has not given your role access to these follow-ups."));
        return;
      }
      const orgId = req.auth!.orgId!;
      const admin = adminOf(req);
      const nowMs = Date.now();
      const rows = await readFollowUpRows(admin, orgId, { categories: wanted, closed: q.data.status === "closed", mineOf: q.data.mine ? req.auth!.userId : null });
      const closed = q.data.status === "closed";
      const [{ rules }, subjects, counts, members, recentCalls, runs] = await Promise.all([
        resolvedRules(admin, getAppLocals(req).env, orgId, nowMs),
        readSamsaraSubjects(admin, orgId, subjectIdsOf(rows)),
        countOpenByCategory(admin, orgId, access.categories),
        listOfficeMembers(admin, orgId),
        closed ? Promise.resolve(new Map<string, { action: string; at: string }[]>()) : readRecentCalls(admin, orgId, rows.map((r) => r.id), nowMs),
        readCaseRuns(admin, orgId, rows),
      ]);
      const byKey = new Map(rules.map((r) => [r.key, r]));
      const ctx = { names: memberNames(members), recentCalls, runs };
      const body: FollowUpList = {
        lines: sortLines(rows.map((r) => toLine(r, byKey, subjects, req.auth!.userId, nowMs, ctx))),
        categories: access.categories,
        counts,
        closedLimit: CLOSED_LIMIT,
      };
      res.json(body);
    }),
  );

  // The bulk door and the assignee list, before "/:id" so "/assignees" is never read as an id.
  router.use(followUpActsRouter());

  router.get(
    "/:id",
    asyncHandler(async (req, res) => {
      const found = await visibleFollowUp(req, res);
      if (!found) return;
      const orgId = req.auth!.orgId!;
      const admin = adminOf(req);
      const nowMs = Date.now();
      const [{ rules, configs }, subjects, warnings, actions, members, history, runs, run] = await Promise.all([
        resolvedRules(admin, getAppLocals(req).env, orgId, nowMs),
        readSamsaraSubjects(admin, orgId, subjectIdsOf([found.row])),
        warningsOf(req, orgId, found.row),
        admin
          .from("follow_up_actions")
          .select("id, action, note, actor_id, policy, created_at, assignee_id, due_at, outcome_code, snoozed_until, snooze_reason")
          .eq("org_id", orgId)
          .eq("follow_up_id", found.row.id)
          .order("created_at", { ascending: false }),
        listOfficeMembers(admin, orgId),
        readProblemHistory(admin, orgId, found.row, nowMs),
        readCaseRuns(admin, orgId, [found.row]),
        readCaseTimeline(admin, orgId, found.row),
      ]);
      if (actions.error) throw new Error(`follow_up_actions: ${actions.error.message}`);
      const routeKinds = routeAlertKinds(configs);
      const names = memberNames(members);
      const acts = (actions.data ?? []) as ActionRecord[];
      const recentCalls = new Map([[found.row.id, acts.map((a) => ({ action: a.action, at: a.created_at }))]]);
      const byKey = new Map(rules.map((r) => [r.key, r]));
      const line = toLine(found.row, byKey, subjects, req.auth!.userId, nowMs, { names, recentCalls, runs });
      // ORC-C3: the messages about it — needs the line's roster driver and units, so it follows the reads above.
      const communications = await readCaseMessages(admin, orgId, found.row, line, names);
      const body: FollowUpDetail = {
        line,
        script: byKey.get(found.row.rule_key)?.script ?? null,
        canAct: found.actsOn.includes(found.row.category),
        warnings: warnings.map((w) => toWarning(w, routeKinds)),
        actions: acts.map((a) => toActionRow(a, names)),
        history: history.map((h) => ({
          id: h.id,
          closedAt: new Date(Date.parse(h.closed_at ?? h.last_at)).toISOString(),
          outcome: h.outcome ?? "fixed",
          outcomeCode: h.outcome_code,
          warningCount: h.warning_count,
        })),
        communications,
        run,
      };
      res.json(body);
    }),
  );

  router.post(
    "/:id/actions",
    validateBody(followUpActionRequestSchema),
    asyncHandler(async (req, res) => {
      const found = await visibleFollowUp(req, res);
      if (!found) return;
      if (!found.actsOn.includes(found.row.category)) {
        res.status(403).json(apiError("forbidden", "You can read this follow-up but not change it."));
        return;
      }
      const body = res.locals.body as FollowUpActionRequest;
      const orgId = req.auth!.orgId!;
      const result = await actOn(adminOf(req), orgId, req.auth!.userId, [{ ...found.row, version: body.version }], body);
      if (!result.ok) {
        res.status(result.status).json(apiError(result.code, result.message));
        return;
      }
      res.json(result.data);
    }),
  );

  router.get(
    "/:id/video/:eventId",
    asyncHandler(async (req, res) => {
      const found = await visibleFollowUp(req, res);
      if (!found) return;
      const orgId = req.auth!.orgId!;
      const eventId = String(req.params.eventId ?? "");
      // The event must be one of THIS follow-up's warnings — so an id from another org or another
      // follow-up is refused before Samsara is asked anything.
      const warning = (await warningsOf(req, orgId, found.row)).find((w) => w.source === "safety" && w.sourceKey === eventId);
      if (!warning) {
        res.status(404).json(apiError("not_found", "That video is not part of this follow-up."));
        return;
      }
      // Samsara's Sensitive Assets setting serves a blurred placeholder for crash video to API tokens
      // (measured 2026-09-23): open it in Samsara, where a person signed in can see it.
      if (warning.label.split(", ").includes("Crash")) {
        const body: FollowUpVideo = { restricted: true, samsaraUrl: warning.samsaraUrl };
        res.json(body);
        return;
      }
      try {
        const media = await fetchSafetyEventVideo(adminOf(req), getAppLocals(req).env, orgId, eventId);
        const body: FollowUpVideo = { restricted: false, urls: media.map((m) => ({ url: m.url, input: m.input })) };
        res.set("Cache-Control", "no-store").json(body);
      } catch (e) {
        if (e instanceof NoSamsaraTokenError) {
          res.status(503).json(apiError("samsara_unavailable", "Samsara is not connected for this company, so the video cannot be fetched."));
          return;
        }
        console.error("[follow-ups] video fetch failed:", e instanceof Error ? e.message : e);
        res.status(502).json(apiError("samsara_unavailable", "Samsara did not answer. Open the video in Samsara, or try again in a minute."));
      }
    }),
  );

  router.get(
    "/:id/codes",
    asyncHandler(async (req, res) => {
      const found = await visibleFollowUp(req, res);
      if (!found) return;
      // Codes belong to a truck's engine controllers: a trailer, a driver or a route line has none to read.
      if (!hasTruckCodes(found.row)) {
        res.status(404).json(apiError("not_found", "Fault codes are read for a maintenance follow-up on a truck."));
        return;
      }
      try {
        const body: FollowUpTruckCodes = await readFollowUpTruckCodes(adminOf(req), getAppLocals(req).env, req.auth!.orgId!, found.row, Date.now());
        res.set("Cache-Control", "no-store").json(body);
      } catch (e) {
        if (e instanceof NoSamsaraTokenError) {
          res.status(503).json(apiError("samsara_unavailable", "Samsara is not connected for this company, so the truck's codes cannot be read."));
          return;
        }
        console.error("[follow-ups] fault codes failed:", e instanceof Error ? e.message : e);
        res.status(502).json(apiError("samsara_unavailable", "Samsara did not answer, and no codes were kept for this truck. Try again in a minute."));
      }
    }),
  );

  router.get(
    "/:id/route/:warningId",
    asyncHandler(async (req, res) => {
      const found = await visibleFollowUp(req, res);
      if (!found) return;
      const orgId = req.auth!.orgId!;
      const admin = adminOf(req);
      const env = getAppLocals(req).env;
      // The warning must be one of THIS follow-up's — an id from elsewhere is refused before anything is read.
      const warning = (await warningsOf(req, orgId, found.row)).find((w) => w.id === req.params.warningId);
      if (!warning || warning.source !== "alert" || !warning.vehicleSamsaraId) {
        res.status(404).json(apiError("not_found", "That warning is not part of this follow-up."));
        return;
      }
      const { configs, unavailable } = await resolvedRules(admin, env, orgId, Date.now());
      const thresholdMeters = routeAlertKinds(configs).get(warning.kind);
      if (!thresholdMeters) {
        if (unavailable) res.status(503).json(apiError("samsara_unavailable", "Samsara did not answer, so its Out of route distance is not known. Try again in a minute."));
        else res.status(404).json(apiError("not_found", "That warning is not an Out of route alert."));
        return;
      }
      const truck = (await readSamsaraSubjects(admin, orgId, { vehicleSamsaraIds: [warning.vehicleSamsaraId], trailerSamsaraIds: [], driverSamsaraIds: [] }))
        .trucksBySamsaraId.get(warning.vehicleSamsaraId);
      if (!truck) {
        res.status(404).json(apiError("not_found", "This truck is not on the roster, so where it drove cannot be drawn."));
        return;
      }
      try {
        const body: OffRouteView = await readOffRouteViewCached(admin, env, orgId, warning.id, {
          vehicleId: truck.id,
          happenedAt: warning.happenedAt,
          endedAt: warning.endedAt,
          stillActive: warning.stillActive,
          thresholdMeters,
        });
        res.set("Cache-Control", "no-store").json(body);
      } catch (e) {
        console.error("[follow-ups] off-route view failed:", e instanceof Error ? e.message : e);
        res.status(502).json(apiError("samsara_unavailable", "Samsara did not answer, so where the truck drove cannot be drawn. Open it in Samsara, or try again in a minute."));
      }
    }),
  );

  return router;
}
