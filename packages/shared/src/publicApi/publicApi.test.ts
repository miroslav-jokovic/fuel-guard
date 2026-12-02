import { describe, it, expect } from "vitest";
import { driverListItemSchema } from "../rosterContract.js";
import { buildOpenApiV1, V1_DRIVER_COLUMNS, v1DriverSchema, v1ListQuerySchema, V1_RESOURCES } from "./index.js";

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

  it("the OpenAPI document has one path per resource and publishes every object open, so additions never break a strict client", () => {
    const doc = buildOpenApiV1() as { paths: Record<string, unknown>; components: { schemas: Record<string, unknown> } };
    expect(Object.keys(doc.paths).sort()).toEqual(V1_RESOURCES.map((r) => r.path).sort());
    expect(JSON.stringify(doc)).not.toContain('"additionalProperties":false');
    expect(Object.keys(doc.components.schemas)).toEqual(expect.arrayContaining(["Error", "Driver", "DriverList"]));
  });
});
