import { beforeEach, describe, expect, it, vi } from "vitest";
import express, { type NextFunction, type Request, type Response } from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery, type RecorderFixture, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../../testing/httpServer.js";

/**
 * `/api/maintenance/inventory/items` — saved equipment items (EI2, 0688).
 *
 * 0688's matrix owns what the database refuses. What is left is the translation:
 *   · the list counts each item's pieces and hides archived items unless asked;
 *   · a write sends only the columns it was given, archiving sets `archived_at`;
 *   · each refusal arrives as a sentence and the right status — a name or model code already taken
 *     (told apart by the index's NAME), a type change under pieces, a delete of an item in use;
 *   · every query is org-filtered, because the service role bypasses RLS.
 */

const ORG = "org-1";
const USER = "user-1";
const ITEM = "11111111-1111-4111-8111-111111111111";
const ARCHIVED = "22222222-2222-4222-8222-222222222222";
const TYPE = "33333333-3333-4333-8333-333333333333";

let rec: SupabaseRecorder;
const audit = vi.hoisted(() => ({ writeAudit: vi.fn(async (_admin: unknown, _entry: Record<string, unknown>) => true) }));
vi.mock("../../../lib/audit.js", () => audit);
vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => rec.client }));
vi.mock("../../../lib/appLocals.js", () => ({ getAppLocals: () => ({ env: {} }) }));
vi.mock("../../../middleware/auth.js", () => ({
  requireAuth: (req: Request, _res: Response, next: NextFunction) => {
    req.auth = { userId: USER, orgId: ORG, role: "technician", email: "shop@example.test" };
    next();
  },
  requireOrg: (_req: Request, _res: Response, next: NextFunction) => next(),
  requireRole: () => (_req: Request, _res: Response, next: NextFunction) => next(),
  requireSection: () => (_req: Request, _res: Response, next: NextFunction) => next(),
  requireAnySection: () => (_req: Request, _res: Response, next: NextFunction) => next(),
}));

const { inventoryItemsRouter } = await import("./inventoryItems.js");

