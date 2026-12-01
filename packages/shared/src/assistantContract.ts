import { resolveSectionAccess, type AppSection, type SectionAccess, type SectionClaim } from "./auth.js";
import type { UserRole } from "./constants.js";
import { moduleEnabled, type ModuleKey, type ModuleSet } from "./entitlements.js";
import { ASSISTANT_VIEW_SURFACES, assistantViewsFor } from "./assistantViews.js";
import { ASSISTANT_DATASET_MODULES, assistantDatasetsFor } from "./assistantDatasets.js";
import { FILE_SECTIONS } from "./fileSections.js";

/**
 * Which assistant tools a caller may use (F21 R5; PLAN.md D-AI1/D-AI3; owner's rulings 2026-11-10).
 *
 * ── THE RULE (Q-AI2, Q-AI5 as ruled) ──────────────────────────────────────────────────────────────
 * "AI will be related to their features and they will not be able to see whatever they want … others
 * need to see what is already regulated by permissions." So every tool declares the section(s) its
 * data belongs to, and a caller's tool list is the tools whose every requirement their access meets —
 * asked through `resolveSectionAccess`, the one function every request-time check in the product asks,
 * with the org's overrides on the caller's token. Admin gets everything because the matrix says so;
 * accounting data reaches admin, accountant and the read-only auditor because the matrix says that too. No role list
 * is written anywhere in this file, which is the point: a hand list beside the matrix is the
 * `session.canManage` workaround CLAUDE.md names.
 *
 * ── WHERE EACH SECTION COMES FROM ────────────────────────────────────────────────────────────────
 * Each requirement is the gate of the PAGE the tool's figure comes from (its surface in
 * `surfaceCatalogue.ts`, and that page's API route), so the assistant can never answer what the page
 * would refuse. `fleet_roster` counts drivers (Drivers, roster) AND trucks and trailers (Vehicles,
 * equipment), so it needs both.
 *
 * The model is shown only the tools in the list (it cannot call or mention one it does not have), and
 * the API checks the same list again before running any call (defence in depth).
 */

/**
 * What a tool needs: a section level from the matrix, or a MODULE the carrier has bought.
 *
 * The module kind arrived with the first dispatch tool (F21 R6b, 2026-11-10). `/api/livemap/*` and the
 * loads router refuse a carrier without Dispatch (`requireModule("dispatch")`, D55) BEFORE asking
 * the section, so a dispatch tool declared on the section alone would answer, for a carrier that
 * never bought Dispatch, a question its own page refuses. The fuel, safety, roster, equipment and
 * accounting pages carry no module gate, so their tools declare none. A tool declares exactly the
 * gates its page's route carries; nothing more, nothing less.
 */
export type ToolRequirement =
  | { section: AppSection; level: Exclude<SectionAccess, "none"> }
  | { module: ModuleKey };

const view = (section: AppSection): ToolRequirement => ({ section, level: "view" });
const bought = (module: ModuleKey): ToolRequirement => ({ module });

