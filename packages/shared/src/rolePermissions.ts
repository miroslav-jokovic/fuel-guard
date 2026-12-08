import { z } from "zod";
import { EDITABLE_ROLES, isEditableRole, rolesThatManage } from "./auth.js";
import type { UserRole } from "./constants.js";

// ── Named permissions a carrier switches per role (HIRING-WORKFLOW-AUDIT-2026-10-31 §15.1, D-IDP1..4) ──
//
// Settings → Permissions edits two things per role: a SECTION's level (0291) and a SCREEN's switch (0296).
// Neither fits a question like "may this role see a photograph of a Social Security card": it is not a
// page, and a recruiter who manages recruitment may still be refused it. So the unit is a NAMED
// permission, one switch per role, stored sparse in `org_role_permissions` (0564) — no row means the
// shipped default below.
//
// ⚠ Only a permission no regulation assigns belongs here. The restricted readers (drug and alcohol
// results, Clearinghouse, PSP, employer inquiries) stay bare role tests in auth.ts for ever (D-PERM9):
// §40.321, §382.401 and §391.53 say who reads them, so no carrier may widen them. A picture of an
// identity number is the carrier's own privacy choice, which is why the owner made it a setting
// (Q-WF4b, 2026-11-04).
//
// The admin holds every permission permanently and the driver none: neither role is an org's to edit
// (D-PERM7/D-PERM8, the same two CHECKs as 0291's), so the resolver answers them before any row.

export interface EditablePermission {
  /** `area.name` — the shape 0564's CHECK accepts. */
  key: string;
  /** What the switch says on Settings → Permissions. */
  label: string;
  /** One sentence under it: what the switch hands over. */
  description: string;
  /** The editable roles it starts ON for; every other editable role starts off. */
  shippedRoles: readonly UserRole[];
}

export const IDENTITY_NUMBER_IMAGES_PERMISSION = "recruitment.identity_number_images";

/**
 * Who may close an application — the act that ends the hiring checklist and puts the applicant on the
 * roster (`POST /api/recruitment/hire`, §14 D-OF5's "Close application").
 *
 * ⚠ It was `roster: manage` until 2026-11-09, and that was the wrong unit: the owner ruled "safety and
 * admin can close the application — and this needs to be in Settings so we can select", while
 * `roster: manage` also hands over every write on the driver roster and is shipped to the fleet
 * manager. Narrowing the fleet manager's roster to stop them closing would have taken their roster
 * away; granting a recruiter roster to let them close would have handed them the roster (the leak
 * RECRUITER-ROLE-SCOPE.md Option B closed). A named switch asks exactly the one question.
 *
 * No regulation names who closes an application (the six federal checks are what the hire refuses
 * on, whoever presses it), so this is the carrier's own choice and belongs here, not in auth.ts.
 */
export const CLOSE_APPLICATION_PERMISSION = "recruitment.close_application";

/**
 * Who may read an applicant's whole Social Security number (Q-AM17, owner 2026-11-11): "admin and
 * safety". Everyone else who works the application — the recruiter included — sees the last four and
 * may only REPLACE it (Q-AM13's replace-only rule, kept for the nine digits). Not Q-WF4b's picture
 * switch: that one ships to the recruiter, and a number on a screen is not a photograph of a card.
 * No regulation names the reader, so it is the carrier's to switch, here.
 */
export const FULL_SSN_PERMISSION = "recruitment.full_ssn";

/**
 * Who may edit and remove ANYBODY'S unit note (UNIT-NOTES-PLAN D-UN19, owner 2026-11-12: "an admin with
 * permission to edit notes will be able to edit and delete notes for all users and authors"). The author
 * edits and removes their own note without it (D-UN15, D-UN16). A note is the office's own working
 * sentence — no regulation names who corrects it — so it is the carrier's switch, here. Ships to nobody
 * but the admin, who holds every permission; an admin hands it to a role on Settings → Permissions.
 */
export const NOTES_MANAGE_ALL_PERMISSION = "notes.manage_all";

/**
 * Who may mark, change, end, cancel and reopen a driver's home time (HOME-TIME-PLAN D-HT7, owner
 * 2026-11-13: "a button for dispatchers"). The period is a roster row (`driver_time_off`), and the
 * dispatcher holds `roster: view` only — on purpose, since `roster: manage` is every write on the driver
 * roster. Neither section says "may record that a driver went home", which is the question, so it is
 * asked by name (the recruiter's applicant row is the same case). No regulation names who records it.
 *
 * Ships to every role that manages Dispatch, DERIVED from the matrix: a role given Dispatch tomorrow
 * marks home time without this list being remembered.
 */
export const HOME_TIME_PERMISSION = "roster.home_time";

