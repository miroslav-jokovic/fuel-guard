import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express, { type NextFunction, type Request, type Response } from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { closeTestServer } from "../../../testing/httpServer.js";
import { createSupabaseRecorder, expectOrgScoped, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { pdfPageTexts } from "../../../testing/pdfText.js";

/**
 * `POST /api/compliance/cover-sheets` (DRIVER-PAPER-INTAKE-PLAN PI1): the drivers are read from THIS
 * organization only, the sheets come back in the order asked, a driver from anywhere else refuses
 * the whole print, and the section gate is `roster: manage`.
 */
const ORG = "86d6b3ea-4361-4f71-877f-e8373615769b";
const A = "3f2b9c1e-8d4a-4b6f-9e21-5c7a0d1e2f34";
const B = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const T1 = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const R1 = "6f5e4d3c-2b1a-4c9d-8e7f-6a5b4c3d2e1f";
let rec: SupabaseRecorder;
const gates = vi.hoisted(() => [] as Array<[string, string]>);

vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => rec.client }));
vi.mock("../../../lib/appLocals.js", () => ({ getAppLocals: () => ({ env: {} }) }));
vi.mock("../../../middleware/auth.js", () => ({
  requireOrg: (req: Request, _res: Response, next: NextFunction) => {
    req.auth = { userId: "u-1", orgId: ORG, role: "safety_manager", email: "member@example.test" } as Request["auth"];
    next();
  },
  requireSection: (section: string, level: string) => {
    gates.push([section, level]);
    return (_req: Request, _res: Response, next: NextFunction) => next();
  },
}));

async function post(body: unknown, path = "cover-sheets"): Promise<{ status: number; type: string | null; bytes: Buffer }> {
  const { coverSheetsRouter } = await import("./coverSheets.js");
  const app = express();
  app.use(express.json());
  app.use("/api/compliance", coverSheetsRouter());
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  try {
    const port = (server.address() as AddressInfo).port;
    const res = await fetch(`http://127.0.0.1:${port}/api/compliance/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, type: res.headers.get("content-type"), bytes: Buffer.from(await res.arrayBuffer()) };
  } finally {
    await closeTestServer(server);
  }
}

beforeEach(() => {
  rec = createSupabaseRecorder({
    tables: {
      organizations: [{ name: "Silvicom Inc.", operating_hours: { tz: "America/Chicago" } }],
      drivers: [
        { id: A, full_name: "Marko Petrović", employee_id: "E-104", hire_date: "2019-03-01" },
        { id: B, full_name: "Ann Driver", employee_id: null, hire_date: null },
      ],
      vehicles: [{ id: T1, unit_number: "789", vin: "1XKYD49X0LJ123456", plate: "P123456", plate_state: "IL" }],
      trailers: [{ id: R1, unit_number: "R537390", vin: null, plate: null, plate_state: null }],
    },
  });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-07T03:00:00Z")); // 9 p.m. on 11/06 in Chicago
});
afterEach(() => vi.useRealTimers());

describe("POST /api/compliance/cover-sheets", () => {
  it("prints this organization's drivers, in the order asked, dated on the carrier's day", async () => {
    const res = await post({ driverIds: [B, A] });
    expect(res.status).toBe(200);
    expect(res.type).toBe("application/pdf");
    const pages = await pdfPageTexts(res.bytes);
    expect(pages.map((p) => (p.includes("Ann Driver") ? "B" : p.includes("Marko") ? "A" : "?"))).toEqual(["B", "A"]);
    expect(pages[0]).toContain("Printed 11/06/2026");
    expectOrgScoped(rec, ORG);
  }, 30_000); // renders a PDF with embedded fonts and reads it back

  it("is gated on managing the roster, the section a driver's papers belong to", async () => {
    await import("./coverSheets.js").then((m) => m.coverSheetsRouter());
    expect(gates).toContainEqual(["roster", "manage"]);
  });

  it("refuses the whole print when a driver is not on this organization's roster", async () => {
    const res = await post({ driverIds: [A, "11111111-2222-4333-8444-555555555555"] });
    expect(res.status).toBe(404);
  });

  it("refuses a request with no drivers", async () => {
    expect((await post({ driverIds: [] })).status).toBe(400);
  });
});

describe("POST /api/compliance/unit-cover-sheets (UNIT-PAPER-INTAKE-PLAN UPI2)", () => {
  it("prints this organization's trucks, then trailers, then the Company, dated on the carrier's day", async () => {
    const res = await post({ tractorIds: [T1], trailerIds: [R1], company: true }, "unit-cover-sheets");
    expect(res.status).toBe(200);
    expect(res.type).toBe("application/pdf");
    const pages = await pdfPageTexts(res.bytes);
    expect(pages.map((p) => (p.includes("Truck 789") ? "T" : p.includes("Trailer R537390") ? "R" : p.includes("Silvicom Inc.") ? "C" : "?"))).toEqual(["T", "R", "C"]);
    expect(pages[0]).toContain("Printed 11/06/2026");
    expectOrgScoped(rec, ORG);
  }, 30_000);

  it("is gated on managing equipment, the section a unit's papers belong to", async () => {
    await import("./coverSheets.js").then((m) => m.coverSheetsRouter());
    expect(gates).toContainEqual(["equipment", "manage"]);
  });

  it("refuses the whole print when a unit is not in this organization's fleet", async () => {
    rec = createSupabaseRecorder({ tables: { vehicles: [], trailers: [], organizations: [{ name: "x", operating_hours: null }] } });
    expect((await post({ tractorIds: [T1] }, "unit-cover-sheets")).status).toBe(404);
  });

  it("refuses a request that names nothing", async () => {
    expect((await post({}, "unit-cover-sheets")).status).toBe(400);
  });
});

