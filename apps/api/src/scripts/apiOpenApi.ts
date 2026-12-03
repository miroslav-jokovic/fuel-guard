import { writeFileSync } from "node:fs";
import { buildOpenApiV1, renderV1ChangelogMarkdown } from "@silvicom/shared";

/**
 * Writes the `/v1` OpenAPI document to the first path given, and the changelog (API-5: generated from
 * `publicApi/changelog.ts`, the copy the portal renders) to the second (INTEGRATION-API-PLAN D-API13). Run through
 * `scripts/api-openapi.mjs` (`pnpm gen:api-openapi` / `pnpm lint:api-compat`), which owns the
 * comparison; this file only produces the document, with a stable key order and a trailing newline.
 */
const [target, changelogTarget] = process.argv.slice(2);
if (!target || !changelogTarget) throw new Error("usage: tsx src/scripts/apiOpenApi.ts <openapi.json> <CHANGELOG.md>");
writeFileSync(target, `${JSON.stringify(buildOpenApiV1(), null, 2)}\n`);
writeFileSync(changelogTarget, renderV1ChangelogMarkdown());
