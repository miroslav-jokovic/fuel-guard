import type { SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "../../../env.js";
import { readComponentCodes } from "../componentCodes.js";
import { all } from "./pagedReads.js";

/**
 * A bill job's VMRS component comes from OUR table, never free text (REPAIR-WORKER-PLAN D-RW10, RW-B2).
 *
 * "Our table" is every component this fleet's jobs have ever carried in FleetPal: 264 distinct components over
 * 14,940 jobs on production (2026-12-07, every job has one — M6). The bills playbook's model proposes a code
 * from that list (RW-B4); this file is the code that holds it to the list: a proposal that is not a VMRS code,
 * or is one this fleet has never used, is a hand-off with its reason — never a new component created or a near
 * code taken. A code maps back to FleetPal's opaque component id, which is what a job is written with.
 *
 * Codes only (`componentCodes`, D-FP8): the licensed descriptions never leave `vmrs.ts`. Whether the model may see
 * them to choose is RW-B4's question, not this file's.
 */

/** A VMRS code as FleetPal returns it: system, system-assembly, or system-assembly-component, letters allowed. */
export const VMRS_CODE = /^[0-9A-Z]{1,3}(-[0-9A-Z]{3}){0,2}$/;

export interface ComponentChoice {
  code: string;
  componentId: string;
  /** Jobs that carried it: the order the playbook lists choices in. */
  uses: number;
}

export type ComponentPick =
  | { kind: "component"; code: string; componentId: string }
  | { kind: "hand_off"; reason: "no_component" | "not_a_vmrs_code" | "not_in_our_table" };

/** Distinct codes over the jobs' resolved components, most used first; a component that resolved to nothing is left out. */
export function componentChoices(jobs: readonly { componentId: string | null }[], codes: ReadonlyMap<string, string | null>): ComponentChoice[] {
  const byCode = new Map<string, ComponentChoice>();
  for (const j of jobs) {
    const code = j.componentId ? codes.get(j.componentId) : null;
    if (!j.componentId || !code || !VMRS_CODE.test(code)) continue;
    const c = byCode.get(code) ?? { code, componentId: j.componentId, uses: 0 };
    c.uses += 1;
    byCode.set(code, c);
  }
  return [...byCode.values()].sort((a, b) => b.uses - a.uses || a.code.localeCompare(b.code));
}

export function pickComponent(proposed: string | null, choices: readonly ComponentChoice[]): ComponentPick {
  const code = (proposed ?? "").trim().toUpperCase();
  if (!code) return { kind: "hand_off", reason: "no_component" };
  if (!VMRS_CODE.test(code)) return { kind: "hand_off", reason: "not_a_vmrs_code" };
  const hit = choices.find((c) => c.code === code);
  return hit ? { kind: "component", code, componentId: hit.componentId } : { kind: "hand_off", reason: "not_in_our_table" };
}

/**
 * The org's choices, live: every job's component id (org-filtered), resolved to codes with the org's own key.
 * `null` when the org has no FleetPal connection. An outage throws (`componentCodes`): a bill run waits rather
 * than offering a list with holes in it.
 */
export async function readComponentChoices(admin: SupabaseClient, env: Env, orgId: string): Promise<ComponentChoice[] | null> {
  const jobs = await readJobComponents(admin, orgId);
  const codes = await readComponentCodes(admin, env, orgId, [...new Set(jobs.flatMap((j) => (j.componentId ? [j.componentId] : [])))]);
  return codes ? componentChoices(jobs, codes) : null;
}

/** Every job's work order and component id, org-filtered (the replay leaves a bill's own work order out). */
export async function readJobComponents(admin: SupabaseClient, orgId: string): Promise<{ workOrderId: string | null; componentId: string | null }[]> {
  const rows = await all<{ work_order_fleetpal_id: string | null; component: string | null }>((a, b) => admin.from("fleetpal_jobs")
    .select("work_order_fleetpal_id, component").eq("org_id", orgId).order("fleetpal_id").range(a, b));
  return rows.map((r) => ({ workOrderId: r.work_order_fleetpal_id, componentId: r.component }));
}
