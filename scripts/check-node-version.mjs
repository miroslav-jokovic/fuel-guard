#!/usr/bin/env node
// One Node version for the whole repository (2026-12-09). `.nvmrc` holds it — a single major number — and
// everything else either READS it or is checked against it here:
//
//   • GitHub workflows and the shared setup action: `node-version-file: .nvmrc`; a typed `node-version:` fails.
//   • infra/image/Dockerfile: `ARG NODE_VERSION=<N>` (a build argument default cannot read a file) must equal it,
//     and every `FROM node:` line must use `${NODE_VERSION}`.
//   • package.json `engines.node` must be `>=<N>`.
//   • the mail gateway: build.mjs and setup.sh read `.nvmrc` themselves; a literal `node2x` / `nodejs2x.x` fails.
//   • corepack is not used anywhere in CI or the image (Node 25+ no longer bundles it).
//
// Why: before this, the number was typed in ~14 places. Laptops ran 26, CI and the servers 22, the Lambda 24, and
// the Mac mini's shell still put a broken node@22 first — each bump found a different place it had been missed.
// Moving to the next LTS is now: edit .nvmrc, edit the Dockerfile's ARG, run setup.sh for the Lambda runtime.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export function findProblems(files) {
  const problems = [];
  const nvmrc = (files[".nvmrc"] ?? "").trim();
  if (!/^\d+$/.test(nvmrc)) return [`.nvmrc must be one major version number, found "${nvmrc}"`];

  for (const [path, text] of Object.entries(files)) {
    if (!path.startsWith(".github/")) continue;
    text.split("\n").forEach((line, i) => {
      if (/^\s*node-version\s*:/.test(line)) problems.push(`${path}:${i + 1} types a Node version; use \`node-version-file: .nvmrc\``);
      if (/corepack/.test(line) && !/^\s*#/.test(line)) problems.push(`${path}:${i + 1} uses corepack; Node 25+ does not bundle it (use pnpm/action-setup)`);
    });
  }

  const docker = files["infra/image/Dockerfile"] ?? "";
  const arg = docker.match(/^ARG NODE_VERSION=(\S+)$/m);
  if (!arg) problems.push("infra/image/Dockerfile has no `ARG NODE_VERSION=<N>` line");
  else if (arg[1] !== nvmrc) problems.push(`infra/image/Dockerfile ARG NODE_VERSION=${arg[1]} differs from .nvmrc ${nvmrc}`);
  for (const m of docker.matchAll(/^FROM node:(\S+)/gm))
    if (!m[1].startsWith("${NODE_VERSION}")) problems.push(`infra/image/Dockerfile \`FROM node:${m[1]}\` does not use \${NODE_VERSION}`);
  if (/^RUN .*corepack/m.test(docker)) problems.push("infra/image/Dockerfile runs corepack; Node 25+ does not bundle it");

  const engines = JSON.parse(files["package.json"] ?? "{}").engines?.node;
  if (engines !== `>=${nvmrc}`) problems.push(`package.json engines.node is "${engines}", expected ">=${nvmrc}"`);

  if (/target:\s*["']node\d/.test(files["apps/mail-gateway/build.mjs"] ?? "")) problems.push("apps/mail-gateway/build.mjs types its Node target; read .nvmrc");
  if (/nodejs\d+\.x/.test(files["infra/mail-gateway/setup.sh"] ?? "")) problems.push("infra/mail-gateway/setup.sh types a Lambda runtime; use nodejs${NODE_MAJOR}.x");
  return problems;
}

function selfTest() {
  const good = {
    ".nvmrc": "26\n",
    ".github/workflows/a.yml": "      - uses: actions/setup-node@v4\n        with:\n          node-version-file: .nvmrc\n",
    "infra/image/Dockerfile": "ARG NODE_VERSION=26\nFROM node:${NODE_VERSION}-bookworm-slim AS source\n",
    "package.json": JSON.stringify({ engines: { node: ">=26" } }),
    "apps/mail-gateway/build.mjs": "target: `node${v}`,",
    "infra/mail-gateway/setup.sh": 'config_args=(--runtime "nodejs${NODE_MAJOR}.x"',
  };
  const cases = [
    ["a consistent tree passes", good, 0],
    ["a typed workflow version fails", { ...good, ".github/workflows/a.yml": "          node-version: 22\n" }, 1],
    ["corepack in a workflow fails", { ...good, ".github/workflows/a.yml": "        run: corepack enable\n" }, 1],
    ["a Dockerfile ARG that differs fails", { ...good, "infra/image/Dockerfile": "ARG NODE_VERSION=22\nFROM node:${NODE_VERSION}-slim\n" }, 1],
    ["a literal FROM node:22 fails", { ...good, "infra/image/Dockerfile": "ARG NODE_VERSION=26\nFROM node:22-bookworm-slim\n" }, 1],
    ["engines behind .nvmrc fails", { ...good, "package.json": JSON.stringify({ engines: { node: ">=22" } }) }, 1],
    ["a typed gateway target fails", { ...good, "apps/mail-gateway/build.mjs": 'target: "node24",' }, 1],
    ["a typed Lambda runtime fails", { ...good, "infra/mail-gateway/setup.sh": "--runtime nodejs24.x" }, 1],
  ];
  let failed = 0;
  for (const [name, files, want] of cases) {
    const got = findProblems(files).length;
    if (got !== want) { failed++; console.error(`self-test FAILED: ${name} (problems ${got}, expected ${want})`); }
  }
  if (failed) process.exit(1);
  console.log(`check-node-version self-test: ${cases.length} cases pass`);
}

function readTree() {
  const files = {};
  for (const p of [".nvmrc", "package.json", "infra/image/Dockerfile", "apps/mail-gateway/build.mjs", "infra/mail-gateway/setup.sh"])
    files[p] = readFileSync(p, "utf8");
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.ya?ml$/.test(e.name)) files[p] = readFileSync(p, "utf8");
    }
  };
  walk(".github");
  return files;
}

if (process.argv.includes("--self-test")) selfTest();
else {
  const problems = findProblems(readTree());
  for (const p of problems) console.error(p);
  if (problems.length) process.exit(1);
  console.log(`check-node-version: one Node version (${readFileSync(".nvmrc", "utf8").trim()}) everywhere`);
}
