#!/usr/bin/env node
/**
 * The servers' compiled build (PLATFORM-HARDENING-PROGRAM-PLAN PH-12, D-PH7).
 *
 *   node scripts/build-server.mjs           compile, then import-check the output
 *   node scripts/build-server.mjs --check   the same; exits non-zero on any failure (CI and the image build)
 *
 * WHY. Until now every container ran `node --import tsx`, which compiled the whole API (~2,000 modules) in
 * memory at every start. That cost boot time and resident memory in each container, and it is the loader
 * whose absence in a worker thread broke OCR on Node 24.10 (pageOcr.ts). PH-10's first attempt took staging
 * down when one more such container did not fit in 3.8 GB (platform-hardening-log 2026-11-29). Compiling
 * once, at image build, removes that work from every start.
 *
 * WHY FILE BY FILE, NOT ONE BUNDLE. About 25 modules read a file beside themselves through
 * `new URL("./prompt.v5.md", import.meta.url)` (agent prompts, PDF fonts, packet templates, the OCR worker,
 * buildInfo's migrations and appHttp's web/dist). Merged into one bundle, every one of those paths would point
 * at the bundle's folder and break — some only on the first ad render or the first packet of the day. So each
 * package's `src/` is compiled into a sibling `dist-server/` with the same tree and the same depth, every
 * non-TypeScript file in `src/` is copied beside its module, and every `import.meta.url` path resolves exactly
 * as it does in `src/`. The compiler is the esbuild tsx itself runs, so the emitted JavaScript is what tsx
 * produced in memory before; only the moment of compiling moves.
 *
 * WHAT IT COMPILES. The servers' entry packages (`ENTRY_PACKAGES`) and every workspace package they reach
 * through `workspace:` dependencies — derived from the package.json files, never listed here, so a new
 * workspace dependency is compiled the day it is added. Those packages export `./src/*.ts`, which Node cannot
 * run, so each export also names a `silvicom-server` condition pointing at its `dist-server/` file, and the
 * servers start node with `--conditions=silvicom-server`. Vite, vitest, tsc and Metro do not know that
 * condition and keep reading `src/`. A reached package whose export lacks the condition fails this build by
 * name, rather than failing the container at start.
 *
 * THE IMPORT CHECK. After compiling, every compiled module of the entry packages (minus `scripts/`, fixtures
 * and the two process entries, which start servers) is imported in a child node with the servers' flags. A
 * missing asset that is read at import, a specifier that only tsx could resolve, or a package without the
 * condition fails here, in CI, and not on a server at 01:07.
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = "dist-server";
const CONDITION = "silvicom-server";
/** The packages a server container starts (infra/image/Dockerfile's `app` and `console` targets). */
const ENTRY_PACKAGES = ["@silvicom/api", "@silvicom/admin-api"];
/** What node is started with on the servers (Dockerfile CMD, compose.yml's worker command). */
export const NODE_FLAGS = [`--conditions=${CONDITION}`, "--enable-source-maps"];

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

/** name → directory, for every package under apps/ and packages/ (pnpm-workspace.yaml's globs). */
function workspacePackages() {
  const byName = new Map();
  for (const group of ["apps", "packages"]) {
    for (const entry of readdirSync(join(ROOT, group))) {
      const file = join(ROOT, group, entry, "package.json");
      if (existsSync(file)) byName.set(readJson(file).name, join(ROOT, group, entry));
    }
  }
  return byName;
}

/** The entry packages plus every workspace package they reach through `workspace:` dependencies. */
function reachedPackages(byName) {
  const seen = new Set();
  const visit = (name) => {
    if (seen.has(name)) return;
    const dir = byName.get(name);
    if (!dir) throw new Error(`${name} is not a workspace package`);
    seen.add(name);
    const { dependencies = {} } = readJson(join(dir, "package.json"));
    for (const [dep, spec] of Object.entries(dependencies)) if (String(spec).startsWith("workspace:")) visit(dep);
  };
  ENTRY_PACKAGES.forEach(visit);
  return [...seen].map((name) => ({ name, dir: byName.get(name), entry: ENTRY_PACKAGES.includes(name) }));
}

/** Each export of a reached library must say where its compiled file is, or node would load the .ts. */
function exportProblems({ name, dir }) {
  const { exports } = readJson(join(dir, "package.json"));
  if (!exports) return [`${name}: no "exports" — the server could not resolve it`];
  const problems = [];
  for (const [subpath, target] of Object.entries(exports)) {
    if (typeof target !== "object" || target === null) {
      problems.push(`${name} "${subpath}": export is a bare path; make it { "${CONDITION}": …, "default": … }`);
      continue;
    }
    const src = target.default;
    const want = typeof src === "string" ? src.replace(/^\.\/src\//, `./${OUT}/`).replace(/\.ts$/, ".js") : null;
    if (!want || target[CONDITION] !== want) {
      problems.push(`${name} "${subpath}": needs "${CONDITION}": "${want ?? `./${OUT}/…js`}" ahead of "default"`);
    } else if (Object.keys(target).indexOf(CONDITION) > Object.keys(target).indexOf("default")) {
      problems.push(`${name} "${subpath}": "${CONDITION}" must come before "default" (node takes the first match)`);
    }
  }
  return problems;
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path, out);
    else out.push(path);
  }
  return out;
}

const isTest = (file) => /\.test\.ts$|\.d\.ts$/.test(file);

