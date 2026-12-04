import { Router, type Request } from "express";
import { requireAuth, requireOrg, requireSection } from "../../../middleware/auth.js";
import { apiError, asyncHandler, validateBody } from "../../../lib/http.js";
import { writeAudit } from "../../../lib/audit.js";
import { smsConfigured } from "../../../lib/sms.js";
import { readIdleTextSetting, saveIdleTextMode } from "../idleTextsStore.js";
import { parseYmd, windowDays } from "@silvicom/shared";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import { resolveIdleCostBasis } from "../idleCostBasis.js";
import { readIdleEquipment } from "../idleEquipment.js";
import { readIdleEngineAvoidable } from "../idleEngineAvoidable.js";
import { readIdleBurnRates } from "../idleBurnRates.js";
import { IdleRangeTooLongError, readIdleEpisodeList } from "../idleEpisodeReads.js";
import { requireSurface } from "../../../middleware/requireSurface.js";
import { FOLLOW_UP_DESK_SURFACES, IDLE_STOPS_DESK, idleEpisodeQuerySchema, idleTextSettingsSchema, SURFACES, type IdleTextSettings, type IdleTextStatus, type SurfaceGate } from "@silvicom/shared";

/** A year, like the fuel report: each park row is small, but the bound keeps a URL from asking for all time. */
const MAX_AVOIDABLE_DAYS = 366;

/**
 * The Idling surface's server-side reads (Q9, `docs/plans/fuel/DATA-PRECISION-AUDIT-2026-09-20.md`
 * §7.2c step 2).
 *
 * ── TWO ROUTES, NOT THE FOLD ────────────────────────────────────────────────────────────────────
 * `/equipment` (IE1) is the second: declared equipment beside behaviour, which needs a
 * service-role function. Only the cost BASIS moved in the first step, not the Idling fold. The basis had to move because
 * `movingSpend = max(0, tractorSpend − idleCostUsd)` makes the Dashboard's fuel figure depend on
 * it, and step 3 cannot assemble that server-side against a basis that only the browser can
 * resolve. The door is opened here rather than inside the Dashboard's own endpoint so that the
 * Idling page and the Dashboard read ONE answer — §7.3's warning is that a half-moved aggregation
 * whose two halves disagree is worse than either end state.
 *
 * ── GATED `safety: view` ───────────────────────────────────────────────────────────────────────
 * `surfaceCatalogue.ts` gates the Idling surface itself on `section("safety")`, so this reads the
 * same matrix the sidebar does rather than a hand-listed role set (D-PERM3): an org that grants its
 * dispatcher Safety is answered correctly with no code change. `view` and not `manage`, because
 * nothing here changes anything — the burn rate and the fallback price are written through the idle
 * settings surface, which carries its own gate.
 *
 * ── NO AUDIT ROW ───────────────────────────────────────────────────────────────────────────────
 * `writeAudit` is for state changes. This is a read of two numbers the page already displays.
 */
/**
 * The Follow-ups desk's own section gate, read from its catalogue entry rather than written here. It goes in
 * front of `requireSurface` as the desk's router puts its section gate in front: the section is the
 * matrix's answer the route ledger sees, the surface the Permissions page's per-screen answer on top.
 */
const DESK_KEY = FOLLOW_UP_DESK_SURFACES[IDLE_STOPS_DESK];
function deskSectionGate(): Extract<SurfaceGate, { kind: "section" }> {
  const gate = SURFACES.find((s) => s.key === DESK_KEY)?.gate;
  if (gate?.kind !== "section") throw new Error(`${DESK_KEY} is no longer a section-gated screen — re-derive the idle episodes gate`);
  return gate;
}
const DESK_GATE = deskSectionGate();

