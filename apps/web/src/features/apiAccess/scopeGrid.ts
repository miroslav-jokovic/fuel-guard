import {
  SECTION_LABELS,
  TOKEN_SCOPE_SECTIONS,
  USER_ROLE_LABELS,
  lowerAccess,
  type AppSection,
  type SectionAccess,
  type UserRole,
} from "@silvicom/shared";

/**
 * The scope grid — Samsara's "category × Read/Write", in our words: section × view/manage
 * (INTEGRATION-API-PLAN D-API17, D-API18). Pure, so every rule below is a unit test, not a click.
 *
 * ── WHAT THE GRID IS A VIEW OF ───────────────────────────────────────────────────────────────────
 * A token acts as a role, and the role's reach in THIS org (`GET /api/api-keys/access`, built by the
 * rule the API then holds the token to) is the most any box may say. The admin can only untick below
 * it; a box above it is disabled with the reason. The rows are `TOKEN_SCOPE_SECTIONS` — every section
 * but `admin` (D-PERM8) — and their names `SECTION_LABELS`, so a new section appears here by itself.
 *
 * ── WHAT IS SENT ─────────────────────────────────────────────────────────────────────────────────
 * Only the sections lowered below the role's reach go into the token's `ceiling`. A section left at
 * the role's reach follows the role, exactly as the API reads an absent key (`capByTokenScope`). That
 * makes "nothing unticked" the empty ceiling — the one shape the API calls not narrowed, and the only
 * one a role-only route accepts (D-API18).
 */

export type Reach = Partial<Record<AppSection, SectionAccess>>;
export type Levels = Record<AppSection, SectionAccess>;

export interface GridRow {
  section: AppSection;
  label: string;
  /** The role's reach: Read is offered when ≥ view, Write when manage. */
  max: SectionAccess;
  level: SectionAccess;
}

const RANK: Record<SectionAccess, number> = { none: 0, view: 1, manage: 2 };

/** What the token reaches in each section: the role's reach, lowered by the token's ceiling. */
export function levelsOf(max: Reach, ceiling: Reach): Levels {
  return Object.fromEntries(
    TOKEN_SCOPE_SECTIONS.map((s) => {
      const own = max[s] ?? "none";
      const cap = ceiling[s];
      return [s, cap ? lowerAccess(own, cap) : own];
    }),
  ) as Levels;
}

/** The ceiling to send: only the sections ticked below the role's reach. */
export function ceilingOf(max: Reach, levels: Levels): Reach {
  return Object.fromEntries(
    TOKEN_SCOPE_SECTIONS.filter((s) => RANK[levels[s]] < RANK[max[s] ?? "none"]).map((s) => [s, levels[s]]),
  ) as Reach;
}

/** True when at least one box is below the role — such a token is refused on role-only routes (D-API18). */
export const isNarrowed = (max: Reach, levels: Levels): boolean => Object.keys(ceilingOf(max, levels)).length > 0;

export function gridRows(max: Reach, levels: Levels): GridRow[] {
  return TOKEN_SCOPE_SECTIONS.map((s) => ({ section: s, label: SECTION_LABELS[s], max: max[s] ?? "none", level: levels[s] }));
}

/** Read on/off. Off also takes Write away; on never exceeds the role. */
export function setRead(max: Reach, levels: Levels, s: AppSection, on: boolean): Levels {
  if (on && RANK[max[s] ?? "none"] < RANK.view) return levels;
  return { ...levels, [s]: on ? (levels[s] === "manage" ? "manage" : "view") : "none" };
}

/** Write on/off. On ticks Read too, as Samsara does; off leaves Read. */
export function setWrite(max: Reach, levels: Levels, s: AppSection, on: boolean): Levels {
  if (on && max[s] !== "manage") return levels;
  return { ...levels, [s]: on ? "manage" : RANK[levels[s]] >= RANK.view ? "view" : "none" };
}

/** Why a box is disabled: "Dispatcher cannot write Billing". Null when the role reaches it. */
export function blockedReason(role: string, row: GridRow, box: "read" | "write"): string | null {
  const need: SectionAccess = box === "read" ? "view" : "manage";
  if (RANK[row.max] >= RANK[need]) return null;
  const who = USER_ROLE_LABELS[role as UserRole] ?? role;
  return `${who} cannot ${box} ${row.label}`;
}

/**
 * The three presets (D-API18) are a ROLE and nothing unticked; Custom is any office role, then the grid.
 * An outside company starts with Settings unticked whichever it picks (D-API16): the section that holds
 * the tokens, the permission matrix and the member list.
 */
export type Preset = "full" | "readonly" | "custom";
export const PRESET_ROLE: Record<Exclude<Preset, "custom">, UserRole> = { full: "admin", readonly: "auditor" };
export const PARTNER_UNTICKED: readonly AppSection[] = ["settings"];

export function startingLevels(max: Reach, forPartner: boolean): Levels {
  const lv = levelsOf(max, {});
  if (forPartner) for (const s of PARTNER_UNTICKED) lv[s] = "none";
  return lv;
}

/** The Access column and the detail's heading: "Full access", "Read-only", or "Custom: 6 read, 2 write". */
export function accessSummary(role: string, max: Reach | null, ceiling: Reach): string {
  const lowered = Object.keys(ceiling).length > 0;
  if (max) {
    const lv = levelsOf(max, ceiling);
    if (!isNarrowed(max, lv)) return role === "admin" ? "Full access" : role === "auditor" ? "Read-only" : `As ${USER_ROLE_LABELS[role as UserRole] ?? role}`;
    const read = TOKEN_SCOPE_SECTIONS.filter((s) => lv[s] !== "none").length;
    const write = TOKEN_SCOPE_SECTIONS.filter((s) => lv[s] === "manage").length;
    return `Custom: ${read} read, ${write} write`;
  }
  // The role's reach has not arrived: say what is certain rather than a number that may be wrong.
  const name = USER_ROLE_LABELS[role as UserRole] ?? role;
  return lowered ? `${name}, limited` : name;
}