/**
 * Who sees what each load pays — the McLeod order's total, linehaul, other charges and rate per mile — on
 * Loads, the Dispatch board and a load's page (LOAD-RATES-PLAN D-RATE6, owner 2026-11-19: "admins always
 * see it; every other role starts off and is switched on in Settings"). The figures are WITHHELD by the
 * server, never hidden by the screen (D-RATE7): a reader without this switch is not sent them at all, which
 * is why the price lives in `load_charges` (deny-all) rather than on `loads`, whose columns every org
 * member reads. No regulation names the reader, so it is the carrier's switch, here.
 */
export const LOAD_RATES_PERMISSION = "dispatch.load_rates";

/**
 * Who sees EVERY dispatcher's broker mail on the Broker mail page, not only the emails in their own
 * Outlook (BROKER-MAIL-READER-PLAN P2; Q-BM9, owner 2026-11-24: "admins only"). A broker email belongs
 * to the dispatcher whose mailbox received it, and a dispatcher never sees a colleague's — the API
 * withholds the rows, the screen does not hide them.
 *
 * ⚠ A named switch, not the surface `dispatch.broker-mail.all` the plan drew: a surface is a SCREEN with
 * its own route, and this is a question about which rows one screen is sent — `dispatch.load_rates`'s
 * shape. And not `dispatch: manage`, which the dispatcher role already holds (auth.ts), so it would hand
 * every dispatcher every colleague's mail. Per role, like every named permission; Q-BM9's "per person"
 * would need per-person named grants, which nothing has yet.
 */
export const BROKER_MAIL_ALL_PERMISSION = "dispatch.broker_mail_all";

/**
 * Who approves a 360 repair work order before FleetPal ever sees it, and who rejects one (REPAIR-WORKER-PLAN
 * D-RW24, D-RW25; owner 2026-12-07: "we should first create a WO on 360 and after Maintenance (or a dedicated
 * person, or a person we assign) approve, then the WO will be open on FleetPal"). Approving is what lets a
 * worker write the carrier's FleetPal, so it is asked by name rather than folded into `maintenance: manage`,
 * which would hand it to every maintenance editor for ever with no way to narrow it.
 *
 * Ships to every role that manages Maintenance, DERIVED from the matrix (`roster.home_time`'s pattern): a role
 * given Maintenance tomorrow approves without this list being remembered. "A person we assign" — a grant to one
 * person rather than a role — is RW-W3's per-person grant (D-RW29 A6); until then the switch is per role.
 */
export const APPROVE_WORK_ORDERS_PERMISSION = "maintenance.approve_work_orders";

export const EDITABLE_PERMISSIONS = [
  {
    key: IDENTITY_NUMBER_IMAGES_PERMISSION,
    label: "See SSN-card and passport pictures",
    description:
      "Open the picture of an applicant's or driver's Social Security card or passport. Without it the paper is listed as on file and its picture is withheld.",
    // Owner, Q-WF4b (2026-11-04): "basically safety and recruiting".
    shippedRoles: ["safety_manager", "recruiter"],
  },
  {
    key: CLOSE_APPLICATION_PERMISSION,
    label: "Close an application",
    description:
      "Close a finished application, which puts the applicant on the roster. The six federal checks must still be on file whoever closes it.",
    // Owner, 2026-11-09: "Safety and admin can close application" — the admin holds every permission.
    shippedRoles: ["safety_manager"],
  },
  {
    key: FULL_SSN_PERMISSION,
    label: "See the full SSN",
    description:
      "Read all nine digits of an applicant's Social Security number and open the signed application with it printed in full. Without it the number shows as its last four and can only be replaced.",
    // Owner, Q-AM17 (2026-11-11): "admin and safety" — the admin holds every permission.
    shippedRoles: ["safety_manager"],
  },
  {
    key: NOTES_MANAGE_ALL_PERMISSION,
    label: "Edit and remove anyone's note",
    description:
      "Change or remove any note on a driver, truck or trailer, whoever wrote it. Without it a person edits and removes only their own notes. Every edit and removal is on the Audit page, and the old words are kept.",
    // Owner, 2026-11-12: admin only to start — the admin holds every permission.
    shippedRoles: [],
  },
  {
    key: HOME_TIME_PERMISSION,
    label: "Mark a driver's home time",
    description:
      "Record that a driver is going home and when he is due back, change the return, and mark him back. Without it a person sees who is home on the Dispatch board and cannot change it.",
    // D-HT7: whoever manages Dispatch (the admin holds every permission and is not an editable role).
    shippedRoles: rolesThatManage("dispatch").filter(isEditableRole),
  },
  {
    key: LOAD_RATES_PERMISSION,
    label: "See load rates",
    description:
      "See what each load pays — total, linehaul, other charges and rate per mile — on Loads, the Dispatch board and a load's page. Without it those figures are not sent to this person at all.",
    // Owner, 2026-11-19 (D-RATE6): admin only to start — the admin holds every permission.
    shippedRoles: [],
  },
  {
    key: BROKER_MAIL_ALL_PERMISSION,
    label: "See every dispatcher's broker mail",
    description:
      "On Broker mail, see the broker emails in every dispatcher's Outlook, not only your own. Without it a person sees only the emails their own mailbox received.",
    // Owner, Q-BM9 (2026-11-24): admins only — the admin holds every permission.
    shippedRoles: [],
  },
  {
    key: APPROVE_WORK_ORDERS_PERMISSION,
    label: "Approve repair work orders",
    description:
      "Approve or reject a repair work order drafted in 360 before it is opened in FleetPal. Without it a person sees the orders waiting and cannot approve them.",
    // D-RW25: whoever manages Maintenance (the admin holds every permission and is not an editable role).
    shippedRoles: rolesThatManage("maintenance").filter(isEditableRole),
  },
] as const satisfies readonly EditablePermission[];

