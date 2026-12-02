/**
 * Is the new `/v1` spec a promise-keeping successor of the old one? (INTEGRATION-API-PLAN D-API14.)
 *
 * Pure: two OpenAPI documents and "today" in, a list of problems out. `scripts/api-openapi.mjs`
 * reads main's committed spec and the freshly generated one and fails on any problem;
 * `--self-test` proves every rule below fires.
 *
 * ── WHAT A PARTNER IS PROMISED ───────────────────────────────────────────────────────────────────
 * Additions never break: a new path, a new response field, a new optional parameter. These do:
 *  - an operation or a response field disappears;
 *  - a response field may now hold a type it could not before (e.g. a string that may now be null);
 *  - a response field leaves `required` (a client that reads it finds it absent);
 *  - a query parameter disappears, becomes required, or accepts less than it did (type, enum, bounds).
 * ...unless it was deprecated first. A removal passes only when the old spec already marked it
 * `deprecated: true` with `x-sunset: YYYY-MM-DD` and that day has come. Marking something deprecated
 * needs an `x-sunset` at least SUNSET_MIN_DAYS ahead and a line in `docs/api/CHANGELOG.md` naming it.
 * A breaking change that cannot wait is `/v2`, beside `/v1` — never an edit of `/v1`.
 *
 * ⚠ Narrower than a full JSON-Schema diff on purpose: it checks the shapes `buildOpenApiV1` writes
 * (objects of scalars, nullable via `anyOf`/type arrays, `$ref` to components). A schema construct it
 * does not understand compares as an opaque string, so a change there FAILS rather than passing.
 */

export const SUNSET_MIN_DAYS = 183;
const METHODS = ["get", "put", "post", "patch", "delete"];

const resolve = (doc, s) => {
  const ref = s?.$ref;
  return typeof ref === "string" && ref.startsWith("#/components/schemas/") ? doc.components?.schemas?.[ref.slice(21)] : s;
};

/** The set of things a value of this schema may be, as comparable strings. */
function kinds(s) {
  if (!s || typeof s !== "object") return new Set(["?"]);
  if (typeof s.$ref === "string") return new Set([`ref:${s.$ref}`]);
  if (Array.isArray(s.anyOf)) return new Set(s.anyOf.flatMap((x) => [...kinds(x)]));
  if (Array.isArray(s.type)) return new Set(s.type);
  if (typeof s.type === "string") return new Set([s.type]);
  return new Set([`opaque:${JSON.stringify(s)}`]);
}
const subset = (a, b) => [...a].every((x) => b.has(x));

const dayDiff = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const sunsetPassed = (node, today) => node?.deprecated === true && typeof node["x-sunset"] === "string" && dayDiff(node["x-sunset"], today) >= 0;

/** Problems with things NEWLY marked deprecated: their sunset and their changelog line. */
function checkDeprecation(where, name, oldNode, newNode, today, changelog, out) {
  if (newNode?.deprecated !== true || oldNode?.deprecated === true) return;
  const sunset = newNode["x-sunset"];
  if (typeof sunset !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(sunset)) out.push(`${where}: deprecated without an x-sunset date (YYYY-MM-DD).`);
  else if (dayDiff(today, sunset) < SUNSET_MIN_DAYS) out.push(`${where}: x-sunset ${sunset} is under ${SUNSET_MIN_DAYS} days away.`);
  if (!changelog.includes(name)) out.push(`${where}: deprecated, but docs/api/CHANGELOG.md does not mention \`${name}\`.`);
}

function compareResponseObject(doc0, doc1, s0, s1, where, today, changelog, out, seen) {
  const o0 = resolve(doc0, s0);
  const o1 = resolve(doc1, s1);
  if (!o0 || !o1 || seen.has(where)) return;
  seen.add(where);
  if (o0.type === "array" || o1.type === "array") {
    if (o0.type !== o1.type) out.push(`${where}: changed between a list and a single value.`);
    else compareResponseObject(doc0, doc1, o0.items, o1.items, `${where}[]`, today, changelog, out, seen);
    return;
  }
  const p0 = o0.properties ?? {};
  const p1 = o1.properties ?? {};
  const req1 = new Set(o1.required ?? []);
  for (const [name, f0] of Object.entries(p0)) {
    const at = `${where}.${name}`;
    const f1 = p1[name];
    if (!f1) {
      if (!sunsetPassed(f0, today)) out.push(`${at}: response field removed (deprecate it with an x-sunset first).`);
      continue;
    }
    checkDeprecation(at, name, f0, f1, today, changelog, out);
    if ((o0.required ?? []).includes(name) && !req1.has(name)) out.push(`${at}: response field is no longer always present.`);
    const k0 = kinds(f0);
    const k1 = kinds(f1);
    if (!subset(k1, k0)) out.push(`${at}: may now be ${[...k1].filter((k) => !k0.has(k)).join(", ")} (was ${[...k0].join(" | ")}).`);
    for (const k of k0) {
      if (k.startsWith("ref:") && k1.has(k)) compareResponseObject(doc0, doc1, { $ref: k.slice(4) }, { $ref: k.slice(4) }, k.slice(4).replace("#/components/schemas/", ""), today, changelog, out, seen);
    }
    if (f0.type === "array" || f1.type === "array") compareResponseObject(doc0, doc1, f0, f1, at, today, changelog, out, seen);
  }
}