async function withServer<T>(fn: (base: string) => Promise<T>): Promise<T> {
  const app = express();
  app.use(express.json());
  app.use("/api/maintenance/inventory/items", inventoryItemsRouter());
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  try {
    return await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await closeTestServer(server);
  }
}
const call = (base: string, path: string, method = "GET", body?: unknown) =>
  fetch(`${base}/api/maintenance/inventory/items${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (res: Awaited<ReturnType<typeof fetch>>): Promise<any> => res.json();

const item = (over: Record<string, unknown> = {}) => ({
  id: ITEM, org_id: ORG, asset_type_id: TYPE, name: "TCL 8189R Tablet", manufacturer: "TCL", model: "TCL8189R",
  default_cost: "1.00", warranty_months: 12, vendor: null, tac: "01679000", notes: null, archived_at: null,
  asset_types: { name: "Tablet" }, ...over,
});
const ITEMS = [item(), item({ id: ARCHIVED, name: "Old tablet", tac: null, archived_at: "2026-11-01T00:00:00Z" })];
const archivedFilter = (q: RecordedQuery) => q.ops.some((o) => o.method === "is" && o.args[0] === "archived_at");

function recorder(over: Record<string, RecorderFixture> = {}) {
  return createSupabaseRecorder({
    tables: {
      equipment_items: (q) => (q.write ? [item()] : ITEMS.filter((i) => !archivedFilter(q) || i.archived_at === null)),
      inventory_assets: [{ item_id: ITEM }, { item_id: ITEM }, { item_id: ARCHIVED }],
      ...over,
    },
  });
}

beforeEach(() => {
  audit.writeAudit.mockClear();
});

describe("GET /items", () => {
  it("lists live items with their piece counts, org-scoped", async () => {
    rec = recorder();
    await withServer(async (base) => {
      const res = await call(base, "/");
      const body = await json(res);
      expect(res.status).toBe(200);
      expect(body.items).toHaveLength(1);
      expect(body.items[0]).toMatchObject({ name: "TCL 8189R Tablet", defaultCost: 1, warrantyMonths: 12, tac: "01679000", archived: false, pieces: 2, assetTypeName: "Tablet" });
    });
    expectOrgScoped(rec, ORG);
  });

  it("includes archived items when asked", async () => {
    rec = recorder();
    await withServer(async (base) => {
      const body = await json(await call(base, "/?includeArchived=true"));
      expect(body.items.map((i: { archived: boolean }) => i.archived)).toEqual([false, true]);
    });
  });
});

describe("POST /items", () => {
  it("creates an item, sends only what was given, and audits it", async () => {
    rec = recorder();
    await withServer(async (base) => {
      const res = await call(base, "/", "POST", { assetTypeId: TYPE, name: "TCL 8189R Tablet (AT&T)", defaultCost: 1, warrantyMonths: 12 });
      expect(res.status).toBe(201);
    });
    const write = rec.writes().find((q) => q.table === "equipment_items");
    expect(write?.write?.payload).toEqual({ org_id: ORG, asset_type_id: TYPE, name: "TCL 8189R Tablet (AT&T)", default_cost: 1, warranty_months: 12, created_by: USER });
    expect(audit.writeAudit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "maintenance.equipment_item_created" }));
    expectOrgScoped(rec, ORG);
  });

  it("refuses a name already taken with a sentence (409)", async () => {
    rec = recorder({ equipment_items: { data: [], writeError: { code: "23505", message: 'duplicate key value violates unique constraint "idx_equipment_items_name"' } } });
    await withServer(async (base) => {
      const res = await call(base, "/", "POST", { assetTypeId: TYPE, name: "TCL 8189R Tablet" });
      expect(res.status).toBe(409);
      expect((await json(res)).error.code).toBe("duplicate_item");
    });
  });

  it("tells a model code already taken apart from a name (409)", async () => {
    rec = recorder({ equipment_items: { data: [], writeError: { code: "23505", message: 'duplicate key value violates unique constraint "idx_equipment_items_tac"' } } });
    await withServer(async (base) => {
      const res = await call(base, "/", "POST", { assetTypeId: TYPE, name: "Another", tac: "01679000" });
      expect(res.status).toBe(409);
      expect((await json(res)).error.code).toBe("duplicate_item_tac");
    });
  });

  it("refuses a malformed model code before the database (400)", async () => {
    rec = recorder();
    await withServer(async (base) => {
      expect((await call(base, "/", "POST", { assetTypeId: TYPE, name: "X", tac: "0167" })).status).toBe(400);
    });
    expect(rec.writes()).toHaveLength(0);
  });
});

describe("PATCH /items/:id", () => {
  it("archiving sets archived_at, org-scoped", async () => {
    rec = recorder();
    await withServer(async (base) => {
      expect((await call(base, `/${ITEM}`, "PATCH", { archived: true })).status).toBe(200);
    });
    const payload = rec.writes().find((q) => q.table === "equipment_items")?.write?.payload as Record<string, unknown>;
    expect(typeof payload.archived_at).toBe("string");
    expectOrgScoped(rec, ORG);
  });

  it("a type change under pieces is refused with what to do (409)", async () => {
    rec = recorder({ equipment_items: { data: [], writeError: { code: "23503", message: 'update or delete on table "equipment_items" violates foreign key constraint "inventory_assets_item_fk"' } } });
    await withServer(async (base) => {
      const res = await call(base, `/${ITEM}`, "PATCH", { assetTypeId: TYPE });
      expect(res.status).toBe(409);
      expect((await json(res)).error.code).toBe("item_type_in_use");
    });
  });
});

describe("DELETE /items/:id", () => {
  it("an item in use is refused and pointed at Archive (409)", async () => {
    rec = recorder({ equipment_items: { data: [], writeError: { code: "23001", message: "restrict violation" } } });
    await withServer(async (base) => {
      const res = await call(base, `/${ITEM}`, "DELETE");
      expect(res.status).toBe(409);
      const body = await json(res);
      expect(body.error.code).toBe("item_in_use");
      expect(body.error.message).toMatch(/Archive/);
    });
  });

  it("an unused item is deleted, org-scoped", async () => {
    rec = recorder();
    await withServer(async (base) => {
      expect((await call(base, `/${ARCHIVED}`, "DELETE")).status).toBe(200);
    });
    expectOrgScoped(rec, ORG);
  });
});