/** The compiler options that change emitted JavaScript, from the repository's base tsconfig. */
function tsconfigRaw() {
  const { compilerOptions } = readJson(join(ROOT, "tsconfig.base.json"));
  return { compilerOptions: { verbatimModuleSyntax: compilerOptions.verbatimModuleSyntax, target: compilerOptions.target } };
}

async function compile({ dir, entry }) {
  const src = join(dir, "src");
  const out = join(dir, OUT);
  rmSync(out, { recursive: true, force: true });
  const files = walk(src);
  const modules = files.filter((f) => f.endsWith(".ts") && !isTest(f));
  await build({
    // An entry package file by file (the module-relative reads above); a library as ONE file per export, its
    // own modules inlined and every other package left an import — because a library may import a sibling
    // without an extension (capture-engine: `./contracts`, which Metro reads for the driver app), and only a
    // bundler resolves that. Libraries read no file below their own top folder, so the depth still holds.
    ...(entry
      ? { entryPoints: modules, outbase: src, bundle: false }
      : { entryPoints: [join(src, "index.ts")], bundle: true, packages: "external" }),
    outdir: out,
    format: "esm",
    platform: "node",
    target: "node22",
    sourcemap: "linked",
    sourcesContent: false,
    logLevel: "warning",
    tsconfigRaw: tsconfigRaw(),
  });
  let assets = 0;
  for (const file of files) {
    if (file.endsWith(".ts")) continue;
    const to = join(out, relative(src, file));
    mkdirSync(dirname(to), { recursive: true });
    cpSync(file, to);
    assets += 1;
  }
  return { modules: entry ? modules.length : 1, assets };
}

/**
 * What to import, in order. FIRST what the process entries (index.js, worker.js) import, in their own order:
 * the modules have import cycles, and ESM evaluates a cycle from wherever it is entered, so importing them
 * alphabetically fails on reads that never fail from the real entry. The entries themselves are not imported —
 * they listen and take leases. THEN every other module (reached at run time by a dynamic import), minus
 * scripts, fixtures, and worker-thread entries (`workerData` at top level: they run in a thread, not here).
 */
function importable({ dir }) {
  const out = join(dir, OUT);
  const entries = ["index.js", "worker.js"].map((f) => join(out, f)).filter(existsSync);
  const first = entries.flatMap((file) =>
    [...readFileSync(file, "utf8").matchAll(/^import\s+(?:[^"';]*?\s+from\s+)?"(\.[^"]+)";/gm)].map((m) => resolve(dirname(file), m[1])),
  );
  const rest = walk(out)
    .filter((f) => f.endsWith(".js"))
    .filter((f) => !/\/(scripts|testing|__fixtures__|fixtures|__tests__)\//.test(f))
    .filter((f) => !entries.includes(f))
    .filter((f) => !/\bworkerData\b/.test(readFileSync(f, "utf8")));
  return [...new Set([...first, ...rest])].map((f) => pathToFileURL(f).href);
}

function importCheck(urls) {
  // The list goes in a file, never on the command line: 1,451 absolute URLs are ~160 KB on a CI runner's
  // long paths, over Linux's 128 KB limit for ONE argument (MAX_ARG_STRLEN) — node then never starts and
  // says nothing (CI, 2026-11-29). macOS has no such limit, which is why a local run passed.
  const dir = mkdtempSync(join(tmpdir(), "build-server-"));
  const probe = join(dir, "probe.mjs");
  writeFileSync(probe, `
    const urls = ${JSON.stringify(urls)};
    const failed = [];
    for (const url of urls) { try { await import(url); } catch (e) { failed.push(url + "\\n    " + (e && e.message || e)); } }
    if (failed.length) { console.error(failed.join("\\n")); process.exit(1); }
    process.exit(0);`);
  try {
    const run = spawnSync(process.execPath, [...NODE_FLAGS, probe], {
      // Not the repository root: index.js imports dotenv/config, and a local checkout's .env holds real keys.
      cwd: dir,
      encoding: "utf8",
      // An empty environment: importing must not need a secret, and must not reach a real service.
      env: { PATH: process.env.PATH, NODE_ENV: "production", HOME: process.env.HOME ?? "/tmp" },
      timeout: 300_000,
      maxBuffer: 64 * 1024 * 1024,
    });
    const output = `${run.error ? `could not run node: ${run.error.message}\n` : ""}${run.stdout ?? ""}${run.stderr ?? ""}`.trim();
    return { ok: run.status === 0, output: output || `node exited ${run.status ?? run.signal} with no output` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  const t0 = Date.now();
  const packages = reachedPackages(workspacePackages());
  const problems = packages.filter((p) => !p.entry).flatMap(exportProblems);
  if (problems.length) {
    console.error(`[build-server] ${problems.length} export(s) cannot be run compiled:\n  ${problems.join("\n  ")}`);
    process.exit(1);
  }
  for (const pkg of packages) {
    const { modules, assets } = await compile(pkg);
    console.log(`[build-server] ${pkg.name}: ${modules} modules, ${assets} files copied → ${relative(ROOT, join(pkg.dir, OUT))}/`);
  }
  const urls = packages.filter((p) => p.entry).flatMap(importable);
  const check = importCheck(urls);
  if (!check.ok) {
    console.error(`[build-server] import check FAILED:\n${check.output}`);
    process.exit(1);
  }
  console.log(`[build-server] import check: ${urls.length} modules load compiled (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await main();
}
