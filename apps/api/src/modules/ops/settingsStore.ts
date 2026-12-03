// The settings, promotion and confirmation reads and writes (OPERATIONS-ORCHESTRATOR-PLAN ORC-K4b). Every
// write goes through one of 0701's two functions, so a mode never changes without its `ops_promotions` row
// and a confirmation never moves an action without moving its run.
//
// ORG-SCOPED: every read names its org, except the global switch, which has none (0700) — proven by
// routes.test.ts "a playbook never saved reads watch, under the cap, beside the global switch, with evidence
// that says what is not recorded" and "a safety manager confirms a held action on the safety desk"
// (`expectOrgScoped`).
import type { SupabaseClient } from "@supabase/supabase-js";
import { wilsonLowerBound, type OpsActionStatus, type OpsEvidenceView, type OpsMode, type OpsPromotionEvidence, type OpsRunState, type OpsSettingsPatch } from "@silvicom/shared";

/** A refusal from 0701's functions, by Postgres errcode — the route maps it to a status. */
export class OpsWriteRefused extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "OpsWriteRefused";
  }
}

const fail = (what: string, error: { message: string } | null): never => {
  throw new Error(`ops settings: ${what} failed: ${error?.message ?? "no data"}`);
};

/** 0701's refusals become `OpsWriteRefused`; anything else is a failure. */
export const refuseOrFail = (what: string, error: { message: string; code?: string }): never => {
  if (error.code && ["OP002", "22023", "23503", "23514", "P0002", "42501"].includes(error.code)) throw new OpsWriteRefused(error.code, error.message);
  return fail(what, error);
};

export interface OpsSettingsRow {
  mode: OpsMode;
  pilotVehicleIds: string[];
  holdoutVehicleIds: string[];
  /** 0703 `pilot_all`: the explicit fleet-wide act (D-ORC34, Q-ORC15). */
  pilotAll: boolean;
  limits: { perDriverPerDay?: number; perOrgPerDay?: number } | null;
  escalationMinutes: number[] | null;
  updatedAt: string;
}

/** The playbook's own row and the org cap row `*`, each null when the org never saved one. */
export async function readPlaybookSettings(admin: SupabaseClient, orgId: string, playbookKey: string): Promise<{ own: OpsSettingsRow | null; cap: OpsMode | null }> {
  const { data, error } = await admin
    .from("ops_playbook_settings")
    .select("playbook_key, mode, pilot_vehicle_ids, holdout_vehicle_ids, pilot_all, limits, escalation_minutes, updated_at")
    .eq("org_id", orgId)
    .in("playbook_key", [playbookKey, "*"]);
  if (error) fail("read ops_playbook_settings", error);
  type Row = { playbook_key: string; mode: OpsMode; pilot_vehicle_ids: string[] | null; holdout_vehicle_ids: string[] | null; pilot_all: boolean | null; limits: OpsSettingsRow["limits"]; escalation_minutes: number[] | null; updated_at: string };
  const rows = (data ?? []) as Row[];
  const own = rows.find((r) => r.playbook_key === playbookKey && playbookKey !== "*");
  const cap = rows.find((r) => r.playbook_key === "*");
  return {
    own: own
      ? { mode: own.mode, pilotVehicleIds: own.pilot_vehicle_ids ?? [], holdoutVehicleIds: own.holdout_vehicle_ids ?? [], pilotAll: own.pilot_all === true, limits: own.limits, escalationMinutes: own.escalation_minutes, updatedAt: own.updated_at }
      : null,
    cap: cap?.mode ?? null,
  };
}

/** Every saved mode of the org, by playbook key (`*` is the cap): one read for the playbook list. */
export async function readOrgModes(admin: SupabaseClient, orgId: string): Promise<Map<string, OpsMode>> {
  const { data, error } = await admin.from("ops_playbook_settings").select("playbook_key, mode").eq("org_id", orgId).limit(1000);
  if (error) fail("read ops_playbook_settings", error);
  return new Map(((data ?? []) as Array<{ playbook_key: string; mode: OpsMode }>).map((r) => [r.playbook_key, r.mode]));
}

/** `ops.disabled` (0700). Missing or unreadable reads as disabled, exactly as the runner reads it (fail closed). */
export async function readGlobalSwitch(admin: SupabaseClient): Promise<{ disabled: boolean; reason: string | null }> {
  const { data, error } = await admin.from("ops_global_switch").select("disabled, reason").eq("id", true).maybeSingle();
  const row = data as { disabled: boolean; reason: string | null } | null;
  if (error || !row) return { disabled: true, reason: "The switch could not be read, so the orchestrator treats it as off." };
  return { disabled: row.disabled, reason: row.reason };
}

/**
 * Writes a settings change through 0701 `ops_save_settings`. With `mode`, `from` must be the mode the caller
 * saw, and the `ops_promotions` row is written in the same transaction, carrying `evidence` as shown.
 */
export async function saveSettings(
  admin: SupabaseClient,
  s: { orgId: string; playbookKey: string; userId: string; patch: Omit<OpsSettingsPatch, "from" | "note">; from: OpsMode | null; evidence: Record<string, unknown> | null; note: string | null },
): Promise<{ mode: OpsMode; promotionId: string | null; updatedAt: string }> {
  const { data, error } = await admin.rpc("ops_save_settings", {
    p_org: s.orgId,
    p_playbook: s.playbookKey,
    p_user: s.userId,
    p_patch: s.patch,
    p_from_mode: s.from,
    p_evidence: s.evidence,
    p_note: s.note,
  });
  if (error) refuseOrFail("ops_save_settings", error);
  const row = (Array.isArray(data) ? data[0] : data) as { mode: OpsMode; promotion_id: string | null; updated_at: string } | null;
  if (!row) return fail("ops_save_settings", null);
  return { mode: row.mode, promotionId: row.promotion_id, updatedAt: row.updated_at };
}

