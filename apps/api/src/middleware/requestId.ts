import { randomUUID } from "node:crypto";
import * as Sentry from "@sentry/node";
import type { NextFunction, Request, RequestHandler, Response } from "express";

/**
 * One id per API request, so the things one request leaves behind can be joined (AIN-0,
 * `docs/plans/architecture/AI-NATIVE-PLATFORM-PLAN.md` D-AIN10, §3 G7).
 *
 * THE GAP THIS CLOSES. Measured 2026-11-28: the API minted no request id at all. An Ask AI answer's
 * usage row (0584), its `ai.ask` audit row and a Sentry error from the same request had nothing in
 * common but a timestamp, so "why did the assistant say that, and why did it take 15 s?" could not be
 * answered from what the request recorded. Now the id is:
 *   · the `X-Request-Id` response header — a person (or the browser's network tab) can quote it;
 *   · a Sentry tag on the request's scope, as `middleware/auth.ts` tags `org_id` and `role`;
 *   · `req.requestId`, which a handler may write next to what it records (Ask AI: 0669's column).
 *
 * WHY IT IS NEVER TAKEN FROM THE CALLER. An inbound `X-Request-Id` would let any client choose the
 * value that later joins audit rows and error reports — a forged id can point an investigation at
 * someone else's request. The id is minted here, always.
 *
 * WHY IT IS NOT A LOG LINE. `requestMetrics.ts` (C7) aggregates on purpose and records no person, org
 * or path id; a per-request line carrying an id would undo that. The id goes only where a request
 * already writes something.
 */
export function requestId(): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const id = randomUUID();
    req.requestId = id;
    res.setHeader("X-Request-Id", id);
    Sentry.setTag("request_id", id);
    next();
  };
}
