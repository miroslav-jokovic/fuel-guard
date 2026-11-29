import type { AddressInfo } from "node:net";
import express from "express";
import { describe, expect, it } from "vitest";
import { closeTestServer } from "../testing/httpServer.js";
import { requestId } from "./requestId.js";

/** AIN-0: one id per request, minted here, never the caller's (see the middleware's header). */
describe("requestId", () => {
  it("mints a fresh id per request, sets the header and req.requestId, and ignores a caller's id", async () => {
    const app = express();
    app.use(requestId());
    app.get("/x", (req, res) => { res.json({ seen: req.requestId }); });
    const server = app.listen(0);
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/x`;
      const a = await fetch(url, { headers: { "X-Request-Id": "forged-by-the-caller" } });
      const b = await fetch(url);
      const idA = a.headers.get("x-request-id");
      expect(idA).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(((await a.json()) as { seen: string }).seen).toBe(idA);
      expect(idA).not.toBe("forged-by-the-caller");
      expect(b.headers.get("x-request-id")).not.toBe(idA);
    } finally {
      await closeTestServer(server);
    }
  });
});