/**
 * What a confirm route needs to know about an action before asking who may decide it (Q-ORC23): its capability,
 * who prepared it, and the playbook of the run it belongs to — whose declared case category names the desk, and
 * so the section, whose managers decide it. Both reads name the org; a run this org does not own reads as none.
 */
export async function readActionForDecision(
  admin: SupabaseClient,
  orgId: string,
  actionId: string,
): Promise<{ capability: string; status: OpsActionStatus; principal: string | null; playbookKey: string | null } | null> {
  const { data, error } = await admin.from("ops_actions").select("capability_key, status, principal, run_id, run_created_at").eq("org_id", orgId).eq("id", actionId).maybeSingle();
  if (error) fail("read ops_actions", error);
  const row = data as { capability_key: string; status: OpsActionStatus; principal: string | null; run_id: string | null; run_created_at: string | null } | null;
  if (!row) return null;
  let playbookKey: string | null = null;
  if (row.run_id && row.run_created_at) {
    const { data: run, error: runError } = await admin
      .from("ops_playbook_runs")
      .select("playbook_key")
      .eq("org_id", orgId)
      .eq("id", row.run_id)
      .eq("created_at", row.run_created_at)
      .maybeSingle();
    if (runError) fail("read ops_playbook_runs", runError);
    playbookKey = (run as { playbook_key: string } | null)?.playbook_key ?? null;
  }
  return { capability: row.capability_key, status: row.status, principal: row.principal, playbookKey };
}

/** A person's decision through 0701 `ops_confirm_action`: the event, `approved_by` and the run, in one transaction. */
export async function decideAction(
  admin: SupabaseClient,
  d: { orgId: string; actionId: string; userId: string; decision: "confirm" | "reject"; approvalsNeeded: 1 | 2; note: string | null },
): Promise<{ actionStatus: OpsActionStatus; runState: OpsRunState; approvals: number }> {
  const { data, error } = await admin.rpc("ops_confirm_action", {
    p_org: d.orgId,
    p_action: d.actionId,
    p_user: d.userId,
    p_decision: d.decision,
    p_approvals_needed: d.approvalsNeeded,
    p_note: d.note,
  });
  if (error) refuseOrFail("ops_confirm_action", error);
  const row = (Array.isArray(data) ? data[0] : data) as { action_status: OpsActionStatus; run_state: OpsRunState; approvals: number } | null;
  if (!row) return fail("ops_confirm_action", null);
  return { actionStatus: row.action_status, runState: row.run_state, approvals: row.approvals };
}

/**
 * The promotion evidence (D-ORC11, D-ORC26, D-ORC32) from when the playbook entered `mode`, for the versions
 * whose decisions count (`evidenceVersions`). Every count is 0703 `ops_promotion_evidence`'s — what each means
 * is defined there, once — and the Wilson lower bound is put beside each rate here, so the screen shows a
 * small sample's uncertainty (D-ORC32). Since ORC-K5 every field is recorded, so `unrecorded` is empty; it
 * stays in the view for the next rule whose record is not built yet (ORC-K4b).
 */
export async function readPromotionEvidence(
  admin: SupabaseClient,
  orgId: string,
  playbook: { key: string; versions: { from: number; to: number } },
  mode: OpsMode,
  timezone: string,
): Promise<OpsEvidenceView> {
  const { data: entered, error: enteredError } = await admin
    .from("ops_promotions")
    .select("created_at")
    .eq("org_id", orgId)
    .eq("playbook_key", playbook.key)
    .eq("to_mode", mode)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (enteredError) fail("read ops_promotions", enteredError);
  const since = (entered as { created_at: string } | null)?.created_at ?? null;

  const { data, error } = await admin.rpc("ops_promotion_evidence", {
    p_org: orgId,
    p_playbook: playbook.key,
    p_version_from: playbook.versions.from,
    p_version_to: playbook.versions.to,
    p_since: since,
    p_tz: timezone,
  });
  if (error) fail("ops_promotion_evidence", error);
  type Row = { reviewed: number; judged_real: number; reviewed_days: number; confirmed: number; approved_unchanged: number; confirmed_days: number; harmful_sends: number; harm_unchecked: number; expired: number };
  const row = (Array.isArray(data) ? data[0] : data) as Row | null;
  if (!row) return fail("ops_promotion_evidence", null);
  const counts: OpsPromotionEvidence = {
    reviewed: row.reviewed,
    real: row.judged_real,
    reviewedDays: row.reviewed_days,
    confirmed: row.confirmed,
    approvedUnchanged: row.approved_unchanged,
    confirmedDays: row.confirmed_days,
    harmful: row.harmful_sends,
    harmUnchecked: row.harm_unchecked,
  };
  return {
    counts,
    unrecorded: [],
    since,
    versions: playbook.versions,
    lowerBound: { real: wilsonLowerBound(counts.real, counts.reviewed), approvedUnchanged: wilsonLowerBound(counts.approvedUnchanged, counts.confirmed) },
    expired: row.expired,
  };
}
