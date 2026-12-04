import type { AlertEventAudience } from "./alertRouting.js";
import type { AppSection } from "./auth.js";
import type { UserRole } from "./constants.js";
import { FOLLOW_UP_CATEGORIES, type FollowUpCategory, type FollowUpSeverity } from "./followUpRules.js";
import { FOLLOW_UP_ON_CALL_ROLES } from "./followUpEscalation.js";

/**
 * Which desk works which follow-ups (OPERATIONS-ORCHESTRATOR-PLAN D-ORC41, Q-ORC19; ORC-C4).
 *
 * ── ONE MAP, EVERY ANSWER DERIVED FROM IT ──────────────────────────────────────────────────────────
 * Every case category has ONE owning section. The section's desk lists that section's categories, the
 * desk's managers act on them, the escalation ladder's roles must be able to view that section, and the
 * reviewers of a playbook's decisions are the roles that manage it (D-ORC31). Each of those answers reads
 * this map; none of them restates it.
 *
 * Before ORC-C4 the warning desk had two screens: Maintenance › Follow-ups showed EVERY category and Loads ›
 * Route follow-ups showed Route alone (WARNING-DESK-PLAN D-WD13). A safety manager holds `maintenance: none`,
 * so the people on call for a critical safety case could not open the case at all (orchestrator-log
 * 2026-12-03-ORC-C3.md, finding 1). D-ORC41's answer is a desk per owning section, filtered to its
 * categories, and the safety desk is new. `idling` cases are dispatch's (D-ORC92, ruling Q-ORC48, 2026-12-04):
 * an idling case is "the driver did not answer, call him", the idling worker escalates it to the truck's own
 * dispatcher (Q-ORC32), and a rung whose people cannot open the desk is refused by the reachability check. The
 * Idling tab's list of idle STOPS stays on maintenance (IDLE-TEXTS D-IT11, 0684 "beside the stops") — it is
 * history, not the case.
 *
 * Pure: no clock, no I/O.
 */
export const FOLLOW_UP_CATEGORY_SECTION = {
  maintenance: "maintenance",
  safety: "safety",
  compliance: "safety",
  route: "dispatch",
  // Last on purpose: `FOLLOW_UP_DESK_SECTIONS` is this map's values in order, and that order is the desk a caller
  // who names none is given. Idling above `safety` would put dispatch before safety (D-ORC92 moved no desk).
  idling: "dispatch",
} as const satisfies Record<FollowUpCategory, AppSection>;

/** A section that owns at least one category, so has a desk. */
export type FollowUpDeskSection = (typeof FOLLOW_UP_CATEGORY_SECTION)[FollowUpCategory];

/**
 * Each desk's screen (a `surfaceCatalogue` key). The one component, `FollowUpsPage.vue`, draws all three; who
 * may open each is the catalogue's and the Permissions page's answer (D-SURF2), never a role list here.
 */
export const FOLLOW_UP_DESK_SURFACES: Readonly<Record<FollowUpDeskSection, string>> = {
  maintenance: "maintenance.follow-ups",
  safety: "safety.follow-ups",
  dispatch: "dispatch.route-follow-ups",
};

/**
 * The desk that shows the watched idle STOPS (IDLE-TEXTS IT4, `/api/idle/episodes`), which D-ORC92 keeps on
 * maintenance while idling CASES move to dispatch: the stops are the shop's history of every parked truck, ~300
 * a day, not a call queue (D-IT12). Named once, so the stops' route gate and the desk's Idle stops tab read the
 * same answer and cannot part.
 */
export const IDLE_STOPS_DESK: FollowUpDeskSection = "maintenance";

/**
 * The bell's entity type for a case (OPERATIONS-ORCHESTRATOR-PLAN ORC-K6b, the C4 reach ruling (a)): `follow_up:<desk>`,
 * so the web link opens the case on its OWN desk (`followUpDeskOfEntity`, notificationRoute.ts). A bare
 * `follow_up` — every bell item written before ORC-K6b — names no desk and opens Maintenance's, as it did.
 */
export const followUpEntityType = (category: FollowUpCategory): string => `follow_up:${FOLLOW_UP_CATEGORY_SECTION[category]}`;

/** The desk a bell item's entity type names; null when it names none (a bare `follow_up`) or is not a case. */
export function followUpDeskOfEntity(entityType: string | null): FollowUpDeskSection | null {
  const desk = entityType?.startsWith("follow_up:") ? entityType.slice("follow_up:".length) : null;
  return desk && (FOLLOW_UP_DESK_SECTIONS as readonly string[]).includes(desk) ? (desk as FollowUpDeskSection) : null;
}

