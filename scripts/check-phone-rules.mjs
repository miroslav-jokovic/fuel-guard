#!/usr/bin/env node
/**
 * The phone and tablet rules, gated (DESIGN-SYSTEM-CONTRACT.md §9; Maintenance M4, Q-MX6).
 *
 * ── WHY A GATE AND NOT A BROWSER PASS ALONE ───────────────────────────────────────────────────
 * M3's pass at 390 px measured twelve targets under 44 px on the truck's page, every one of them a
 * SHARED control left at its desk size, and the proposal's pass a day earlier measured thirty-one on
 * the Units list. A browser pass finds that once; the next page added to the shop is 36 px again
 * unless something refuses it. Most of §9 is enforced where it is drawn — the touch floor in the
 * primitives, the tab row and the one Back in the shell, each with its tests — so what is left for a
 * static check is what a PAGE can still get wrong. Three things:
 *
 *   1. A column with no `card:` marker (rule 3). A card's three facts are the page's to state; an
 *      unmarked column on a shop page is a card that falls back to every column, five lines a row.
 *   2. A primary verb in `PageHeader`'s actions (rule 2). Below `md` the header scrolls away with
 *      the page; a page's one or two verbs go through `WalkActions`, which draws the header row on a
 *      desk and the bottom bar on a phone from one definition.
 *   3. A hand-sized control (rule 1): a raw `<button>`, `<a>` or `<RouterLink>` given a box under
 *      48 px with no touch branch. The primitives raise themselves under the floor; a hand-written
 *      control does not, which is the whole reason it must say why it is hand-written. A desk-only
 *      control says so where it stands: `ui-adoption: desk-only — <why>`.
 *   4. One table per tab, every table paged (rule 9; proposal §7a.2, the owner's review of 2026-10-28).
 *      A `DataTable` with no `TablePagination` inside it, unless it says why it cannot grow:
 *      `ui-adoption: never-paged — <why>`. And a PAGE that draws more than one `DataTable` where
 *      both can be on screen at once — each has to sit under a `v-if`/`v-else-if`/`v-else`, which is
 *      what a tab panel is. M2's Shop home was five stacked tables and M3's truck page four; both are
 *      tabs now, and this is what keeps the next page from stacking them again.
 *
 * ── WHICH FILES ARE THE SHOP'S ───────────────────────────────────────────────────────────────
 * Derived, never listed: every page a `/shop…` route in `router/routes/*.ts` imports, plus every
 * `@/features/…` or relative `.vue` file those pages import, transitively. A component moved into
 * the shop is checked the day it is imported there, and one moved out stops being checked.
 *
 * `--self-test` runs each detector over a fixture it must flag and one it must pass, and `--check`
 * runs them too before reading the tree, so a detector that stops firing fails the gate.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const WEB_SRC = join(ROOT, "apps/web/src");
const DESK_ONLY = /ui-adoption: desk-only\s+—\s+\S/;

/** Comments out, offsets kept: a commented example must not count, and a line number must still be true. */
export function stripComments(source) {
  const blank = (m) => m.replace(/[^\n]/g, " ");
  return source
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/^[ \t]*\/\/.*$/gm, blank);
}

const lineOf = (source, offset) => source.slice(0, offset).split("\n").length;

/** The text from the bracket at `start` to its partner, inclusive; strings are skipped whole. */
function balanced(source, start) {
  const open = source[start];
  const close = open === "[" ? "]" : open === "{" ? "}" : ")";
  let depth = 0;
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      const end = source.indexOf(ch, i + 1);
      if (end < 0) break;
      i = end;
      continue;
    }
    if (ch === open) depth += 1;
    else if (ch === close && (depth -= 1) === 0) return source.slice(start, i + 1);
  }
  return source.slice(start);
}

