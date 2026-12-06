import { describe, it, expect } from "vitest";
import { driverListItemSchema } from "../rosterContract.js";
import { LOAD_DISPATCH_CHANNELS, type LoadDispatch } from "../loadDispatchContract.js";
import {
  buildOpenApiV1,
  toV1LoadDispatch,
  V1_ACTIONS,
  v1ActionPath,
  V1_DRIVER_COLUMNS,
  v1DriverSchema,
  v1ListQuerySchema,
  V1_LOAD_DISPATCH_COLUMNS,
  v1LoadDispatchSchema,
  V1_RESOURCES,
} from "./index.js";

describe("/v1 contracts", () => {
  it("the driver row is derived from the roster's row: every field it shares has the roster's name", () => {
    const roster = new Set(Object.keys(driverListItemSchema.shape));
    const added = Object.keys(v1DriverSchema.shape).filter((k) => !roster.has(k));
    expect(added).toEqual(["updated_at"]);
    expect(V1_DRIVER_COLUMNS.split(", ").sort()).toEqual(Object.keys(v1DriverSchema.shape).sort());
  });

  it("does not publish our login plumbing", () => {
    for (const k of ["user_id", "app_access_enabled", "identity_source"]) expect(k in v1DriverSchema.shape).toBe(false);
  });

  it("list query: default 100, at most 500, and updated_since must name its zone", () => {
    expect(v1ListQuerySchema.parse({})).toEqual({ limit: 100 });
    expect(v1ListQuerySchema.safeParse({ limit: "501" }).success).toBe(false);
    expect(v1ListQuerySchema.safeParse({ updated_since: "2026-12-01T00:00:00" }).success).toBe(false);
    expect(v1ListQuerySchema.parse({ updated_since: "2026-12-01T00:00:00-06:00", limit: "5" })).toMatchObject({ limit: 5 });
  });

  it("the OpenAPI document has a list and a by-id path per resource, one path per action, and publishes every object open", () => {
    const doc = buildOpenApiV1() as { paths: Record<string, unknown>; components: { schemas: Record<string, unknown> } };
    const expected = [...V1_RESOURCES.flatMap((r) => [r.path, `${r.path}/{id}`]), ...V1_ACTIONS.map(v1ActionPath)];
    expect(Object.keys(doc.paths).sort()).toEqual(expected.sort());
    expect(JSON.stringify(doc)).not.toContain('"additionalProperties":false');
    expect(Object.keys(doc.components.schemas)).toEqual(expect.arrayContaining(["Error", "Driver", "DriverList"]));
  });

  it("every write documents its required Idempotency-Key header", () => {
    const doc = buildOpenApiV1() as { paths: Record<string, { post?: { parameters: { name: string; in: string; required: boolean }[] } }> };
    for (const a of V1_ACTIONS) {
      expect(doc.paths[v1ActionPath(a)]?.post?.parameters).toContainEqual(expect.objectContaining({ name: "Idempotency-Key", in: "header", required: true }));
    }
  });

  it("a dispatch maps to the /v1 spelling without our principal or the driver's name", () => {
    const d: LoadDispatch = {
      id: "i", loadId: "l", driverId: "d", driverName: "Pat", sentBy: "u", sentAt: "2026-12-04T00:00:00Z",
      channel: LOAD_DISPATCH_CHANNELS[0], outcome: "not_sent", outcomeReason: "sms_not_configured", body: "b",
    };
    const v1 = toV1LoadDispatch(d);
    expect(Object.keys(v1).sort()).toEqual(Object.keys(v1LoadDispatchSchema.shape).sort());
    expect(v1).toMatchObject({ load_id: "l", driver_id: "d", outcome_reason: "sms_not_configured" });
  });

  it("the dispatch list reads back exactly what the write answers: one LoadDispatch component, synced by sent_at", () => {
    const doc = buildOpenApiV1() as { paths: Record<string, { get?: { description: string } }>; components: { schemas: Record<string, unknown> } };
    const write = V1_ACTIONS.find((a) => a.operationId === "dispatchLoad")!;
    const list = V1_RESOURCES.find((r) => r.path === "/load-dispatches")!;
    expect(list.item).toBe(write.response);
    expect(Object.keys(doc.components.schemas).filter((k) => k === "LoadDispatch")).toHaveLength(1);
    expect(doc.paths["/load-dispatches"]?.get?.description).toContain("`sent_at`");
    expect(V1_LOAD_DISPATCH_COLUMNS.split(", ").sort()).toEqual(Object.keys(v1LoadDispatchSchema.shape).sort());
  });
});