/** Every assistant tool and what it needs. The API's tool definitions must match these names exactly. */
export const ASSISTANT_TOOL_ACCESS = {
  // Fuel pages: Fuel log, Fuel costs, Findings/Alerts, Fuel cards, Odometer mismatches — all `section("fuel")`.
  // The Dashboard's non-money figures (AIN-2, `insights/assistantFleetOverview.ts`). The page is `gate: ALWAYS`;
  // the tool keeps the `fuel` view the two tools it replaced (top_risk, telematics_coverage) asked, so no
  // role gains a figure by the move.
  fleet_overview: [view("fuel")],
  odometer_accuracy: [view("fuel")],
  count_signal: [view("fuel")],
  fuel_report: [view("fuel")],
  fuel_ranking: [view("fuel")],
  // D-AIN13 (2026-11-30): the general data tool. Its gate is PER DATASET since the loads joined the fuel
  // fills (2026-12-01): each dataset's own page gate (`assistantDatasetsFor`), as `open_view` per page, so
  // it declares nothing here and `callerMayUseTool` asks the datasets.
  query_data: [],
  // IFTA ledger (`fuel.ifta`; `/api/ifta/period` asks `requireSection("fuel", "view")`, no module).
  ifta_report: [view("fuel")],
  // Fuel cards (`fuel.cards`; `GET /api/fuel-cards` asks `requireSection("fuel", "view")`, no module).
  card_holds: [view("fuel")],
  // Driver performance and Idling are safety pages (`safety.driver-performance`, `safety.idling`;
  // `/api/idle/*` asks `requireSection("safety", "view")`).
  driver_performance: [view("safety")],
  idle_report: [view("safety")],
  // The live map (`/api/livemap/positions`: `requireModule("dispatch")` then
  // `requireSection("dispatch", "view")`, the Dashboard's Dispatch tab).
  fleet_now: [bought("dispatch"), view("dispatch")],
  // The Loads page's Delivered tab per truck (`GET /api/dispatch/loads`: the loads router's
  // `requireModule("dispatch")`, then `requireSection("dispatch", "view")`).
  loads_by_truck: [bought("dispatch"), view("dispatch")],
  // Drivers (roster) and Vehicles (equipment).
  fleet_roster: [view("roster"), view("equipment")],
  // Drivers page's qualification files (`fleet.drivers`; `/api/compliance/overview` asks
  // `requireSection("roster", "view")`).
  driver_file_expirations: [view("roster")],
  // Shop worklist's annual group (`/api/maintenance/annual-due` asks `requireSection("maintenance", "view")`).
  annual_inspections_due: [view("maintenance")],
  // Applicants board (`recruitment.applicants`; `/api/recruitment/pipeline` asks
  // `requireSection("recruitment", "view")`).
  recruiting_counts: [view("recruitment")],
  // A truck's or trailer's repair bills (`maintenance.units`; `/api/maintenance/units/:kind/:id/maintenance`
  // asks `requireSection("maintenance", "view")`, no module).
  maintenance_cost: [view("maintenance")],
  // Fleet report and its income statement (`finance.fleet-report`, gate `section("accounting")`;
  // every `/api/accounting/*` read asks `requireSection("accounting", "view")`). The matrix gives
  // `accounting` to admin and accountant, and VIEW to the read-only auditor, who can open that page
  // too. That is the owner's Q-AI5 ruling with no list written; the auditor is Q-AI11 (PLAN.md §5).
  finance_report: [view("accounting")],
  income_statement: [view("accounting")],
  // F21 Step 5: opens a page filtered, reading nothing. Its gate is PER PAGE, each page's own surface
  // gate (`assistantViewsFor`), so it declares nothing here and `callerMayUseTool` asks the views.
  open_view: [],
  // Owner 2026-12-01: papers found and offered as Download buttons. Gated PER PAPER by the download
  // route's own four checks (`documentDownloadRefusal`); offered to whoever may view any file section,
  // the route's own coarse door (`FILE_SECTIONS`), so `callerMayUseTool` asks that and it declares nothing.
  find_documents: [],
} as const satisfies Record<string, readonly ToolRequirement[]>;

export type AssistantToolName = keyof typeof ASSISTANT_TOOL_ACCESS;
export const ASSISTANT_TOOL_NAMES = Object.keys(ASSISTANT_TOOL_ACCESS) as AssistantToolName[];

/**
 * The page each tool's figure IS, by surface key (F21 R4a, D-AI3's `source.surfaceKey`), for the
 * "Open in …" link under an answer. A link says "this is that page's figure", so only the tools built
 * on a page's OWN read (R1, R6a, R6b) have one. The older tools sum raw tables themselves
 * (`fuel_ranking`, `odometer_accuracy`…), so their figure is not any page's, and they get
 * `null` until they are rebuilt on one. Pinned by "every page a tool names is a real surface, gated by
 * one of the tool's own sections". A link a person cannot open is never drawn (the web asks
 * `canReachSurface` first).
 */
export const ASSISTANT_TOOL_PAGE: Record<AssistantToolName, string | null> = {
  fleet_overview: "dashboard",
  odometer_accuracy: null,
  count_signal: null,
  fuel_report: "fuel.spend",
  fuel_ranking: null,
  // D-AIN13: no page — D-AIN4 was narrowed to the figures with one official definition (2026-11-30).
  query_data: null,
  ifta_report: "fuel.ifta",
  card_holds: "fuel.cards",
  driver_performance: null,
  idle_report: "safety.idling",
  fleet_now: "dashboard",
  loads_by_truck: "dispatch.loads",
  fleet_roster: null,
  driver_file_expirations: "fleet.drivers",
  annual_inspections_due: "maintenance.repair-spend",
  recruiting_counts: "recruitment.applicants",
  maintenance_cost: "maintenance.units",
  finance_report: "finance.fleet-report",
  income_statement: "finance.fleet-report",
  // Its pages are `ASSISTANT_VIEWS`', one per call; its link is checked against those (`splitAssistantLink`).
  open_view: null,
  // Its result is papers, not a figure: each is a Download button to the paper's own route.
  find_documents: null,
};

