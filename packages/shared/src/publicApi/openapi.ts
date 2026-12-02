import { z } from "zod";
import { v1ErrorSchema, v1ListQuerySchema, v1ListResponseSchema } from "./envelope.js";
import { V1_RESOURCES } from "./resources.js";

/**
 * The OpenAPI 3.1 document for `/v1`, generated from the Zod contracts (INTEGRATION-API-PLAN D-API13).
 *
 * Pure and deterministic, so `scripts/api-openapi.mjs` can write it to `docs/api/openapi.v1.json`
 * and `lint:api-compat` can compare that file with main's. Nothing here is typed by hand that a
 * contract already says: schemas come from `z.toJSONSchema`, paths from `V1_RESOURCES`.
 *
 * ⚠ **Response objects are published OPEN (`additionalProperties` removed).** Zod writes `false` for
 * a plain object, and a partner who validates strictly against that would reject the first field we
 * ADD — while D-API14 promises additions are not breaking. Request inputs keep whatever Zod says.
 */

type Json = Record<string, unknown>;

const ERROR_RESPONSES: Record<string, string> = {
  "400": "The query is not valid (a bad `limit`, `cursor` or `updated_since`).",
  "401": "No token, or a token that is unknown, revoked, expired, or used from an address its allow-list refuses.",
  "403": "The token is valid but its scopes do not include this section.",
  "429": "Too many requests for this token. Wait for `Retry-After` seconds.",
};

/** Drop the keys a component inside OpenAPI must not carry, and open every object (see ⚠ above). */
function clean(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(clean);
  if (schema === null || typeof schema !== "object") return schema;
  const out: Json = {};
  for (const [k, v] of Object.entries(schema as Json)) {
    if (k === "$schema" || k === "$id") continue;
    if (k === "additionalProperties" && v === false) continue;
    out[k] = clean(v);
  }
  return out;
}

function listParameters(): Json[] {
  const query = z.toJSONSchema(v1ListQuerySchema, { io: "output" }) as { properties: Record<string, Json> };
  return Object.entries(query.properties).map(([name, schema]) => {
    const { description, ...rest } = schema;
    return { name, in: "query", required: false, description, schema: rest };
  });
}

export function buildOpenApiV1(): Json {
  const registry = z.registry<{ id: string }>();
  registry.add(v1ErrorSchema, { id: "Error" });
  for (const r of V1_RESOURCES) {
    registry.add(r.item, { id: r.schemaName });
    registry.add(v1ListResponseSchema(r.item), { id: `${r.schemaName}List` });
  }
  const { schemas } = z.toJSONSchema(registry, { io: "output", uri: (id) => `#/components/schemas/${id}` }) as { schemas: Json };

  const errorRef = { $ref: "#/components/schemas/Error" };
  const paths: Json = {};
  for (const r of V1_RESOURCES) {
    paths[r.path] = {
      get: {
        operationId: `list${r.tag}`,
        tags: [r.tag],
        summary: r.summary,
        description:
          "Oldest change first. Keep the newest `updated_at` you have seen and send it as `updated_since` next time to read only what changed.",
        parameters: listParameters(),
        responses: {
          "200": {
            description: "A page of rows.",
            content: { "application/json": { schema: { $ref: `#/components/schemas/${r.schemaName}List` } } },
          },
          ...Object.fromEntries(
            Object.entries(ERROR_RESPONSES).map(([code, description]) => [code, { description, content: { "application/json": { schema: errorRef } } }]),
          ),
        },
      },
    };
  }

  return {
    openapi: "3.1.0",
    info: {
      title: "Silvicom 360 API",
      version: "1",
      description:
        "The stable, versioned API. Within v1 changes are additive only; anything removed is marked deprecated with a Sunset date at least six months ahead first.",
    },
    servers: [{ url: "/v1", description: "Relative to the host you were given: production, or the sandbox." }],
    security: [{ bearerAuth: [] }],
    tags: V1_RESOURCES.map((r) => ({ name: r.tag })),
    paths,
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          description: "An API token from Settings › API access: `s360_live_…` on production, `s360_test_…` in the sandbox.",
        },
      },
      schemas: clean(schemas),
    },
  };
}
