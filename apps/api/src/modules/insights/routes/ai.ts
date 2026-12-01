import { Router } from "express";
import { requireAuth, requireOrg } from "../../../middleware/auth.js";
import { ASSISTANT_ANSWER_MAX, ASSISTANT_QUESTION_MAX, ASSISTANT_STREAM_TYPE, ASSISTANT_TOOL_MODULES, encodeAssistantEvent, type AssistantStreamEvent, assistantAnswerPages, assistantHistoryForRequest, assistantDatasetsFor, assistantToolsFor, assistantViewsFor } from "@silvicom/shared";
import { apiError, asyncHandler } from "../../../lib/http.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import { requireSurface } from "../../../middleware/requireSurface.js";
import { orgModuleSet } from "../../../middleware/requireModule.js";
import { writeAudit } from "../../../lib/audit.js";
import { callerNamedPermissions, loadPermissionGrants } from "../../org/index.js";
import { askData } from "../askData.js";
import { alertAssistantBudget, assistantLogLine, readAssistantBudget, recordAssistantAnswer } from "../assistantUsage.js";

export function aiRouter(): Router {
  const router = Router();
  router.use(requireAuth);

  // Natural-language question over the org's data (safe tool-calling; never raw SQL).
  //
  // WHO MAY ASK, in two layers (F21 R5):
  //   · the screen — `requireSurface("ask-ai")`, a STAFF screen that starts off for every editable role
  //     (Q-SET15) and that an admin turns on per role or per person; the link hides by the same answer;
  //   · the DATA — each tool's own section(s) (`assistantContract.ts`, D-AI1, owner's Q-AI2/Q-AI5 rulings
  //     2026-11-10), resolved per request from the caller's token. This replaced Q-SET14 (b)'s single
  //     `requireSection("fuel", "view")`, which was right while every tool was a fuel tool and would have
  //     handed a finance or recruiting tool to anyone with fuel access.
  router.post(
    "/ask",
    requireOrg,
    requireSurface("ask-ai"),
    asyncHandler(async (req, res) => {
      // F21 R5 (D-AI1): the person's tools, from their section access as their token carries it. None
      // means this screen was turned on for someone whose areas have no questions yet — refused here,
      // and the launcher is hidden for them on the same answer (`useAssistantAccess`). A dispatch tool
      // also needs the carrier to have bought Dispatch, read the way its page's `requireModule` reads it.
      // A failed read closes the module-gated tools only (logged), never the whole assistant.
      const modules = await orgModuleSet(getSupabaseAdmin(getAppLocals(req).env), req.auth!.orgId!, ASSISTANT_TOOL_MODULES).catch((e: unknown) => {
        console.warn(`[ai] org=${req.auth!.orgId} module read failed, module tools withheld: ${e instanceof Error ? e.message : String(e)}`);
        return new Set<never>();
      });
      const allowed = assistantToolsFor(req.auth!.role, req.auth!.sections ?? null, modules);
      if (allowed.length === 0) {
        res.status(403).json(apiError("ai_no_tools", "Ask 360 has no questions for your role's areas yet."));
        return;
      }
      const env = getAppLocals(req).env;
      if (!env.ANTHROPIC_API_KEY) {
        res.status(503).json(apiError("ai_unavailable", "AI is not configured"));
        return;
      }
      const admin = getSupabaseAdmin(env);
      const orgId = req.auth!.orgId!;
      const body = (req.body ?? {}) as { question?: unknown; history?: unknown; page?: unknown };
      // F21 Step 5: the pages `open_view` may open for this person (each page's own surface gate), and the
      // page they are on, for "filter this to 718". Unknown to an older web: absent, and nothing changes.
      const views = assistantViewsFor(req.auth!.role, req.auth!.sections ?? null, modules);
      // D-AIN13: the datasets `query_data` may read for them, each by its own page's gate, the same way.
      const datasets = assistantDatasetsFor(req.auth!.role, req.auth!.sections ?? null, modules);
      // Q-AIN12 (b): and the named permissions that cut a dataset's fields (a load's rate needs
      // `dispatch.load_rates`), from the resolver every named gate asks. It never throws: closed on failure.
      const held = await callerNamedPermissions(req, req.auth!.orgId ?? null, req.auth!.role ?? null);
      // `find_documents` lists only the papers the download route would hand this caller: their role, their
      // section claim, and the org's named grants (SSN-card / passport pictures), the route's own inputs.
      // A failed grants read closes the gated kinds only: no grants is the shipped default, admin keeps all.
      const grants = await loadPermissionGrants(getSupabaseAdmin(getAppLocals(req).env), req.auth!.orgId!).catch(() => ({}));
      const caller = { role: req.auth!.role, claim: req.auth!.sections ?? null, grants };
      const page = typeof body.page === "string" ? body.page.slice(0, 100) : undefined;
      const question = String(body.question ?? "").slice(0, ASSISTANT_QUESTION_MAX).trim();
      // F21 R3a: the conversation so far, trimmed by the one shared rule. Absent from an older web:
      // the question is then answered alone, as before.
      const history = assistantHistoryForRequest(Array.isArray(body.history) ? body.history : undefined);
      if (!question) {
        res.status(400).json(apiError("bad_request", "A question is required"));
        return;
      }
      const userId = req.auth!.userId;
      // F21 R2: the carrier's token limit and the owner's $50 cap, checked before the model is reached.
      const now = new Date();
      const budget = await readAssistantBudget(admin, orgId, now);
      if (!budget.open) {
        console.warn(`[ai] org=${orgId} refused: ${budget.reason}`);
        res.status(429).json(apiError("ai_budget_exhausted", budget.message));
        return;
      }
      // F21 Step 2d: a reader that asks for a stream gets each tool read and the words as they happen
      // (`assistantStreamContract.ts`). Everything that can refuse has refused above, as JSON.
      const streaming = String(req.headers.accept ?? "").includes(ASSISTANT_STREAM_TYPE);
      const send = (e: AssistantStreamEvent) => {
        if (res.writableEnded || res.destroyed) return;
        res.write(encodeAssistantEvent(e));
        // `compression` holds writes until it has enough to deflate; `no-transform` below already
        // keeps it off this response, and a flush is the second lock on the same door.
        (res as unknown as { flush?: () => void }).flush?.();
      };
      if (streaming) {
        res.status(200);
        res.setHeader("Content-Type", `${ASSISTANT_STREAM_TYPE}; charset=utf-8`);
        // `no-transform`: `compression` skips the response (it would buffer the stream to deflate it).
        // `X-Accel-Buffering: no`: a proxy in front (Railway's edge) passes each event straight on.
        res.setHeader("Cache-Control", "no-cache, no-transform");
        res.setHeader("X-Accel-Buffering", "no");
        res.flushHeaders();
      }
      const started = Date.now();
      // A reader who closes the tab mid-answer does not stop it: the model's cost is already spent, and
      // the ledger and the audit row below must still count it.
      const { answer, tools, usage, outcome, links, documents } = await askData(admin, env, orgId, question, allowed, now, history, streaming ? send : undefined, { views, datasets, held, caller, page });
      const latencyMs = Date.now() - started;
      const toolNames = tools.map((t) => t.name);
      console.log(assistantLogLine(orgId, usage, latencyMs, toolNames, outcome));
      const toolCalls = tools.map((t) => ({ name: t.name, ms: t.ms, ok: !t.error }));
      await recordAssistantAnswer(admin, { orgId, userId, usage, latencyMs, tools: toolNames, outcome, requestId: req.requestId, toolCalls });
      await alertAssistantBudget(admin, orgId, { beforeMicroUsd: budget.spentMicroUsd, costMicroUsd: usage.costMicroUsd }, now);
      // The answer and the tools behind it, not only the question (AUDIT P4): on 2026-11-09 the owner
      // asked for nine units' MPG and nobody could see what the assistant had said back, or which tool
      // it had tried. Capped so one long table cannot bloat the audit log; retention stays Q-AI4's.
      await writeAudit(admin, {
        orgId, actorId: userId, action: "ai.ask",
        meta: { question, answer: answer.slice(0, ASSISTANT_ANSWER_MAX), tools, outcome, cost_micro_usd: Math.round(usage.costMicroUsd), history_turns: history.length, request_id: req.requestId ?? null },
      });
      if (streaming) {
        send(outcome === "error" ? { type: "error", message: answer } : { type: "done", answer, pages: assistantAnswerPages(tools, links), links, documents });
        res.end();
        return;
      }
      if (outcome === "error") {
        res.status(503).json(apiError("ai_unavailable", answer));
        return;
      }
      // F21 R4a: the pages behind the answer, as surface keys, for its "Open in …" links. Structured,
      // never parsed out of the model's text (D-AI8). Additive: an older web ignores it. R4b adds
      // `links`, the same pages with the answer's filters; an older web ignores that too, and the new
      // web falls back to `pages` for a page with no link.
      res.json({ answer, pages: assistantAnswerPages(tools, links), links, documents });
    }),
  );

  return router;
}
