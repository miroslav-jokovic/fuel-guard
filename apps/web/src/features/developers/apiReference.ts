import {
  MODULE_LABELS,
  SECTION_LABELS,
  V1_MAX_LIMIT,
  V1_RESOURCES,
  buildOpenApiV1,
  type V1Resource,
} from "@silvicom/shared";

/**
 * The developer portal's reference, DERIVED from the published OpenAPI document (INTEGRATION-API-PLAN
 * API-5, D-API15).
 *
 * ── WHY THE PORTAL READS THE SPEC AND NOT A PAGE OF ITS OWN ─────────────────────────────────────
 * `docs/api/openapi.v1.json` is what a partner's code generator reads and what `lint:api-compat` holds
 * to the additive promise. A portal written by hand beside it would be a second description of the
 * same fields — right on the day it is written, and wrong the first time a field is added and only the
 * contract is edited. So the page builds the same document (`buildOpenApiV1()`, the function the
 * generator calls) and renders it: a field reaches the portal in the merge that adds it, with no edit
 * here. The access line under each resource is read from `V1_RESOURCES` and the shared section and
 * module labels for the same reason — they are what the route's gates enforce.
 */

type Json = Record<string, unknown>;

export interface ReferenceField {
  name: string;
  /** `string`, `integer`, `string (date-time)`, … — the JSON type with its format. */
  type: string;
  nullable: boolean;
  /** The closed set of values, when the database enforces one (published only then). */
  values: readonly string[] | null;
  description: string | null;
}

export interface ReferenceParameter {
  name: string;
  type: string;
  description: string;
}

export interface ReferenceResource {
  /** Anchor id on the page: `drivers`, `load-stops`. */
  id: string;
  /** `GET /v1/drivers`. */
  method: "GET";
  path: string;
  title: string;
  summary: string;
  description: string | null;
  /** "Drivers (roster) at Read" — what a token's scopes must include. */
  scope: string;
  /** The carrier-level module the resource needs switched on, when it needs one. */
  module: string | null;
  parameters: readonly ReferenceParameter[];
  fields: readonly ReferenceField[];
  /** Status codes the operation documents, with their meaning. */
  errors: readonly { status: string; description: string }[];
}

function asObject(value: unknown): Json {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
}

function withFormat(schema: Json): string {
  const type = typeof schema.type === "string" ? schema.type : "value";
  return typeof schema.format === "string" ? `${type} (${schema.format})` : type;
}

/** Reads one property's JSON Schema into what the table shows. Pure. */
export function describeField(name: string, raw: unknown): ReferenceField {
  const schema = asObject(raw);
  let nullable = false;
  let inner: Json = schema;

  if (Array.isArray(schema.anyOf)) {
    const branches = schema.anyOf.map(asObject);
    nullable = branches.some((b) => b.type === "null");
    inner = branches.find((b) => b.type !== "null") ?? {};
  } else if (Array.isArray(schema.type)) {
    nullable = schema.type.includes("null");
    const type = schema.type.find((t) => t !== "null");
    inner = { ...schema, type };
  }

  const values = Array.isArray(inner.enum) ? inner.enum.map(String) : null;
  const description =
    (typeof schema.description === "string" && schema.description) ||
    (typeof inner.description === "string" && inner.description) ||
    null;
  return { name, type: withFormat(inner), nullable, values, description };
}

function scopeLine(resource: V1Resource): string {
  return `${SECTION_LABELS[resource.section]} at Read`;
}

/** The whole reference, in catalogue order. Pure over `buildOpenApiV1()`. */
export function buildApiReference(spec: Json = buildOpenApiV1() as Json): ReferenceResource[] {
  const paths = asObject(spec.paths);
  const schemas = asObject(asObject(spec.components).schemas);

  return V1_RESOURCES.map((resource: V1Resource) => {
    const operation = asObject(asObject(paths[resource.path]).get);
    const item = asObject(schemas[resource.schemaName]);
    const properties = asObject(item.properties);
    const parameters = (Array.isArray(operation.parameters) ? operation.parameters : []).map((p) => {
      const param = asObject(p);
      return {
        name: String(param.name),
        type: withFormat(asObject(param.schema)),
        description: typeof param.description === "string" ? param.description : "",
      };
    });
    const errors = Object.entries(asObject(operation.responses))
      .filter(([status]) => status !== "200")
      .map(([status, response]) => ({ status, description: String(asObject(response).description ?? "") }));

    return {
      id: resource.path.slice(1),
      method: "GET" as const,
      path: `/v1${resource.path}`,
      title: resource.tag,
      summary: resource.summary,
      description: typeof item.description === "string" ? item.description : null,
      scope: scopeLine(resource),
      module: "module" in resource && resource.module ? MODULE_LABELS[resource.module] : null,
      parameters,
      fields: Object.entries(properties).map(([name, schema]) => describeField(name, schema)),
      errors,
    };
  });
}

/** The page-size ceiling, for the limits section — the same constant the contract validates against. */
export const PORTAL_MAX_LIMIT = V1_MAX_LIMIT;

/**
 * Splits changelog and description text on backticks into plain and code runs — the one piece of
 * Markdown `publicApi/changelog.ts` allows, so the page never parses or injects HTML. Pure.
 */
export function codeSpans(text: string): { code: boolean; text: string }[] {
  return text
    .split("`")
    .map((part, i) => ({ code: i % 2 === 1, text: part }))
    .filter((run) => run.text !== "");
}
