import { describe, expect, it } from "vitest";
import { V1_RESOURCES, buildOpenApiV1 } from "@silvicom/shared";
import { buildApiReference, codeSpans, describeField } from "./apiReference";

describe("the developer portal's reference", () => {
  const reference = buildApiReference();

  it("shows every /v1 resource, in catalogue order", () => {
    expect(reference.map((r) => r.path)).toEqual(V1_RESOURCES.map((r) => `/v1${r.path}`));
  });

  it("shows every field the published spec has for a row, and no other", () => {
    const schemas = (buildOpenApiV1() as { components: { schemas: Record<string, { properties: object }> } }).components.schemas;
    for (const [i, resource] of V1_RESOURCES.entries()) {
      expect(reference[i]!.fields.map((f) => f.name)).toEqual(Object.keys(schemas[resource.schemaName]!.properties));
    }
  });

  it("names the scope a token needs and the module the carrier needs", () => {
    const drivers = reference.find((r) => r.id === "drivers")!;
    expect(drivers.scope).toMatch(/at Read$/);
    expect(drivers.module).toBeNull();
    expect(reference.find((r) => r.id === "loads")!.module).toBe("Dispatch");
  });

  it("lists the paging parameters and the error answers, never the 200", () => {
    const drivers = reference[0]!;
    expect(drivers.parameters.map((p) => p.name)).toEqual(["limit", "cursor", "updated_since"]);
    expect(drivers.errors.map((e) => e.status)).not.toContain("200");
    expect(drivers.errors.map((e) => e.status)).toContain("429");
  });

  it("reads nullable, format and enum out of each JSON Schema shape Zod writes", () => {
    expect(describeField("a", { anyOf: [{ type: "string", format: "date" }, { type: "null" }], description: "d" })).toEqual({
      name: "a", type: "string (date)", nullable: true, values: null, description: "d",
    });
    expect(describeField("b", { type: ["string", "null"] })).toMatchObject({ type: "string", nullable: true });
    expect(describeField("c", { type: "string", enum: ["x", "y"] })).toMatchObject({ nullable: false, values: ["x", "y"] });
  });

  it("splits backtick runs into code without touching the rest", () => {
    expect(codeSpans("Read `fueled_at` first")).toEqual([
      { code: false, text: "Read " },
      { code: true, text: "fueled_at" },
      { code: false, text: " first" },
    ]);
  });
});
