#!/usr/bin/env node
/**
 * Fitness function — every ads model worker's prompt, fixtures and baseline agree (ADS-AGENT-BUILD-WORKFLOW C2,
 * §4R "Claude replay + live eval").
 *
 * A model worker is a prompt pack in `apps/api/src/modules/ads/workers/<worker>/`: `prompt.v<N>.md`, the worker
 * `<worker>.ts` that reads it, `fixtures/*.json` (recorded and planted answers), `baseline.json` (what
 * `pnpm ads:eval <worker> --record` measured) and `<worker>.test.ts` (the CI replay). The replay test proves the
 * recorded answers reach their verdicts; what it cannot see is a recording made under a prompt that is no
 * longer the one in force — then CI replays answers the shipped prompt never produced, stays green, and means
 * nothing. So this gate holds, for every worker:
 *   1. the worker reads its NEWEST prompt file and names that version as `"<worker>@<N>"`;
 *   2. every fixture parses to the shape `agentFixtures.ts` reads, its `name` is its file name, and it was
 *      recorded under that version — a prompt change is a re-record in the same PR;
 *   3. a `model` recording is a real one (no placeholder model, a non-null output), and there is at least one
 *      model and one planted fixture;
 *   4. `baseline.json` was measured under that version over exactly these fixtures;
 *   5. the replay test exists, loads the fixtures, and skips, focuses or defers nothing.
 * `--self-test` plants each violation in a temporary copy and proves the gate refuses it. ORC-I0 adds the playbook
 * replay corpora (`checkPlaybooks`, below).
 */
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const WORKERS = join(ROOT, "apps/api/src/modules/ads/workers");
const PLAYBOOKS = join(ROOT, "apps/api/src/orchestration/playbooks");

