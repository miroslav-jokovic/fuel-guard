import { writeFileSync } from "node:fs";
import { buildOpenApiV1 } from "@silvicom/shared";

/**
 * Writes the `/v1` OpenAPI document to the path given (INTEGRATION-API-PLAN D-API13). Run through
 * `scripts/api-openapi.mjs` (`pnpm gen:api-openapi` / `pnpm lint:api-compat`), which owns the
 * comparison; this file only produces the document, with a stable key order and a trailing newline.
 */
const target = process.argv[2];
if (!target) throw new Error("usage: tsx src/scripts/apiOpenApi.ts <output.json>");
writeFileSync(target, `${JSON.stringify(buildOpenApiV1(), null, 2)}\n`);
