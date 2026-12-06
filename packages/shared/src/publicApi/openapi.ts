import { z } from "zod";
import { v1ErrorSchema, v1ListQuerySchema, v1ListResponseSchema } from "./envelope.js";
import { V1_ACTIONS, V1_RESOURCES, v1ActionPath, v1ChangeColumn, type V1Resource } from "./resources.js";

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

/** The answers every write adds to the shared ones (the `Idempotency-Key` store, API-4i). */
const WRITE_RESPONSES: Record<string, string> = {
  "400": "The body is not valid, or `Idempotency-Key` is missing.",
  "403": "The token's scopes do not include this section at Write, or the carrier does not have the module switched on.",
  "409": "`idempotency_in_progress`: the first request with this key is still running. Retry after `Retry-After`.",
  "422": "`idempotency_key_reused`: this key was already used for a different request.",
  "503": "The write could not be protected against running twice, so it was not run. Retry with the same key.",
};

const ID_PARAMETER = { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } };

const IDEMPOTENCY_PARAMETER = {
  name: "Idempotency-Key",
  in: "header",
  required: true,
  description:
    "A unique value you choose per write: 1–255 visible characters, no spaces. Sending the same key and body again within 24 hours returns the first answer (with `Idempotent-Replayed: true`) instead of doing it twice.",
  schema: { type: "string", minLength: 1, maxLength: 255, pattern: "^\\S+$" },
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

/** How to sync a list, in the words of its own change column (`changedAt`). */
function listDescription(r: V1Resource): string {
  const col = v1ChangeColumn(r);
  if (col === "updated_at") {
    return "Oldest change first. Keep the newest `updated_at` you have seen and send it as `updated_since` next time to read only what changed.";
  }
  return `Oldest first by \`${col}\`. These rows are written once and never edited, so \`${col}\` is their change time: keep the newest \`${col}\` you have seen and send it as \`updated_since\` next time to read only the new ones.`;
}

export function buildOpenApiV1(): Json {
  const registry = z.registry<{ id: string }>();
  registry.add(v1ErrorSchema, { id: "Error" });
  for (const r of V1_RESOURCES) {
    registry.add(r.item, { id: r.schemaName });
    registry.add(v1ListResponseSchema(r.item), { id: `${r.schemaName}List` });
  }
  for (const a of V1_ACTIONS) {
    registry.add(a.request, { id: a.requestName });
    // A write may answer with a resource's own row (dispatch → `LoadDispatch`): one component, not two.
    if (!registry.has(a.response)) registry.add(a.response, { id: a.responseName });
  }
  const { schemas } = z.toJSONSchema(registry, { io: "output", uri: (id) => `#/components/schemas/${id}` }) as { schemas: Json };

  const errorRef = { $ref: "#/components/schemas/Error" };
  const errors = (table: Record<string, string>): Json =>
    Object.fromEntries(Object.entries(table).map(([code, description]) => [code, { description, content: { "application/json": { schema: errorRef } } }]));
  const paths: Json = {};
  for (const r of V1_RESOURCES) {
    paths[r.path] = {
      get: {
        operationId: `list${r.tag}`,
        tags: [r.tag],
        summary: r.summary,
        description: listDescription(r),
        parameters: listParameters(),
        responses: {
          "200": {
            description: "A page of rows.",
            content: { "application/json": { schema: { $ref: `#/components/schemas/${r.schemaName}List` } } },
          },
          ...errors(ERROR_RESPONSES),
        },
      },
    };
    paths[`${r.path}/{id}`] = {
      get: {
        operationId: `get${r.schemaName}`,
        tags: [r.tag],
        summary: `Get one row of ${r.path.slice(1)} by id`,
        description: "The same row the list returns. 404 for an id this carrier does not have, or one the list would not show.",
        parameters: [ID_PARAMETER],
        responses: {
          "200": { description: "The row.", content: { "application/json": { schema: { $ref: `#/components/schemas/${r.schemaName}` } } } },
          ...errors({ ...ERROR_RESPONSES, "404": "No such row in this carrier." }),
        },
      },
    };
  }

  for (const a of V1_ACTIONS) {
    const tag = V1_RESOURCES.find((r) => r.path === a.resource)!.tag;
    paths[v1ActionPath(a)] = {
      post: {
        operationId: a.operationId,
        tags: [tag],
        summary: a.summary,
        description: a.description,
        parameters: [ID_PARAMETER, IDEMPOTENCY_PARAMETER],
        requestBody: { required: true, content: { "application/json": { schema: { $ref: `#/components/schemas/${a.requestName}` } } } },
        responses: {
          [String(a.status)]: { description: "Done.", content: { "application/json": { schema: { $ref: `#/components/schemas/${a.responseName}` } } } },
          // Shared first, then the writes' wording, then this action's own: the most specific wins a status.
          ...errors({ ...ERROR_RESPONSES, ...WRITE_RESPONSES, ...a.refusals }),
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