/** Every problem with the prompt packs under `dir`, as sentences. */
export function check(dir) {
  const problems = [];
  const workers = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
    .filter((w) => readdirSync(join(dir, w)).some((f) => /^prompt\.v\d+\.md$/.test(f)));
  if (workers.length === 0) problems.push(`no prompt packs found under ${dir}`);
  for (const w of workers) {
    const at = join(dir, w);
    const say = (msg) => problems.push(`${w}: ${msg}`);
    const n = Math.max(...readdirSync(at).flatMap((f) => /^prompt\.v(\d+)\.md$/.exec(f)?.[1] ?? []).map(Number));
    const version = `${w}@${n}`;
    const src = existsSync(join(at, `${w}.ts`)) ? readFileSync(join(at, `${w}.ts`), "utf8") : null;
    if (src === null) say(`${w}.ts is missing`);
    else {
      if (!src.includes(`new URL("./prompt.v${n}.md"`)) say(`${w}.ts does not read prompt.v${n}.md, the newest prompt`);
      if (!src.includes(`"${version}"`)) say(`${w}.ts does not name its prompt version "${version}"`);
    }
    const fxDir = join(at, "fixtures");
    const files = existsSync(fxDir) ? readdirSync(fxDir).filter((f) => f.endsWith(".json")).sort() : [];
    const sources = { model: 0, planted: 0 };
    for (const f of files) {
      let fx;
      try { fx = JSON.parse(readFileSync(join(fxDir, f), "utf8")); } catch { say(`fixtures/${f} is not JSON`); continue; }
      const r = fx.recorded ?? {};
      if (`${fx.name}.json` !== f) say(`fixtures/${f} is named "${fx.name}"`);
      if (typeof fx.about !== "string" || fx.about.length < 10) say(`fixtures/${f} does not say what it is about`);
      if (!fx.input || typeof fx.input !== "object") say(`fixtures/${f} has no input`);
      if (typeof fx.expect !== "string") say(`fixtures/${f} has no expect`);
      if (r.source !== "model" && r.source !== "planted") { say(`fixtures/${f} has no recording source (model or planted)`); continue; }
      sources[r.source] += 1;
      if (r.prompt_version !== version) say(`fixtures/${f} was recorded under ${r.prompt_version}, not ${version} — re-record with pnpm ads:eval ${w} --record`);
      if (r.source === "model" && (!r.model || r.model === "pending" || r.output == null)) say(`fixtures/${f} claims a model recording but holds none`);
    }
    if (sources.model === 0) say("has no model-recorded fixture");
    if (sources.planted === 0) say("has no planted fixture (a defect the judge must refuse)");
    const basePath = join(at, "baseline.json");
    if (!existsSync(basePath)) say("baseline.json is missing — record one with pnpm ads:eval --record");
    else {
      const b = JSON.parse(readFileSync(basePath, "utf8"));
      if (b.prompt_version !== version) say(`baseline.json was measured under ${b.prompt_version}, not ${version}`);
      if (b.fixtures !== files.length || b.asked !== sources.model) say(`baseline.json counts ${b.fixtures} fixtures / ${b.asked} asked; there are ${files.length} / ${sources.model}`);
      if (typeof b.agreement !== "number") say("baseline.json has no agreement");
    }
    const testPath = join(at, `${w}.test.ts`);
    if (!existsSync(testPath)) say(`${w}.test.ts (the replay) is missing`);
    else {
      const t = readFileSync(testPath, "utf8");
      if (!t.includes("loadFixtures(")) say(`${w}.test.ts does not replay the fixtures (no loadFixtures call)`);
      if (/\b(?:it|test|describe)\.(?:skip|only|todo|fails)\b|\bx(?:it|describe)\(/.test(t)) say(`${w}.test.ts skips, focuses or defers a test`);
    }
  }
  return problems;
}

/**
 * The orchestrator playbooks' replay corpora (OPERATIONS-ORCHESTRATOR-PLAN ORC-I0, D-ORC76):
 * `orchestration/playbooks/<playbook>/fixtures/*.json`, exported from production runs by
 * `<playbook>/replay/exportCorpus.ts`. This repository is PUBLIC, so beyond the shape (named for its file, says what
 * it is about, has input and expect, replayed by `<playbook>.replay.test.ts` with nothing skipped) every fixture
 * must say it was anonymised under the corpus's CURRENT anonymisation, and must hold nothing shaped like a UUID, a US
 * phone number other than the corpus's own placeholder, or a position inside the corpus's `NORTH_AMERICA` box (all
 * three read from `<playbook>/replay/corpus.ts`, never restated here). Anonymisation 1 kept the exact latitude and
 * shifted longitude only, so a stop was recoverable (D-ORC112 P1); the position check refuses that class of leak,
 * not just that version. `fixtures/manifest.json` says when the corpus was exported and how many fixtures it holds.
 *
 * A playbook with a prompt pack (`prompt.v<N>.md`, ORC-I1) is an AI worker, and is held like the ads workers:
 *   · its card (`packages/shared/src/ops/playbooks/<playbook>Worker.ts`) names the NEWEST prompt and its version,
 *     and its renderer (`<playbook>/prompt.ts`) reads that file — a newer prompt nobody reads is refused;
 *   · its labelled set (`labels.json`, D-ORC59 (3)) names only would-act fixtures of its own corpus;
 *   · the moment its runtime hands the runner a `worker` (`PlaybookRuntime.worker`, W1's hook, D-ORC62), model recordings made under
 *     the newest prompt (`recordings/*.json`) and a `baseline.json` measured under it must exist. Before that the
 *     worker cannot run, so there is nothing a recording could be of; after it, CI refuses a worker no recording
 *     ties to its prompt — the hole C2 closed for the ads workers.
 */
export function checkPlaybooks(dir) {
  const problems = [];
  const books = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(dir, d.name, "fixtures"))).map((d) => d.name);
  for (const b of books) {
    const at = join(dir, b);
    const say = (msg) => problems.push(`playbook ${b}: ${msg}`);
    const promptNs = readdirSync(at).flatMap((f) => /^prompt\.v(\d+)\.md$/.exec(f)?.[1] ?? []).map(Number);
    if (promptNs.length) problems.push(...checkWorker(dir, b, Math.max(...promptNs)));
    const corpusSrc = existsSync(join(at, "replay/corpus.ts")) ? readFileSync(join(at, "replay/corpus.ts"), "utf8") : "";
    const placeholder = /export const PLACEHOLDER_PHONE = "(\+1\d{10})"/.exec(corpusSrc)?.[1] ?? null;
    const anonVersion = Number(/export const ANONYMISATION_VERSION = (\d+);/.exec(corpusSrc)?.[1] ?? NaN);
    const boxSrc = /export const NORTH_AMERICA = \{ south: (-?[\d.]+), north: (-?[\d.]+), west: (-?[\d.]+), east: (-?[\d.]+) \}/.exec(corpusSrc);
    if (!Number.isFinite(anonVersion) || !boxSrc) say("replay/corpus.ts declares no ANONYMISATION_VERSION or NORTH_AMERICA box (the gate reads both from it)");
    const [south, north, west, east] = boxSrc ? boxSrc.slice(1).map(Number) : [0, 0, 0, 0];
    const files = readdirSync(join(at, "fixtures")).filter((f) => f.endsWith(".json") && f !== "manifest.json").sort();
    if (files.length === 0) say("fixtures/ holds no fixture");
    const manifestPath = join(at, "fixtures", "manifest.json");
    if (!existsSync(manifestPath)) say("fixtures/manifest.json is missing (when the corpus was exported, under which anonymisation)");
    else {
      const m = JSON.parse(readFileSync(manifestPath, "utf8"));
      if (m.anonymisation !== anonVersion) say(`fixtures/manifest.json says anonymisation ${m.anonymisation}, the corpus writes ${anonVersion}`);
      if (m.fixtures !== files.length) say(`fixtures/manifest.json counts ${m.fixtures} fixtures, the folder holds ${files.length}`);
    }
    for (const f of files) {
      const text = readFileSync(join(at, "fixtures", f), "utf8");
      let fx;
      try { fx = JSON.parse(text); } catch { say(`fixtures/${f} is not JSON`); continue; }
      if (`${fx.name}.json` !== f) say(`fixtures/${f} is named "${fx.name}"`);
      if (typeof fx.about !== "string" || fx.about.length < 10) say(`fixtures/${f} does not say what it is about`);
      if (!fx.input || typeof fx.input !== "object") say(`fixtures/${f} has no input`);
      if (typeof fx.expect !== "string") say(`fixtures/${f} has no expect`);
      if (fx.recorded?.source !== "production" || fx.recorded?.anonymisation !== anonVersion) say(`fixtures/${f} is not a production run anonymised under anonymisation ${anonVersion}`);
      if ("exported_at" in (fx.recorded ?? {})) say(`fixtures/${f} repeats exported_at (it belongs in fixtures/manifest.json)`);
      for (const m of text.matchAll(/"lat":\s*(-?[\d.]+),\s*"lng":\s*(-?[\d.]+)/g)) {
        const [lat, lng] = [Number(m[1]), Number(m[2])];
        if (lat >= south && lat <= north && lng >= west && lng <= east) { say(`fixtures/${f} holds a position in North America (${lat}, ${lng}): the repository is public, rotate it`); break; }
      }
      if (/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(text)) say(`fixtures/${f} holds a UUID (the repository is public: pseudonymise it)`);
      const phones = [...text.matchAll(/\+1\d{10}/g)].map((m) => m[0]).filter((p) => p !== placeholder);
      if (phones.length) say(`fixtures/${f} holds a phone number (the repository is public: use the placeholder)`);
    }
    const testPath = join(at, `${b}.replay.test.ts`);
    if (!existsSync(testPath)) say(`${b}.replay.test.ts (the replay) is missing`);
    else {
      const t = readFileSync(testPath, "utf8");
      if (!t.includes("loadFixtures(")) say(`${b}.replay.test.ts does not replay the fixtures (no loadFixtures call)`);
      if (/\b(?:it|test|describe)\.(?:skip|only|todo|fails)\b|\bx(?:it|describe)\(/.test(t)) say(`${b}.replay.test.ts skips, focuses or defers a test`);
    }
  }
  if (books.length === 0) problems.push(`no playbook replay corpus found under ${dir}`);
  return problems;
}