/** Rule 3: every column object of a `DataTableColumn[]` array carries `card:`. */
export function unmarkedColumns(relativePath, source) {
  const code = stripComments(source);
  const found = [];
  const ARRAY = /DataTableColumn\[\]\s*(?:=|>\s*\(\s*\(\s*\)\s*=>|=>)\s*\[/g;
  for (const match of code.matchAll(ARRAY)) {
    const start = match.index + match[0].length - 1;
    const array = balanced(code, start);
    for (const object of array.matchAll(/\{\s*key:/g)) {
      const at = start + object.index;
      if (!/\bcard:\s*"(?:title|sentence|meta|status|figure|detail|none)"/.test(balanced(code, at))) found.push(`${relativePath}:${lineOf(code, at)}`);
    }
  }
  return found;
}

/** Rule 2: a primary button in `PageHeader`'s `#actions` slot instead of `WalkActions`. */
export function headerVerbs(relativePath, source) {
  const code = stripComments(source);
  const found = [];
  for (const header of code.matchAll(/<PageHeader\b/g)) {
    const end = code.indexOf("</PageHeader>", header.index);
    if (end < 0) continue;
    const body = code.slice(header.index, end);
    const slot = body.match(/<template\s+(?:#actions|v-slot:actions)\b[\s\S]*?<\/template>/);
    if (!slot) continue;
    for (const button of slot[0].matchAll(/<(?:BaseButton|AppButton)\b[^>]*\svariant="primary"/g))
      found.push(`${relativePath}:${lineOf(code, header.index + slot.index + button.index)}`);
  }
  return found;
}

/** Rule 1: a raw control given a box under 48 px, with no touch branch and no desk-only reason. */
export function handSizedControls(relativePath, source) {
  const code = stripComments(source);
  const found = [];
  const SMALL = /(?:^|\s)(?:h|size|min-h)-(?:[1-9]|10|11)(?:\.5)?(?=\s|$)/;
  for (const tag of code.matchAll(/<(button|a|RouterLink)\b(?:[^>"']|"[^"]*"|'[^']*')*>/g)) {
    const cls = tag[0].match(/\sclass="([^"]*)"/)?.[1] ?? "";
    if (!SMALL.test(cls) || /:class="[^"]*\btouch\b/.test(tag[0])) continue;
    const line = lineOf(code, tag.index);
    const before = source.split("\n").slice(Math.max(0, line - 4), line - 1).join("\n");
    if (!DESK_ONLY.test(before)) found.push(`${relativePath}:${line}`);
  }
  return found;
}

const NEVER_PAGED = /ui-adoption: never-paged\s+—\s+\S/;
const TAG = /<(\/?)([A-Za-z][\w-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;

/** Rule 9a: a `DataTable` with no pager in it and no never-paged reason above it. */
export function unpagedTables(relativePath, source) {
  const code = stripComments(source);
  const found = [];
  for (const open of code.matchAll(/<DataTable\b(?:[^>"']|"[^"]*"|'[^']*')*?(\/?)>/g)) {
    const end = open[1] ? open.index + open[0].length : code.indexOf("</DataTable>", open.index);
    const paged = end > 0 && /<TablePagination\b/.test(code.slice(open.index, end));
    const line = lineOf(code, open.index);
    const before = source.split("\n").slice(Math.max(0, line - 5), line - 1).join("\n");
    if (!paged && !NEVER_PAGED.test(before)) found.push(`${relativePath}:${line}`);
  }
  return found;
}

/**
 * Rule 9b: a page with two tables that can be on screen together (neither under a branch). A table is a
 * `DataTable` written here or any component in `tables` — the names of imported components that draw
 * one, which is how M2's home stacked five: each group was a component.
 */
export function stackedTables(relativePath, source, tables = new Set()) {
  const code = stripComments(source);
  const template = code.indexOf("<template>");
  if (template < 0) return [];
  const stack = [];
  const unbranched = [];
  for (const m of code.slice(template).matchAll(TAG)) {
    const [, closing, name, attrs, selfClosing] = m;
    if (closing) {
      const i = stack.findLastIndex((t) => t.name === name);
      if (i >= 0) stack.length = i;
      continue;
    }
    const branched = /\sv-(?:if|else-if|else)\b/.test(attrs);
    if ((name === "DataTable" || tables.has(name)) && !branched && !stack.some((t) => t.branched)) unbranched.push(template + m.index);
    if (!selfClosing) stack.push({ name, branched });
  }
  return unbranched.length > 1 ? unbranched.slice(1).map((at) => `${relativePath}:${lineOf(code, at)}`) : [];
}

/** The pages `/shop…` routes import, from the route files as written. */
export function shopPages(routeSources) {
  return routeSources.flatMap((source) =>
    stripComments(source).split(/\bpath:\s*"/).slice(1).flatMap((chunk) => {
      const path = chunk.slice(0, chunk.indexOf('"'));
      const page = chunk.match(/import\("@\/pages\/([^"]+\.vue)"\)/)?.[1];
      return path.startsWith("/shop") && page ? [join(WEB_SRC, "pages", page)] : [];
    }),
  );
}

/** Those pages and every feature or relative `.vue` they import, transitively. */
function renderSet(pages) {
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file) || !existsSync(file)) return;
    seen.add(file);
    const code = stripComments(readFileSync(file, "utf8"));
    for (const [, spec] of code.matchAll(/from\s+["']((?:@\/features\/|\.{1,2}\/)[^"']+\.vue)["']/g))
      visit(spec.startsWith("@/") ? join(WEB_SRC, spec.slice(2)) : resolve(dirname(file), spec));
  };
  pages.forEach(visit);
  return [...seen].sort();
}

/**
 * Rule 3 everywhere else (SMALL-SCREENS-PLAN Q-SM6, owner 2026-11-28 "proceed as recommended"): every
 * column of every web table says where it stands on a phone, not only the shop's.
 *
 * WHY: an unmarked table draws a card derived from column order (D-SM3), so Fuel alerts' cards were
 * titled by their severity badge with the date nowhere; and a PARTLY marked table hides every column it
 * did not mark — Broker mail's settings dropped its row button on a phone, Fuel log's declines three
 * columns. Measured 2026-11-28: 99 files carried unmarked columns; the list pages and every partly
 * marked table were marked that day.
 *
 * The rest stand below and may only SHRINK: a file here that is fully marked must leave the list (a
 * stale entry fails), and a file not here with an unmarked column fails. Mark a table when you next
 * touch it, with real rows on a phone, and take it off.
 */
export const CARDLESS_GRANDFATHERED = new Set([
  "apps/web/src/components/files/CertificationHistory.vue",
  "apps/web/src/dev/DesignSystemLabPage.vue",
  "apps/web/src/features/accounting/ActivityTable.vue",
  "apps/web/src/features/accounting/CpmOwnerOperatorTable.vue",
  "apps/web/src/features/accounting/FamilySummaryTable.vue",
  "apps/web/src/features/accounting/FleetMonthTable.vue",
  "apps/web/src/features/accounting/IncomeStatementTable.vue",
  "apps/web/src/features/accounting/cpmTruckColumns.ts",
  "apps/web/src/features/ads/AdsCampaignConcepts.vue",
  "apps/web/src/features/ads/AdsSpendCard.vue",
  "apps/web/src/features/anomalies/AnomalyDetail.vue",
  "apps/web/src/features/chat/compliance/AccessLogTab.vue",
  "apps/web/src/features/chat/compliance/ConversationsTab.vue",
  "apps/web/src/features/chat/compliance/ExportsTab.vue",
  "apps/web/src/features/chat/compliance/HoldsTab.vue",
  "apps/web/src/features/compliance/ExportHistory.vue",
  "apps/web/src/features/devices/ScannersSection.vue",
  "apps/web/src/features/dispatch/LoadExceptionsTable.vue",
  "apps/web/src/features/drugAlcohol/RosterTab.vue",
  "apps/web/src/features/fuelCards/ActiveOverridesPanel.vue",
  "apps/web/src/features/fuelCards/CardEffectiveConfig.vue",
  "apps/web/src/features/fuelCards/CardOperationDrawer.vue",
  "apps/web/src/features/fuelCards/EfsLocationPicker.vue",
  "apps/web/src/features/idle/IdleBurnRatesPanel.vue",
  "apps/web/src/features/ifta/DriverFuelUploadDialog.vue",
  "apps/web/src/features/import/EfsImportDrawer.vue",
  "apps/web/src/features/jobs/FailedJobsCard.vue",
  "apps/web/src/features/permissions/WhoHasAccessTab.vue",
  "apps/web/src/features/reconcile/BuyDisciplineTab.vue",
  "apps/web/src/features/reconcile/BuyingHabitsTable.vue",
  "apps/web/src/features/reconcile/DiscountCaptureTab.vue",
  "apps/web/src/features/reconcile/ExceptionsTab.vue",
  "apps/web/src/features/reconcile/WeeklyBillCard.vue",
  "apps/web/src/features/recruitment/ApplicationInviteCard.vue",
  "apps/web/src/features/recruitment/EmployerInquirySection.vue",
  "apps/web/src/features/recruitment/PspRecordsSection.vue",
  "apps/web/src/features/roster/TruckPapersWidget.vue",
  "apps/web/src/features/roster/VehicleSetupImport.vue",
  "apps/web/src/features/settings/AlertRoutesEditor.vue",
  "apps/web/src/features/settings/FeedFreshnessCard.vue",
  "apps/web/src/features/tolls/TollTagImportDrawer.vue",
  "apps/web/src/features/training/TrainingVideos.vue",
  "apps/web/src/pages/AdsAutomationPage.vue",
  "apps/web/src/pages/AdsOverviewPage.vue",
  "apps/web/src/pages/ChatTeamsPage.vue",
  "apps/web/src/pages/DataSyncPage.vue",
  "apps/web/src/pages/DevicesSettingsPage.vue",
  "apps/web/src/pages/DriverPaperIntakePage.vue",
  "apps/web/src/pages/FleetpalSettingsPage.vue",
  "apps/web/src/pages/McleodFleetsSettingsPage.vue",
  "apps/web/src/pages/RecruitmentTemplatesPage.vue",
  "apps/web/src/pages/VehicleDetailPage.vue",
]);

/** Every `.vue`/`.ts` under apps/web/src that is not a test, for the office-wide rule 3. */
function webFiles(dir = WEB_SRC) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = join(dir, d.name);
    if (d.isDirectory()) return webFiles(p);
    return /\.(vue|ts)$/.test(d.name) && !/\.test\.ts$/.test(d.name) ? [p] : [];
  });
}

/** Office-wide rule 3 against the grandfather list: new unmarked files, and stale entries. */
export function cardlessOutsideList(unmarkedByFile, grandfathered) {
  const fresh = [...unmarkedByFile.entries()].filter(([file]) => !grandfathered.has(file)).flatMap(([, at]) => at);
  const stale = [...grandfathered].filter((file) => !unmarkedByFile.has(file));
  return { fresh, stale };
}

function selfTest() {
  const failures = [];
  const expect = (name, got, want) => {
    if (JSON.stringify(got) !== JSON.stringify(want)) failures.push(`${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  };
  expect("unmarked column flagged", unmarkedColumns("f.vue", `const C: DataTableColumn[] = [\n  { key: "a", label: "A", card: "title" },\n  { key: "b", label: "B" },\n];`), ["f.vue:3"]);
  expect("computed columns read", unmarkedColumns("f.vue", `const C = computed<DataTableColumn[]>(() => [\n  { key: "a", label: "A" },\n]);`), ["f.vue:2"]);
  expect("marked columns pass", unmarkedColumns("f.vue", `const C: DataTableColumn[] = [{ key: "a", label: "A", card: "meta" }, { key: "b", label: "B", card: "none" }];`), []);
  expect("commented column ignored", unmarkedColumns("f.vue", `const C: DataTableColumn[] = [\n  // { key: "x", label: "X" },\n  { key: "a", label: "A", card: "title" },\n];`), []);
  expect("primary header verb flagged", headerVerbs("p.vue", `<PageHeader>\n<template #actions>\n<BaseButton variant="primary" @click="go">Add</BaseButton>\n</template>\n</PageHeader>`), ["p.vue:3"]);
  expect("walk actions pass", headerVerbs("p.vue", `<PageHeader><template #actions><WalkActions :actions="a" /><BaseButton to="/x">Labels</BaseButton></template></PageHeader>`), []);
  expect("hand-sized button flagged", handSizedControls("c.vue", `<template>\n<button type="button" class="inline-flex h-8 px-2">x</button>\n</template>`), ["c.vue:2"]);
  expect("touch branch passes", handSizedControls("c.vue", `<button type="button" class="px-2" :class="touch ? 'h-12' : 'h-8'">x</button><button class="h-8 px-2" :class="touch && 'h-12'">y</button>`), []);
  expect("desk-only reason passes", handSizedControls("c.vue", `<!-- ui-adoption: desk-only — prints a sheet -->\n<button class="h-8">x</button>`), []);
  expect("bare desk-only mark fails", handSizedControls("c.vue", `<!-- ui-adoption: desk-only -->\n<button class="h-8">x</button>`), ["c.vue:2"]);
  expect("unpaged table flagged", unpagedTables("t.vue", `<template>\n<DataTable :rows="r" />\n</template>`), ["t.vue:2"]);
  expect("paged table passes", unpagedTables("t.vue", `<DataTable :rows="r"><template #footer><TablePagination /></template></DataTable>`), []);
  expect("never-paged reason passes", unpagedTables("t.vue", `<!-- ui-adoption: never-paged — a truck has a handful -->\n<DataTable :rows="r" />`), []);
  expect("bare never-paged fails", unpagedTables("t.vue", `<!-- ui-adoption: never-paged -->\n<DataTable :rows="r" />`), ["t.vue:2"]);
  expect("stacked tables flagged", stackedTables("p.vue", `<template>\n<div>\n<DataTable :rows="a" />\n<DataTable :rows="b" />\n</div>\n</template>`), ["p.vue:4"]);
  expect("stacked table components flagged", stackedTables("p.vue", `<template>\n<ListA />\n<ListB />\n</template>`, new Set(["ListA", "ListB"])), ["p.vue:3"]);
  expect("tabbed tables pass", stackedTables("p.vue", `<template><div><DataTable v-if="tab === 'a'" /><template v-else><DataTable :rows="b" /></template></div></template>`), []);
  expect("shop routes only", shopPages([`{ path: "/shop/units", component: () => import("@/pages/UnitsPage.vue") }, { path: "/vehicles", component: () => import("@/pages/VehiclesPage.vue") }`]).map((p) => relative(WEB_SRC, p)), ["pages/UnitsPage.vue"]);
  {
    const got = cardlessOutsideList(new Map([["a.vue", ["a.vue:3"]], ["b.vue", ["b.vue:9"]]]), new Set(["a.vue", "c.vue"]));
    expect("office unmarked outside the list flagged, stale entry flagged", got, { fresh: ["b.vue:9"], stale: ["c.vue"] });
  }
  return failures;
}

const failures = selfTest();
if (process.argv.includes("--self-test")) {
  if (failures.length) {
    console.error(`check-phone-rules: self-test failed\n  ${failures.join("\n  ")}`);
    process.exit(1);
  }
  console.log("check-phone-rules: self-test passed (19 fixtures)");
  process.exit(0);
}

const routeDir = join(WEB_SRC, "router/routes");
const routeSources = readdirSync(routeDir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts")).map((f) => readFileSync(join(routeDir, f), "utf8"));
const pages = shopPages(routeSources);
const files = renderSet(pages);
const findings = { "an unmarked card column (rule 3)": [], "a primary verb in PageHeader, not WalkActions (rule 2)": [], "a hand-sized control under 48 px (rule 1)": [], "a table with no pager (rule 9)": [], "two tables on screen at once — use tabs (rule 9)": [] };
for (const file of files) {
  const source = readFileSync(file, "utf8");
  const at = relative(ROOT, file);
  findings["an unmarked card column (rule 3)"].push(...unmarkedColumns(at, source));
  findings["a primary verb in PageHeader, not WalkActions (rule 2)"].push(...headerVerbs(at, source));
  findings["a hand-sized control under 48 px (rule 1)"].push(...handSizedControls(at, source));
  findings["a table with no pager (rule 9)"].push(...unpagedTables(at, source));
  if (at.startsWith("apps/web/src/pages/")) {
    // The components this page imports that draw a table themselves, by the name the template uses.
    const tables = new Set(
      [...stripComments(source).matchAll(/import\s+(\w+)\s+from\s+["']((?:@\/|\.{1,2}\/)[^"']+\.vue)["']/g)]
        .filter(([, , spec]) => {
          const path = spec.startsWith("@/") ? join(WEB_SRC, spec.slice(2)) : resolve(dirname(file), spec);
          return existsSync(path) && /<DataTable\b/.test(stripComments(readFileSync(path, "utf8")));
        })
        .map(([, name]) => name)
        // A drawer's table is drawn OVER the page, never beside another list on it.
        .filter((name) => !/Drawer$/.test(name)),
    );
    findings["two tables on screen at once — use tabs (rule 9)"].push(...stackedTables(at, source, tables));
  }
}
const unmarkedByFile = new Map();
for (const file of webFiles()) {
  const at = relative(ROOT, file);
  if (files.includes(file)) continue; // the shop's, held to rule 3 with no list above
  const hits = unmarkedColumns(at, readFileSync(file, "utf8"));
  if (hits.length) unmarkedByFile.set(at, hits);
}
const office = cardlessOutsideList(unmarkedByFile, CARDLESS_GRANDFATHERED);
findings["an unmarked card column on an office table (rule 3, Q-SM6)"] = office.fresh;
findings["a CARDLESS_GRANDFATHERED entry that is fully marked now — take it off the list"] = office.stale;
if (failures.length) console.error(`check-phone-rules: self-test failed\n  ${failures.join("\n  ")}`);
const broken = Object.entries(findings).filter(([, list]) => list.length);
for (const [rule, list] of broken) console.error(`check-phone-rules: ${list.length} × ${rule}\n  ${list.join("\n  ")}`);
if (pages.length === 0) console.error("check-phone-rules: no /shop route found — the route parser no longer matches the route files");
if (failures.length || broken.length || pages.length === 0) {
  console.error("See DESIGN-SYSTEM-CONTRACT.md §9 (phone and tablet).");
  process.exit(1);
}
console.log(`check-phone-rules: ${files.length} shop files (${pages.length} pages) meet §9; ${CARDLESS_GRANDFATHERED.size} office tables still owe card marks (Q-SM6)`);
