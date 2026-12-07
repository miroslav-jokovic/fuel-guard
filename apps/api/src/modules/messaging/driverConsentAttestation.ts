import type { SupabaseClient } from "@supabase/supabase-js";
import {
  normalisePhone,
  planEmploymentAttestation,
  resolveDriverType,
  type AttestationCandidate,
  type AttestationEntry,
  type AttestationSkip,
  type DriverAttestationPlan,
  type DriverAttestationResult,
  type RecordEmploymentAttestationRequest,
} from "@silvicom/shared";
import { writeAudit } from "../../lib/audit.js";
import { readDriverContactConsents, recordDriverContactConsents, type ContactConsentRecord } from "./driverContactConsents.js";
import type { DriverLineTexter } from "./driverLine.js";

/**
 * The owner records the consent the carrier's company drivers already gave (OPERATIONS-ORCHESTRATOR-PLAN D-ORC121;
 * the rule of who is in it and why it is consent: `driverConsentAttestation.ts` in shared).
 *
 * Two steps, as the bulk form send (`driverConsentFormSend.ts`) has: the PLAN names every active driver and where
 * they fall — to record, an owner-operator's driver (the form), no number, said no, already agreed — and the RECORD
 * takes the ids the owner saw, plans again, and writes only those still to record. What is written per driver:
 *   1. one `attested` grant per channel in ONE insert for the whole batch (`recordDriverContactConsents`), the owner
 *      as `recorded_by`, the confirmed words and their version;
 *   2. then the driver line's agreement for the number (`texter.agree`, with the same words), because the send
 *      gates need both (`lineGates`). Evidence first, as `recordVerbalConsent` does: a cut-off run leaves grants a
 *      text cannot use, never a text with no grant — and the planner counts a texts grant with no line row as still
 *      to record, so pressing again finishes it.
 *   3. one audit row for the act, naming the owner, the words' version and the drivers.
 *
 * Every read is org-scoped: the service role bypasses RLS.
 */

interface RosterRow {
  id: string;
  full_name: string | null;
  phone: string | null;
  driver_type: string | null;
}

/** Every active, unarchived driver of the carrier, as the planner reads them. */
async function candidates(admin: SupabaseClient, orgId: string): Promise<AttestationCandidate[]> {
  const [drivers, org, line] = await Promise.all([
    admin.from("drivers").select("id, full_name, phone, driver_type").eq("org_id", orgId).eq("status", "active").is("archived_at", null).order("full_name"),
    admin.from("organizations").select("default_driver_type").eq("id", orgId).maybeSingle(),
    admin.from("driver_text_numbers").select("phone, stopped_at").eq("org_id", orgId),
  ]);
  if (drivers.error) throw new Error(`drivers: ${drivers.error.message}`);
  if (org.error) throw new Error(`organizations: ${org.error.message}`);
  if (line.error) throw new Error(`driver_text_numbers: ${line.error.message}`);
  const rows = (drivers.data ?? []) as RosterRow[];
  const orgDefault = (org.data as { default_driver_type: string | null } | null)?.default_driver_type ?? null;
  const lineState = new Map(((line.data ?? []) as Array<{ phone: string; stopped_at: string | null }>).map((r) => [r.phone, r.stopped_at ? "stopped" as const : "agreed" as const]));
  const consents = await readDriverContactConsents(admin, orgId, rows.map((r) => r.id));
  return rows.map((r) => {
    const phone = normalisePhone(r.phone);
    return {
      driverId: r.id, name: r.full_name?.trim() || "Unnamed driver", driverType: resolveDriverType(r.driver_type, orgDefault),
      phone, line: (phone && lineState.get(phone)) || "none", consent: consents.get(r.id)!,
    };
  });
}

export async function planAttestation(admin: SupabaseClient, orgId: string, carrier: string): Promise<DriverAttestationPlan> {
  return planEmploymentAttestation(await candidates(admin, orgId), carrier);
}

export interface AttestationCtx {
  orgId: string;
  /** The owner (the route is admin-only, `drivers.consent-attestation`). */
  actorId: string;
  carrier: string;
  now: Date;
}

export async function recordAttestation(
  admin: SupabaseClient,
  texter: DriverLineTexter,
  ctx: AttestationCtx,
  body: RecordEmploymentAttestationRequest,
): Promise<{ ok: true; result: DriverAttestationResult } | { ok: false; reason: "words_changed" }> {
  const all = await candidates(admin, ctx.orgId);
  const plan = planEmploymentAttestation(all, ctx.carrier);
  // What the owner read must be what is stored: words that moved while the dialog was open are refused whole.
  if (body.wordsVersion !== plan.wordsVersion) return { ok: false, reason: "words_changed" };

  const asked = new Set(body.driverIds);
  const recorded: AttestationEntry[] = plan.toRecord.filter((e) => asked.has(e.driverId));
  const recordedIds = new Set(recorded.map((e) => e.driverId));
  const nameOf = new Map(all.map((c) => [c.driverId, c.name]));
  const notRecorded: AttestationSkip[] = [...asked].filter((id) => !recordedIds.has(id)).map((id) => ({ driverId: id, name: nameOf.get(id) ?? "Not an active driver" }));
  const phoneOf = new Map(all.map((c) => [c.driverId, c.phone!]));

  const at = ctx.now.toISOString();
  const facts: ContactConsentRecord[] = recorded.flatMap((e) => e.channels.map((channel) => ({
    orgId: ctx.orgId, driverId: e.driverId, phone: phoneOf.get(e.driverId)!, channel, state: "granted" as const, method: "attested" as const,
    words: plan.words, wordsVersion: plan.wordsVersion, recordedBy: ctx.actorId, sourceRef: "employment_attestation", at,
  })));
  await recordDriverContactConsents(admin, facts);
  for (const e of recorded) {
    if (e.channels.includes("texts")) await texter.agree(admin, ctx.orgId, phoneOf.get(e.driverId)!, ctx.actorId, ctx.now, { text: plan.words, version: plan.wordsVersion });
  }
  await writeAudit(admin, {
    orgId: ctx.orgId, actorId: ctx.actorId, action: "driver_consent.employment_attested", entity: "organizations", entityId: ctx.orgId,
    meta: {
      wordsVersion: plan.wordsVersion, drivers: recorded.length,
      texts: recorded.filter((e) => e.channels.includes("texts")).length, calls: recorded.filter((e) => e.channels.includes("calls")).length,
      driverIds: recorded.map((e) => e.driverId),
    },
  });
  return { ok: true, result: { recorded, notRecorded } };
}