/** The AI-worker half of a playbook (see `checkPlaybooks`'s header), for the newest prompt `n`. */
function checkWorker(dir, b, n) {
  const problems = [];
  const at = join(dir, b);
  const say = (msg) => problems.push(`playbook ${b}: ${msg}`);
  const version = `${b}@${n}`;
  const cardPath = join(ROOT, "packages/shared/src/ops/playbooks", `${b}Worker.ts`);
  const card = existsSync(cardPath) ? readFileSync(cardPath, "utf8") : null;
  if (card === null) say(`has prompt.v${n}.md but no card (packages/shared/src/ops/playbooks/${b}Worker.ts)`);
  else if (!card.includes(`file: "prompt.v${n}.md", version: ${n}`)) say(`its card does not name prompt.v${n}.md, version ${n}, the newest prompt`);
  const renderer = existsSync(join(at, "prompt.ts")) ? readFileSync(join(at, "prompt.ts"), "utf8") : "";
  if (!renderer.includes(`new URL("./prompt.v${n}.md"`)) say(`prompt.ts does not read prompt.v${n}.md, the newest prompt`);
  const labelsPath = join(at, "labels.json");
  if (!existsSync(labelsPath)) say("has no labelled set (labels.json, D-ORC59 (3))");
  else {
    let labels;
    try { labels = JSON.parse(readFileSync(labelsPath, "utf8")); } catch { say("labels.json is not JSON"); labels = null; }
    const kinds = Object.keys(labels?.labels ?? {});
    for (const c of labels?.cases ?? []) {
      const fx = join(at, "fixtures", `${c.fixture}.json`);
      if (!existsSync(fx)) { say(`labels.json case ${c.case} names a fixture that does not exist (${c.fixture})`); continue; }
      if (!/^would_/.test(JSON.parse(readFileSync(fx, "utf8")).expect)) say(`labels.json case ${c.case} labels a fixture the gate held, not one it would act on`);
      if (!kinds.includes(c.label)) say(`labels.json case ${c.case} has a label not in its own list`);
    }
    if (!(labels?.cases ?? []).length) say("labels.json holds no case");
  }
  const runtime = existsSync(join(at, "runtime.ts")) ? readFileSync(join(at, "runtime.ts"), "utf8") : "";
  if (/^\s*worker\s*[:,(]/m.test(runtime)) {
    const recDir = join(at, "recordings");
    const recs = existsSync(recDir) ? readdirSync(recDir).filter((f) => f.endsWith(".json")) : [];
    if (recs.length === 0) say(`its runtime hands the runner a worker, but there is no model recording under ${version} (recordings/)`);
    const labelled = new Set(existsSync(labelsPath) ? (JSON.parse(readFileSync(labelsPath, "utf8")).cases ?? []).map((c) => c.fixture) : []);
    for (const f of recs) {
      const text = readFileSync(join(recDir, f), "utf8");
      const r = JSON.parse(text);
      if (r.prompt_version !== version) say(`recordings/${f} was recorded under ${r.prompt_version}, not ${version}`);
      if (!r.model || r.model === "pending") say(`recordings/${f} claims a model recording but holds none`);
      if (`${r.fixture}.json` !== f || !labelled.has(r.fixture)) say(`recordings/${f} is not a recording of a labelled stop`);
      // The repository is public: a recording is the model's words about an anonymised stop, and must stay that.
      if (/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(text)) say(`recordings/${f} holds a UUID (the repository is public)`);
      if (/\+1\d{10}/.test(text)) say(`recordings/${f} holds a phone number (the repository is public)`);
    }
    const base = join(at, "baseline.json");
    if (!existsSync(base)) say("its runtime hands the runner a worker, but baseline.json is missing");
    else if (JSON.parse(readFileSync(base, "utf8")).prompt_version !== version) say(`baseline.json was not measured under ${version}`);
  }
  return problems;
}

function selfTestPlaybooks() {
  const tmp = mkdtempSync(join(tmpdir(), "playbook-fixtures-"));
  const b = "idling";
  const fresh = () => { rmSync(join(tmp, "p"), { recursive: true, force: true }); cpSync(PLAYBOOKS, join(tmp, "p"), { recursive: true }); return join(tmp, "p"); };
  const first = (d) => readdirSync(join(d, b, "fixtures")).find((f) => f.endsWith(".json") && f !== "manifest.json");
  const edit = (d, rel, fn) => { const p = join(d, b, rel); writeFileSync(p, fn(readFileSync(p, "utf8"))); };
  const cases = [
    ["a real phone number", (d) => edit(d, `fixtures/${first(d)}`, (s) => s.replace(/"about": "/, '"about": "+14709046629 ')), /holds a phone number/],
    ["a UUID", (d) => edit(d, `fixtures/${first(d)}`, (s) => s.replace(/"about": "/, '"about": "7c636caa-f810-4bee-9b69-857c6fc5d7ce ')), /holds a UUID/],
    ["a fixture under an old anonymisation", (d) => edit(d, `fixtures/${first(d)}`, (s) => s.replace('"anonymisation": 2', '"anonymisation": 1')), /not a production run anonymised under anonymisation 2/],
    ["a raw position in North America", (d) => edit(d, `fixtures/${first(d)}`, (s) => s.replace(/"lat": -?[\d.]+,\s*"lng": -?[\d.]+/, '"lat": 41.88, "lng": -87.63')), /holds a position in North America/],
    ["an export time repeated per fixture", (d) => edit(d, `fixtures/${first(d)}`, (s) => s.replace('"source": "production",', '"source": "production", "exported_at": "2026-12-04",')), /repeats exported_at/],
    ["a manifest that miscounts", (d) => edit(d, "fixtures/manifest.json", (s) => s.replace(/"fixtures": \d+/, '"fixtures": 1')), /counts 1 fixtures/],
    ["a fixture whose name is not its file", (d) => edit(d, `fixtures/${first(d)}`, (s) => s.replace(/"name": "[^"]+"/, '"name": "something-else"')), /is named "something-else"/],
    ["a skipped replay", (d) => edit(d, `${b}.replay.test.ts`, (s) => s.replace("it.each(", "it.skip.each(")), /skips, focuses or defers/],
    ["a newer prompt nobody reads", (d) => writeFileSync(join(d, b, "prompt.v99.md"), "prompt"), /prompt\.ts does not read prompt\.v99\.md/],
    ["a labelled case naming no fixture", (d) => edit(d, "labels.json", (s) => s.replace(/"fixture": "[^"]+"/, '"fixture": "no-such-fixture"')), /names a fixture that does not exist/],
    ["a worker wired into the runner with no recording", (d) => rmSync(join(d, b, "recordings"), { recursive: true, force: true }), /hands the runner a worker, but there is no model recording/],
    ["no baseline for the wired worker", (d) => rmSync(join(d, b, "baseline.json")), /baseline\.json is missing/],
    ["a recording under an older prompt", (d) => { const r = readdirSync(join(d, b, "recordings"))[0]; edit(d, `recordings/${r}`, (s) => s.replace(/"prompt_version": "[^"]+"/, '"prompt_version": "idling@1"')); }, /was recorded under idling@1/],
    ["a recording holding a UUID", (d) => { const r = readdirSync(join(d, b, "recordings"))[0]; edit(d, `recordings/${r}`, (s) => s.replace(/"verdict": "/, '"verdict": "7c636caa-f810-4bee-9b69-857c6fc5d7ce ')); }, /recordings\/.* holds a UUID/],
    ["a recording of no labelled stop", (d) => { const r = readdirSync(join(d, b, "recordings"))[0]; edit(d, `recordings/${r}`, (s) => s.replace(/"fixture": "[^"]+"/, '"fixture": "elsewhere"')); }, /is not a recording of a labelled stop/],
  ];
  let failed = 0;
  const clean = checkPlaybooks(fresh());
  if (clean.length) { console.error(`✗ self-test: the real playbook corpora are not clean:\n  ${clean.join("\n  ")}`); failed += 1; }
  for (const [label, plant, want] of cases) {
    const dir = fresh();
    plant(dir);
    const got = checkPlaybooks(dir);
    if (!got.some((p) => want.test(p))) { console.error(`✗ self-test: "${label}" was not refused (got: ${got.join("; ") || "nothing"})`); failed += 1; }
  }
  rmSync(tmp, { recursive: true, force: true });
  if (failed) process.exit(1);
  console.log(`✓ playbook-fixtures self-test — ${cases.length} planted violations each refused, the real corpora clean.`);
}

function selfTest() {
  const tmp = mkdtempSync(join(tmpdir(), "agent-fixtures-"));
  const fresh = () => { rmSync(join(tmp, "w"), { recursive: true, force: true }); cpSync(WORKERS, join(tmp, "w"), { recursive: true }); return join(tmp, "w"); };
  const w = "copywriter";
  const edit = (dir, rel, fn) => { const p = join(dir, w, rel); writeFileSync(p, fn(readFileSync(p, "utf8"))); };
  const firstFixture = (dir) => readdirSync(join(dir, w, "fixtures")).find((f) => f.endsWith(".json"));
  const firstOf = (dir, source) => readdirSync(join(dir, w, "fixtures")).find((f) => JSON.parse(readFileSync(join(dir, w, "fixtures", f), "utf8")).recorded.source === source);
  const cases = [
    ["a newer prompt the worker does not read", (d) => writeFileSync(join(d, w, "prompt.v99.md"), "new"), /does not read prompt\.v99\.md/],
    ["a fixture recorded under an older prompt", (d) => edit(d, `fixtures/${firstFixture(d)}`, (s) => s.replace(/"prompt_version": "[^"]+"/, '"prompt_version": "copywriter@0"')), /recorded under copywriter@0/],
    ["a placeholder model recording", (d) => edit(d, `fixtures/${firstOf(d, "model")}`, (s) => s.replace(/"model": "[^"]+"/, '"model": "pending"')), /claims a model recording but holds none/],
    ["a fixture whose name is not its file", (d) => edit(d, `fixtures/${firstFixture(d)}`, (s) => s.replace(/"name": "[^"]+"/, '"name": "something-else"')), /is named "something-else"/],
    ["a baseline over other fixtures", (d) => edit(d, "baseline.json", (s) => s.replace(/"fixtures": \d+/, '"fixtures": 1')), /baseline\.json counts 1 fixtures/],
    ["no baseline", (d) => rmSync(join(d, w, "baseline.json")), /baseline\.json is missing/],
    ["a skipped replay", (d) => edit(d, `${w}.test.ts`, (s) => s.replace("it.each(", "it.skip.each(")), /skips, focuses or defers/],
    ["no planted fixture", (d) => { for (const f of readdirSync(join(d, w, "fixtures"))) if (f.startsWith("planted-")) rmSync(join(d, w, "fixtures", f)); }, /has no planted fixture/],
  ];
  let failed = 0;
  const clean = check(fresh());
  if (clean.length) { console.error(`✗ self-test: the real packs are not clean:\n  ${clean.join("\n  ")}`); failed += 1; }
  for (const [label, plant, want] of cases) {
    const dir = fresh();
    plant(dir);
    const got = check(dir);
    if (!got.some((p) => want.test(p))) { console.error(`✗ self-test: "${label}" was not refused (got: ${got.join("; ") || "nothing"})`); failed += 1; }
  }
  rmSync(tmp, { recursive: true, force: true });
  if (failed) process.exit(1);
  console.log(`✓ agent-fixtures self-test — ${cases.length} planted violations each refused, the real packs clean.`);
}

if (process.argv.includes("--self-test")) { selfTest(); selfTestPlaybooks(); }
else {
  const problems = [...check(WORKERS), ...checkPlaybooks(PLAYBOOKS)];
  if (problems.length) {
    console.error(`✗ ${problems.length} agent-fixture problem(s):\n  ${problems.join("\n  ")}`);
    process.exit(1);
  }
  console.log("✓ agent fixtures ok — every ads model worker reads its newest prompt, and its fixtures and baseline were recorded under it; every playbook replay corpus is anonymised and replayed.");
}