/** The desks, derived from the map, in the order the API picks one for a caller who names none. */
export const FOLLOW_UP_DESK_SECTIONS = [...new Set(Object.values(FOLLOW_UP_CATEGORY_SECTION))] as [FollowUpDeskSection, ...FollowUpDeskSection[]];

/** The categories a desk lists, in the contract's order. */
export function deskCategories(desk: FollowUpDeskSection): FollowUpCategory[] {
  return FOLLOW_UP_CATEGORIES.filter((c) => FOLLOW_UP_CATEGORY_SECTION[c] === desk);
}

/** The section that owns a category — whose managers act on it and whose desk lists it. */
export const categorySection = (c: FollowUpCategory): FollowUpDeskSection => FOLLOW_UP_CATEGORY_SECTION[c];

/**
 * The desk where Q-ORC12's on-call roles (safety managers and admins, `FOLLOW_UP_ON_CALL_ROLES`) also see the
 * URGENT cases of every category (D-ORC41, D-ORC12: "critical safety skips the wait, never the person").
 * Safety's, because it is the one desk every on-call role holds by default: the admin holds all three, the
 * safety manager this one alone. The reachability test pins that, so a matrix change that took the desk away
 * from an on-call role fails CI instead of silencing the person paged at night.
 */
export const FOLLOW_UP_ON_CALL_DESK: FollowUpDeskSection = "safety";

/** What a caller is, for the desk's question — the section matrix and the screen catalogue, asked by the host. */
export interface DeskCaller {
  role: UserRole | null;
  /** Can the caller open this desk's screen (`holdsSurface` in the API, `surfaceAllowed` on the page)? */
  holdsDesk(desk: FollowUpDeskSection): boolean;
  /** Does the caller manage this section (`callerCanManage`, the Permissions page's answer)? */
  manages(section: FollowUpDeskSection): boolean;
}

export interface DeskView {
  /** The desk's categories the caller may see; empty when the caller cannot open the desk. */
  categories: FollowUpCategory[];
  /** The ones the caller may act on: seeing needs the screen, acting needs `manage` on its section. */
  actsOn: FollowUpCategory[];
  /** The caller is on call here, so the desk also lists the urgent cases of every other desk (read-only). */
  onCall: boolean;
}

/** One desk as one caller sees it. */
export function deskView(desk: FollowUpDeskSection, who: DeskCaller): DeskView {
  if (!who.holdsDesk(desk)) return { categories: [], actsOn: [], onCall: false };
  const categories = deskCategories(desk);
  return {
    categories,
    actsOn: who.manages(desk) ? categories : [],
    onCall: desk === FOLLOW_UP_ON_CALL_DESK && who.role !== null && FOLLOW_UP_ON_CALL_ROLES.includes(who.role),
  };
}

/**
 * Every desk at once — what one case is asked against (its drawer, an act, the bulk bar), wherever the link
 * that opened it came from: a case the caller can see on any desk they hold opens, and only its owning
 * section's managers act on it.
 */
export interface CaseAccess {
  categories: FollowUpCategory[];
  actsOn: FollowUpCategory[];
  /** Urgent cases of every category are visible (read-only) to an on-call caller (D-ORC41). */
  onCallUrgent: boolean;
}

export function caseAccess(who: DeskCaller): CaseAccess {
  const views = FOLLOW_UP_DESK_SECTIONS.map((d) => deskView(d, who));
  return {
    categories: views.flatMap((v) => v.categories),
    actsOn: views.flatMap((v) => v.actsOn),
    onCallUrgent: views.some((v) => v.onCall),
  };
}

/** May this caller open this case? Its own desk, or — urgent — the on-call desk. */
export function canSeeCase(a: CaseAccess, c: { category: FollowUpCategory; severity: FollowUpSeverity }): boolean {
  return a.categories.includes(c.category) || (a.onCallUrgent && c.severity === "urgent");
}

/** The categories an on-call desk adds, urgent only: every category the desk does not own. */
export function onCallCategories(desk: FollowUpDeskSection): FollowUpCategory[] {
  return FOLLOW_UP_CATEGORIES.filter((c) => FOLLOW_UP_CATEGORY_SECTION[c] !== desk);
}

// ── reachability (D-ORC41, Q-ORC19): every escalation must be able to reach someone ────────────────────

/** What the reachability check needs of a playbook's declaration (`PlaybookContract`, D-ORC20). */
export interface ReachablePlaybook {
  key: string;
  caseCategory: FollowUpCategory;
  escalation: readonly { afterMin: number; toRole: UserRole }[];
}

/** Can a member with this role, on the shipped matrix, receive the urgent alert about such a case? */
export type CanReceiveCaseAlert = (role: UserRole, c: { category: FollowUpCategory; severity: FollowUpSeverity }) => boolean;