/**
 * Capabilities whose figures are deliberately no page's (D-AIN13, owner ruling 2026-11-30 narrowing
 * D-AIN4): the general data tool composes its own counts and sums over a dataset, and shows the rows it
 * read instead of a page link. Every OTHER capability must name its page — pinned by "every capability's
 * figure is a page's, except the general data tool".
 */
export const ASSISTANT_PAGELESS_CAPABILITIES: readonly AssistantToolName[] = ["query_data"];

/**
 * A paper `find_documents` offers under an answer (owner 2026-12-01): a Download button. `id` is the paper's,
 * lifted off the tool's result before the model sees it (`splitAssistantDocuments`, as a page link is, D-AI8);
 * the button asks the download route, which checks the paper again and audits the download.
 */
export interface AssistantAnswerDocument {
  id: string;
  /** The paper's kind in words, e.g. "Vehicle registration". */
  label: string;
  /** Whose paper: "Truck 748", "Trailer 5301", a driver's name, or "Company". */
  subject: string;
  /** The day the paper is dated (captured, else filed), YYYY-MM-DD. */
  date: string;
}

/**
 * Lift `find_documents`' papers (`attach`) off its result before the model sees it. Kept only from that tool,
 * and only entries of the right shape — no other tool can put a button under an answer.
 */
export function splitAssistantDocuments(tool: string, result: unknown): { documents: AssistantAnswerDocument[]; result: unknown } {
  if (!result || typeof result !== "object" || Array.isArray(result) || !("attach" in result)) return { documents: [], result };
  const { attach, ...rest } = result as { attach?: unknown } & Record<string, unknown>;
  if (tool !== "find_documents" || !Array.isArray(attach)) return { documents: [], result: rest };
  const documents = attach.filter(
    (d): d is AssistantAnswerDocument =>
      !!d && typeof d === "object" && ["id", "label", "subject", "date"].every((k) => typeof (d as Record<string, unknown>)[k] === "string"),
  );
  return { documents: documents.map((d) => ({ id: d.id, label: d.label, subject: d.subject, date: d.date })), result: rest };
}

/** The pages behind one answer: each successful tool's page, once, in the order they were called. */
export function assistantAnswerPages(
  tools: readonly { name: string; error?: string }[],
  /** Step 5: a page `open_view` opened is listed too, from its (already checked) link. */
  links: readonly AssistantAnswerLink[] = [],
): string[] {
  const pages: string[] = [];
  for (const t of tools) {
    if (t.error) continue;
    const page = (ASSISTANT_TOOL_PAGE as Record<string, string | null>)[t.name] ?? null;
    if (page && !pages.includes(page)) pages.push(page);
  }
  for (const l of links) if (l.navigate && !pages.includes(l.surfaceKey)) pages.push(l.surfaceKey);
  return pages;
}

/**
 * A link that carries an answer's FILTERS, not only its page (F21 R4b, D-AI6): "Open in Fuel costs"
 * opens the nine trucks and the quarter that were asked. Built by the owner module's tool with its
 * page's own link contract (e.g. `fuelCostsToQuery`), never assembled anywhere else.
 */
export interface AssistantAnswerLink {
  surfaceKey: string;
  query: Record<string, string>;
  /**
   * F21 Step 5 (D-AI5 (a)): the person asked to SEE this page so filtered, so the dock opens it. Set
   * only by `splitAssistantLink` for `open_view`, never taken from a tool's own result.
   */
  navigate?: true;
}

/**
 * Lift a tool's `link` off its result, BEFORE anything is shown to the model (D-AI8): the link holds
 * ids (vehicle ids for Fuel costs) that never belong in model-facing text, and the model has no use
 * for a URL it must not write. Kept only when it points at the tool's OWN page (`ASSISTANT_TOOL_PAGE`)
 * and every query value is a string — a tool cannot link somewhere its figure does not come from.
 */
export function splitAssistantLink(tool: string, result: unknown): { link: AssistantAnswerLink | null; result: unknown } {
  if (!result || typeof result !== "object" || Array.isArray(result) || !("link" in result)) return { link: null, result };
  const { link, ...rest } = result as { link?: unknown } & Record<string, unknown>;
  const page = (ASSISTANT_TOOL_PAGE as Record<string, string | null>)[tool] ?? null;
  const l = link as Partial<AssistantAnswerLink> | null | undefined;
  // `open_view` links to one of its views' pages (and only it navigates); every other tool to its own page.
  const view = tool === "open_view";
  const target = view ? (ASSISTANT_VIEW_SURFACES.includes(String(l?.surfaceKey)) ? String(l!.surfaceKey) : null) : page;
  const ok =
    !!l &&
    target !== null &&
    l.surfaceKey === target &&
    !!l.query &&
    typeof l.query === "object" &&
    Object.values(l.query).every((v) => typeof v === "string");
  if (!ok) return { link: null, result: rest };
  return { link: { surfaceKey: target!, query: { ...l!.query! }, ...(view ? { navigate: true as const } : {}) }, result: rest };
}