export type EditablePermissionKey = (typeof EDITABLE_PERMISSIONS)[number]["key"];
export const EDITABLE_PERMISSION_KEYS = EDITABLE_PERMISSIONS.map((p) => p.key) as EditablePermissionKey[];

export const isEditablePermissionKey = (key: string): key is EditablePermissionKey =>
  (EDITABLE_PERMISSION_KEYS as string[]).includes(key);

/** Sparse, like `SectionOverrides`: a missing entry is the shipped default, never "denied". */
export type PermissionGrants = Partial<Record<UserRole, Partial<Record<EditablePermissionKey, boolean>>>>;

/**
 * What a failed read of the org's rows answers: every editable role OFF, the admin still on.
 *
 * ⚠ Closed, not the shipped default (a departure from §15.1 D-IDP3 as first written, recorded there).
 * The shipped default includes the recruiter, so an org that switched the recruiter off would, on a
 * failed read, hand the recruiter the picture it had refused. A picture withheld for one request is a
 * retry; a picture shown against the carrier's setting cannot be taken back.
 */
export const CLOSED_PERMISSION_GRANTS: PermissionGrants = Object.fromEntries(
  EDITABLE_ROLES.map((r) => [r, Object.fromEntries(EDITABLE_PERMISSION_KEYS.map((k) => [k, false]))]),
);

/** The shipped answer, before any org row. */
export function shippedPermission(role: UserRole | null | undefined, key: EditablePermissionKey): boolean {
  if (role === "admin") return true;
  if (!role || !(EDITABLE_ROLES as string[]).includes(role)) return false;
  const entry = EDITABLE_PERMISSIONS.find((p) => p.key === key);
  return !!entry && (entry.shippedRoles as readonly string[]).includes(role);
}

/** The one resolver every reader asks: admin always, driver never, else the org's row, else shipped. */
export function effectivePermission(
  role: UserRole | null | undefined,
  key: EditablePermissionKey,
  grants: PermissionGrants,
): boolean {
  if (role === "admin") return true;
  if (!role || !(EDITABLE_ROLES as string[]).includes(role)) return false;
  return grants[role]?.[key] ?? shippedPermission(role, key);
}

/**
 * Every named permission for one caller, answered by `effectivePermission` — what `/api/me` serves so a
 * screen hides a button the API would refuse, from the same resolver the API's gate asks.
 */
export type CallerPermissions = Record<EditablePermissionKey, boolean>;

export function callerPermissions(role: UserRole | null | undefined, grants: PermissionGrants): CallerPermissions {
  return Object.fromEntries(
    EDITABLE_PERMISSION_KEYS.map((k) => [k, effectivePermission(role, k, grants)]),
  ) as CallerPermissions;
}

export interface RolePermissionRow {
  role: string;
  permission: string;
  allowed: boolean;
}

/**
 * Rows → the sparse grants. A row naming a role or a permission this build does not offer is skipped,
 * never trusted: 0564's CHECKs and the PUT's schema refuse it first, so reaching one means something
 * else wrote it — honouring it could widen a permission the page cannot even show.
 */
export function toPermissionGrants(rows: readonly RolePermissionRow[]): PermissionGrants {
  const out: PermissionGrants = {};
  for (const r of rows) {
    if (!(EDITABLE_ROLES as string[]).includes(r.role)) continue;
    if (!isEditablePermissionKey(r.permission)) continue;
    if (typeof r.allowed !== "boolean") continue;
    (out[r.role as UserRole] ??= {})[r.permission] = r.allowed;
  }
  return out;
}

/** `PUT /api/role-permissions` — one switch. `allowed: null` puts the role back on the shipped default. */
export const rolePermissionSetSchema = z.object({
  role: z.string().refine((r) => (EDITABLE_ROLES as string[]).includes(r), "That role cannot be changed"),
  permission: z.string().refine(isEditablePermissionKey, "Unknown permission"),
  allowed: z.boolean().nullable(),
});
export type RolePermissionSetRequest = z.infer<typeof rolePermissionSetSchema>;

/** `GET /api/role-permissions` — the org's switches and the catalogue they are read against (D-PERM4). */
export interface RolePermissionsResponse {
  permissions: { key: EditablePermissionKey; label: string; description: string; shippedRoles: UserRole[] }[];
  grants: PermissionGrants;
  editableRoles: UserRole[];
}