/** Does `s1` accept every value `s0` accepted? (A query parameter's schema.) */
function narrowedInput(s0, s1) {
  const why = [];
  if (!subset(kinds(s0), kinds(s1))) why.push("type");
  if (Array.isArray(s1.enum) && (!Array.isArray(s0.enum) || !s0.enum.every((v) => s1.enum.includes(v)))) why.push("enum");
  for (const k of ["minimum", "minLength"]) if (s1[k] !== undefined && (s0[k] === undefined || s1[k] > s0[k])) why.push(k);
  for (const k of ["maximum", "maxLength"]) if (s1[k] !== undefined && (s0[k] === undefined || s1[k] < s0[k])) why.push(k);
  if (s1.pattern !== undefined && s1.pattern !== s0.pattern) why.push("pattern");
  if (s1.format !== undefined && s1.format !== s0.format) why.push("format");
  return why;
}

export function compatProblems(oldDoc, newDoc, { today, changelog = "" }) {
  const out = [];
  for (const [path, item0] of Object.entries(oldDoc.paths ?? {})) {
    for (const m of METHODS) {
      const op0 = item0?.[m];
      if (!op0) continue;
      const where = `${m.toUpperCase()} ${path}`;
      const op1 = newDoc.paths?.[path]?.[m];
      if (!op1) {
        if (!sunsetPassed(op0, today)) out.push(`${where}: operation removed (deprecate it with an x-sunset first).`);
        continue;
      }
      checkDeprecation(where, path, op0, op1, today, changelog, out);
      const params1 = new Map((op1.parameters ?? []).map((p) => [`${p.in}:${p.name}`, p]));
      const params0 = new Set((op0.parameters ?? []).map((p) => `${p.in}:${p.name}`));
      for (const p0 of op0.parameters ?? []) {
        const p1 = params1.get(`${p0.in}:${p0.name}`);
        if (!p1) {
          if (!sunsetPassed(p0, today)) out.push(`${where} ?${p0.name}: parameter removed.`);
          continue;
        }
        if (p1.required && !p0.required) out.push(`${where} ?${p0.name}: parameter became required.`);
        const why = narrowedInput(p0.schema ?? {}, p1.schema ?? {});
        if (why.length) out.push(`${where} ?${p0.name}: accepts less than before (${why.join(", ")}).`);
      }
      for (const [key, p1] of params1) if (!params0.has(key) && p1.required) out.push(`${where} ?${p1.name}: new parameter is required.`);
      const seen = new Set();
      for (const [code, r0] of Object.entries(op0.responses ?? {})) {
        const s0 = r0?.content?.["application/json"]?.schema;
        const s1 = op1.responses?.[code]?.content?.["application/json"]?.schema;
        if (s0 && !s1) out.push(`${where} ${code}: response body removed.`);
        else if (s0) compareResponseObject(oldDoc, newDoc, s0, s1, `${where} ${code}`, today, changelog, out, seen);
      }
    }
  }
  return out;
}

// ── Self-test: every rule fires, and an addition passes ────────────────────────────────────────────

function fixture(mut = (d) => d) {
  const doc = {
    paths: {
      "/things": {
        get: {
          parameters: [{ name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 500 } }],
          responses: { "200": { content: { "application/json": { schema: { $ref: "#/components/schemas/ThingList" } } } } },
        },
      },
    },
    components: {
      schemas: {
        Thing: { type: "object", properties: { id: { type: "string" }, name: { type: "string" }, gone: { type: "string", deprecated: true, "x-sunset": "2026-01-01" } }, required: ["id", "name", "gone"] },
        ThingList: { type: "object", properties: { data: { type: "array", items: { $ref: "#/components/schemas/Thing" } } }, required: ["data"] },
      },
    },
  };
  return mut(structuredClone(doc)) ?? doc;
}

export function selfTest() {
  const today = "2026-12-02";
  const base = fixture();
  const cases = [
    ["an addition", (d) => { d.components.schemas.Thing.properties.extra = { type: "string" }; d.paths["/more"] = { get: {} }; }, 0],
    ["removing a sunset field", (d) => { delete d.components.schemas.Thing.properties.gone; }, 0],
    ["removing an operation", (d) => { delete d.paths["/things"]; }, 1],
    ["removing a field", (d) => { delete d.components.schemas.Thing.properties.name; }, 1],
    ["a field may now be null", (d) => { d.components.schemas.Thing.properties.name = { anyOf: [{ type: "string" }, { type: "null" }] }; }, 1],
    ["a field no longer required", (d) => { d.components.schemas.Thing.required = ["id", "gone"]; }, 1],
    ["a parameter removed", (d) => { d.paths["/things"].get.parameters = []; }, 1],
    ["a lower maximum", (d) => { d.paths["/things"].get.parameters[0].schema.maximum = 100; }, 1],
    ["a parameter made required", (d) => { d.paths["/things"].get.parameters[0].required = true; }, 1],
    ["a new required parameter", (d) => { d.paths["/things"].get.parameters.push({ name: "x", in: "query", required: true, schema: { type: "string" } }); }, 1],
    ["a deprecation too soon and unlogged", (d) => { Object.assign(d.components.schemas.Thing.properties.name, { deprecated: true, "x-sunset": "2027-01-01" }); }, 2],
  ];
  const failures = [];
  for (const [label, mut, want] of cases) {
    const got = compatProblems(base, fixture((d) => { mut(d); return d; }), { today });
    if (got.length !== want) failures.push(`${label}: expected ${want} problem(s), got ${got.length}${got.length ? ` — ${got.join(" / ")}` : ""}`);
  }
  const logged = fixture((d) => { Object.assign(d.components.schemas.Thing.properties.name, { deprecated: true, "x-sunset": "2027-07-01" }); return d; });
  const ok = compatProblems(base, logged, { today, changelog: "- `name` is deprecated" });
  if (ok.length) failures.push(`a proper deprecation: expected 0 problems, got ${ok.join(" / ")}`);
  return { cases: cases.length + 1, failures };
}
