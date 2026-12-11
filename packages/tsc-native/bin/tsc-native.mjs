#!/usr/bin/env node
/**
 * `tsc-native` — TypeScript 7's `tsc`, the native (Go) compiler, under a name that cannot collide with
 * TypeScript 6's `tsc` (CI-FEEDBACK-LOOP-V2-PLAN D-CIF8).
 *
 * WHY A PACKAGE OF ITS OWN. TypeScript 7 ships as the npm package `typescript`, and its bin is `tsc`, the same
 * name TypeScript 6's bin has. Installed beside 6 under an alias in the same package, pnpm links ONE `tsc` into
 * `node_modules/.bin` and it picked 7 (tried 2026-12-11 at the root): every script that runs a bare `tsc`
 * there would silently have changed compiler. In this package 7 is the only TypeScript, and the bin the
 * backend workspaces call is named `tsc-native`, so their `tsc` stays 6.
 *
 * WHY 6 STAYS AT ALL. TypeScript 7 does not ship the JavaScript compiler API that `require("typescript")` gave
 * (its main export is `{ version, versionMajorMinor }`; the new API is under `typescript/unstable/*`).
 * typescript-eslint (peer `typescript <6.1.0` at 8.75, 2026-12-11), vue-tsc, Expo and three of our own
 * gates — check-function-size.mjs, check-vehicle-status.mjs, ui-system-inventory.mjs — parse with that API.
 * So 7 only type-checks; everything that reads TypeScript as a library keeps reading 6. This is a two-version
 * transition, not a destination: it ends when typescript-eslint accepts 7 and those three gates parse without
 * the old API, and then this package goes and `typescript` itself moves to 7 (D-CIF8 says what to check).
 *
 * The launcher is the package's own `bin.tsc`, read from its package.json (TypeScript 7's `exports` does not
 * expose `bin/` as a subpath), imported in this process so argv, cwd and the exit code pass straight through.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const manifestPath = require.resolve("typescript-native/package.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
await import(pathToFileURL(join(dirname(manifestPath), manifest.bin.tsc)).href);