/**
 * The places an escalation would reach nobody, in words, or `[]` (D-ORC41: "CI fails when a playbook's
 * escalation rung names a role that cannot view its category's section, or when an on-call role cannot see
 * the urgent cases"). `canOpenDesk(role, desk)` is the carrier-neutral default — the shipped section matrix
 * and the catalogue's own gate — because CI asks it of the product, not of one carrier's Permissions page.
 *
 * Opening the desk is half of it: a rung is a MESSAGE, so the role must also RECEIVE the `follow_up_urgent`
 * alert about the case (`canReceive`, which the test answers with `alertMemberCanReceive` over
 * `followUpAlertAudience` — the sender's own question). Until 2026-12-03 only the first half was checked, and
 * it passed while the alert declared the maintenance desk alone and the on-call safety managers were dropped
 * by the resolver (each event names its own desk since ORC-K6b) (orchestrator-log 2026-12-03-orc-fix-alerts.md). A rung is checked on a NORMAL
 * case, the narrowest audience; on-call roles on an URGENT case of every category, which is what they are
 * on call for. Passed in, not imported: alertRouting.ts reads this file through followUpAlerts.ts.
 */
export function escalationReachProblems(
  playbooks: readonly ReachablePlaybook[],
  canOpenDesk: (role: UserRole, desk: FollowUpDeskSection) => boolean,
  canReceive: CanReceiveCaseAlert,
): string[] {
  const out: string[] = [];
  for (const p of playbooks) {
    const desk = categorySection(p.caseCategory);
    for (const [i, rung] of p.escalation.entries()) {
      if (!canOpenDesk(rung.toRole, desk)) out.push(`${p.key}: rung ${i + 1} names ${rung.toRole}, who cannot open the ${desk} desk that lists its ${p.caseCategory} cases`);
      else if (!canReceive(rung.toRole, { category: p.caseCategory, severity: "normal" })) out.push(`${p.key}: rung ${i + 1} names ${rung.toRole}, who cannot receive the alert about its ${p.caseCategory} cases`);
    }
  }
  for (const role of FOLLOW_UP_ON_CALL_ROLES) {
    if (!canOpenDesk(role, FOLLOW_UP_ON_CALL_DESK)) out.push(`on call: ${role} cannot open the ${FOLLOW_UP_ON_CALL_DESK} desk, where the urgent cases of every category are listed`);
    for (const category of FOLLOW_UP_CATEGORIES) {
      if (!canReceive(role, { category, severity: "urgent" })) out.push(`on call: ${role} cannot receive the alert about an urgent ${category} case`);
    }
  }
  return out;
}

const deskDoor = (d: FollowUpDeskSection) => ({ section: d, surface: FOLLOW_UP_DESK_SURFACES[d] });

/**
 * Who may hear one case's alert (ORC-K6b, the C4 reach ruling (a)): whoever can open the case's own desk, and for
 * an urgent case the on-call ROLES who can open the on-call desk (D-ORC41) — where Q-ORC12's on-call people see
 * every urgent case. The case's desk is first, so an event nobody could be told falls back to that desk's managers.
 *
 * The on-call door names its roles (2026-12-03, orchestrator-log 2026-12-03-orc-fix-alerts.md): the drawer opens
 * another desk's urgent case only to an on-call role (`canSeeCase`), so without them a carrier's role route — an
 * auditor, a recruiter given the safety desk — reached people the link then refused.
 */
export function followUpAlertAudience(category: FollowUpCategory, severity: FollowUpSeverity): AlertEventAudience {
  const own = categorySection(category);
  return severity === "urgent" && own !== FOLLOW_UP_ON_CALL_DESK ? [deskDoor(own), followUpOnCallDoor()] : [deskDoor(own)];
}

/**
 * The on-call door (Q-ORC12, D-ORC41): the on-call ROLES who can open the on-call desk. Who is ON CALL is
 * whoever comes in through it (`onCallMembers`, onCallNumbers.ts) — the alert's audience and the Settings
 * card's list of people without a confirmed number (Q-ORC21) read the same door.
 */
export const followUpOnCallDoor = () => ({ ...deskDoor(FOLLOW_UP_ON_CALL_DESK), roles: FOLLOW_UP_ON_CALL_ROLES });

/**
 * Every door a follow-up's alert may name — each desk, by its holders — so the alert as a whole (the Settings
 * card's roles and people, "My alerts") is the people of every desk, not of Maintenance's alone.
 */
export const followUpAlertDoors = (): AlertEventAudience => FOLLOW_UP_DESK_SECTIONS.map(deskDoor) as unknown as AlertEventAudience;
