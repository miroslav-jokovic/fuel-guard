import { describe, expect, it, vi } from "vitest";
import express, { type NextFunction, type Request, type Response } from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { closeTestServer } from "../../../testing/httpServer.js";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";

/** Q-LW6 (b): the office training list is the safety section's — never a dispatcher's — and org-scoped. */
let role = "safety_manager";
vi.mock("../../../middleware/auth.js", async (orig) => {
  const real = await orig<typeof import("../../../middleware/auth.js")>();
  return {
    ...real,
    requireOrg: (req: Request, _res: Response, next: NextFunction) => {
      req.auth = { userId: "me", orgId: "org-1", role, sections: null } as never;
      next();
    },
  };
});
const rec = createSupabaseRecorder({
  tables: { certifications: [{ subject_id: "u1", training_type: "safety", issued_at: "2025-01-01" }] },
  rpc: { org_member_directory: [{ user_id: "u1", full_name: "Ana", email: null, role: "dispatcher" }, { user_id: "u2", full_name: "Bo", email: null, role: "dispatcher" }] },
});
vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => rec.client }));
vi.mock("../../../lib/appLocals.js", () => ({ getAppLocals: () => ({ env: {} }) }));
const { officeTrainingRouter } = await import("./officeTraining.js");

async function get(): Promise<{ status: number; body: { members?: { userId: string; training: unknown[] }[] } }> {
  const app = express();
  app.use(officeTrainingRouter());
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/office-training`);
    return { status: res.status, body: (await res.json()) as never };
  } finally {
    await closeTestServer(server);
  }
}

describe("GET /office-training", () => {
  it("lists every office person with their current training, org-scoped", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.members?.map((m) => [m.userId, m.training.length])).toEqual([["u1", 1], ["u2", 0]]);
    expectOrgScoped(rec, "org-1");
  });

  it("refuses a dispatcher — the training decides their own approval", async () => {
    role = "dispatcher";
    expect((await get()).status).toBe(403);
    role = "safety_manager";
  });
});