export function idleRouter(): Router {
  const router = Router();
  router.use(requireAuth, requireOrg);

  router.get(
    "/cost-basis",
    requireSection("safety", "view"),
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const basis = await resolveIdleCostBasis(admin, req.auth!.orgId!);
      res.json({ ok: true, data: basis });
    }),
  );

  // IE1, D-IE7: declared equipment beside long-park behaviour — the same `safety: view` door, for
  // the same reason: it is the Idling surface's own tab, and nothing here writes.
  router.get(
    "/equipment",
    requireSection("safety", "view"),
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      res.json({ ok: true, data: await readIdleEquipment(admin, req.auth!.orgId!) });
    }),
  );

  // IE3, D-IE4: the idle engine's avoidable idling over a range of local days — runs IN PARALLEL with
  // today's idle figures until IE5's 14-day gate switches the page over (D-IE9). Same door as above.
  router.get(
    "/engine/avoidable",
    requireSection("safety", "view"),
    asyncHandler(async (req, res) => {
      const from = parseYmd(req.query.from);
      const to = parseYmd(req.query.to);
      if (from == null || to == null || to < from) {
        res.status(400).json(apiError("bad_request", "Expected from and to as YYYY-MM-DD dates, earliest first."));
        return;
      }
      if (windowDays(from, to) > MAX_AVOIDABLE_DAYS) {
        res.status(400).json(apiError("bad_request", `Pick a range of at most ${MAX_AVOIDABLE_DAYS} days.`));
        return;
      }
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      res.json({ ok: true, data: await readIdleEngineAvoidable(admin, req.auth!.orgId!, from, to) });
    }),
  );

  // IE4, D-IE5: what an idling engine burns, learned per declared equipment × ambient band over the
  // last 60 days, beside the configured rate every idle dollar still uses. Same door; nothing writes.
  router.get(
    "/engine/burn-rates",
    requireSection("safety", "view"),
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      res.json({ ok: true, data: await readIdleBurnRates(admin, req.auth!.orgId!) });
    }),
  );

  // IDLE-TEXTS IT4 (D-IT11): the idle-text episodes for Follow-ups › Idling. Gated on the DESK's screen,
  // not on `safety: view`: the tab lives on Follow-ups, so whoever the Permissions page lets work the desk
  // reads it, and nobody else (the catalogue's answer, D-SURF2 — never a role list here). Nothing writes.
  router.get(
    "/episodes",
    requireSection(DESK_GATE.section, DESK_GATE.level),
    requireSurface(DESK_KEY),
    asyncHandler(async (req, res) => {
      const q = idleEpisodeQuerySchema.safeParse(req.query);
      if (!q.success) {
        res.status(400).json(apiError("bad_request", "Expected from and to as YYYY-MM-DD, from not after to."));
        return;
      }
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      try {
        res.json(await readIdleEpisodeList(admin, req.auth!.orgId!, q.data));
      } catch (e) {
        if (!(e instanceof IdleRangeTooLongError)) throw e;
        res.status(400).json(apiError("bad_request", e.message));
      }
    }),
  );

  // IDLE-TEXTS IT5 (D-IT7): the Off / Watch / On switch, saved on Settings › Notifications — so gated as that
  // screen is (`settings: manage`, then `admin.settings.notifications`, D-SURF5), as the lumper reminder
  // switch beside it. Every change is on the Audit page with the old and the new mode.
  const NOTIFICATIONS = "admin.settings.notifications";
  const textStatus = async (req: Request): Promise<IdleTextStatus> => {
    const { env } = getAppLocals(req);
    const s = await readIdleTextSetting(getSupabaseAdmin(env), req.auth!.orgId!);
    return { ...s, lineReady: smsConfigured(env, "drivers") };
  };
  router.get(
    "/text-settings",
    requireSection("settings"),
    requireSurface(NOTIFICATIONS),
    asyncHandler(async (req, res) => {
      res.json(await textStatus(req));
    }),
  );
  router.put(
    "/text-settings",
    requireSection("settings"),
    requireSurface(NOTIFICATIONS),
    validateBody(idleTextSettingsSchema),
    asyncHandler(async (req, res) => {
      const { env } = getAppLocals(req);
      const admin = getSupabaseAdmin(env);
      const orgId = req.auth!.orgId!;
      const next = res.locals.body as IdleTextSettings;
      // D-IT7: On only once the driver number is set up — which happens only after the carriers approve its
      // filing (D-IT10). Until then a driver could not be texted, and "On" would say they were.
      if (next.mode === "on" && !smsConfigured(env, "drivers")) {
        res.status(409).json(apiError("conflict", "Texting drivers is not set up yet: the driver number waits on the carriers' approval. Keep Watch until then."));
        return;
      }
      const before = await readIdleTextSetting(admin, orgId);
      await saveIdleTextMode(admin, orgId, next.mode, req.auth!.userId, new Date());
      await writeAudit(admin, {
        orgId,
        actorId: req.auth!.userId,
        action: "settings.idle_texts_saved",
        entity: "idle_text_settings",
        entityId: orgId,
        meta: { before: { mode: before.mode }, after: next },
      });
      res.json(await textStatus(req));
    }),
  );

  // IE5's `/engine/parity` (the D-IE9 gate) is no longer served here (Q-FSV17 step 3, owner's ruling (i)
  // 2026-10-03): the gate is a release control, not a carrier's figure, so it is read on the platform
  // console (`apps/admin-api`, `/admin/orgs/:id/idle-engine`) and by the nightly check straight from the
  // database, both through `@silvicom/shared`'s `idleParityReport`. The burn rates above stay: the carrier's
  // "use measured rates" switch sits beside them (§4 Q-IE14).

  return router;
}