const RANK: Record<SectionAccess, number> = { none: 0, view: 1, manage: 2 };

/**
 * The modules any tool needs, so a caller knows which entitlements to resolve before asking
 * `assistantToolsFor`. The API reads only these (cached, `org_module_enabled`), not the whole list.
 */
export const ASSISTANT_TOOL_MODULES: readonly ModuleKey[] = [
  ...new Set([
    ...Object.values(ASSISTANT_TOOL_ACCESS as Record<string, readonly ToolRequirement[]>)
      .flat()
      .flatMap((r) => ("module" in r ? [r.module] : [])),
    // `query_data` is gated per dataset, by each dataset's page — whose module the caller must have read.
    ...ASSISTANT_DATASET_MODULES,
  ]),
];

/**
 * May this caller use this tool? Every requirement, against their resolved access and their
 * carrier's modules. `modules` is REQUIRED, the way `canReachSurface` takes it: a caller that has not
 * read the carrier's modules passes `null` and is refused every module-gated tool, rather than a
 * forgotten argument quietly answering for a module nobody bought.
 */
export function callerMayUseTool(
  role: UserRole | null | undefined,
  claim: SectionClaim | null | undefined,
  modules: ModuleSet | null,
  tool: AssistantToolName,
): boolean {
  if (tool === "open_view") return assistantViewsFor(role, claim, modules).length > 0;
  if (tool === "query_data") return assistantDatasetsFor(role, claim, modules).length > 0;
  if (tool === "find_documents") return FILE_SECTIONS.some((s) => resolveSectionAccess(role, s, claim) !== "none");
  return (ASSISTANT_TOOL_ACCESS[tool] as readonly ToolRequirement[]).every((r) =>
    "module" in r ? moduleEnabled(modules, r.module) : RANK[resolveSectionAccess(role, r.section, claim)] >= RANK[r.level],
  );
}

/** The caller's tools, in catalogue order (stable, so the cached prompt prefix is stable per role). */
export function assistantToolsFor(
  role: UserRole | null | undefined,
  claim: SectionClaim | null | undefined,
  modules: ModuleSet | null,
): AssistantToolName[] {
  if (!role || role === "driver") return [];
  return ASSISTANT_TOOL_NAMES.filter((t) => callerMayUseTool(role, claim, modules, t));
}

// ── NEVER-SHOWN FIELDS (PLAN D-AI7, owner 2026-11-10: "proceed as proposed and recommended") ──────
/**
 * Raw identifiers no report needs, removed from EVERY tool result for EVERY role, admin included.
 * Not because the person may not see them — their pages decide that — but because whatever a tool
 * returns is sent to the model provider, and "3 applicants are waiting on MVR" or "card ending 4417"
 * answers the question without the value. Names, statuses, counts and last-4s stay.
 *
 * Matched on the KEY, case-insensitively, at any depth; a future tool that returns a record with one of
 * these fields loses it here rather than relying on its author to remember. (`account_number` alone is
 * deliberately absent: a general-ledger account number is a report's ordinary vocabulary.) The 2026-10-15 EFS audit
 * (full card numbers in a public repository) is why card numbers are on the list.
 */
export const NEVER_EXPOSED_FIELDS = [
  "ssn", "social_security_number", "tax_id", "ein",
  "dob", "date_of_birth", "birth_date",
  "license_number", "licence_number", "cdl_number", "dl_number",
  "bank_account", "bank_account_number", "routing_number", "iban",
  "card_number", "pan", "full_card_number", "pin", "card_pin",
  "password", "api_key", "token", "secret",
] as const;

const NEVER = new Set<string>(NEVER_EXPOSED_FIELDS);

/** A copy of `value` with every never-shown key removed, at any depth. Pure; the input is untouched. */
export function stripNeverExposed<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => stripNeverExposed(v)) as T;
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (!NEVER.has(k.toLowerCase())) out[k] = stripNeverExposed(v);
    }
    return out as T;
  }
  return value;
}
