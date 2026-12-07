import { z } from "zod";
import { contactAllowed, type ContactChannel, type ContactConsentNow } from "./driverContactConsent.js";
import { DRIVER_CONSENT_SELECT_MAX } from "./driverConsentForm.js";
import type { DriverType } from "./loadsLifecycle.js";
import { recordId } from "./recordId.js";

/**
 * The owner's attestation of the consent company drivers already gave (OPERATIONS-ORCHESTRATOR-PLAN D-ORC121, owner
 * 2026-12-07: "we have oral consent from all drivers already … all load information they are already receiving in
 * SMS"; "only drivers that are driving for owner operators are 1099, so we can send the consent forms to them").
 *
 * ── WHY THIS IS CONSENT, AND WHY IT IS RECORDED THIS WAY ────────────────────────────────────────────
 * A company driver is a W-2 employee who gave the carrier their mobile number for their work and already takes
 * work texts and calls on it every day. For texts and calls about that work — never marketing — the TCPA asks
 * for PRIOR EXPRESS consent, which may be oral, and a number given for a purpose is that consent for calls closely
 * related to it; WRITTEN consent is the telemarketing rule (47 CFR §64.1200(a)(2)). An AI voice is an "artificial
 * voice" (FCC 24-17), which needs the same prior express consent, not a different kind. So these drivers do not
 * need to be asked again; what 360 lacked was a RECORD of it, and the send gates read records only.
 *
 * The record says what happened, not what did not: method `attested` (0720), the owner's words below, the owner
 * as `recorded_by`. Writing these as `verbal` rows would claim the office read the filed script to each driver,
 * which nobody did — false evidence in an evidence table.
 *
 * ── WHO IS IN IT ────────────────────────────────────────────────────────────────────────────────────
 * Active company drivers only, as the roster's driver type says (`resolveDriverType`: the driver's own type, else
 * the carrier's default). An owner-operator's driver is not the carrier's employee, so the attestation cannot
 * speak for them: they are listed apart and get the signed form (CN1). The dialog names every driver on both
 * sides before anything is written, so a driver whose type is wrong on the roster is seen and fixed first.
 *
 * ── WHAT IT NEVER OVERRIDES ─────────────────────────────────────────────────────────────────────────
 * A driver's own "no" outranks the owner's word: a number that said STOP, or a channel whose newest fact is a
 * revocation (STOP, "stop calling", told the office — D-ORC73), is not attested. A channel already granted for the
 * driver's current number is not written twice.
 */

/**
 * The words the owner confirms, stored on every row the attestation writes (`driver_contact_consents.words`, and
 * the line's `driver_text_numbers.consent_text`, whose CHECK caps it at 600 — `employmentAttestationWords`
 * stays under it for a carrier name of up to 60 characters). Changing a word is a new version.
 */
export const DRIVER_EMPLOYMENT_ATTESTATION = {
  version: "driver-employment-attested-2026-12-07",
  template:
    "I confirm, for {carrier}: this driver is a W-2 employee of {carrier}. They gave us this mobile number for their work, agreed by word of mouth to be texted and called at it about their work, and already receive work texts at it. We record that as their consent to work texts and work calls at this number, including calls by an automated assistant. Never marketing. They can stop either at any time: reply STOP, say \"stop calling\" on a call, or tell the office.",
} as const;

export function employmentAttestationWords(carrier: string): string {
  const name = carrier.trim().slice(0, 60) || "the carrier";
  return DRIVER_EMPLOYMENT_ATTESTATION.template.replaceAll("{carrier}", name);
}

/** One driver as the planner needs them. `phone` is already normalised (`normalisePhone`), null when unusable. */
export interface AttestationCandidate {
  driverId: string;
  name: string;
  driverType: DriverType;
  phone: string | null;
  /**
   * The number on the driver line (0666): `stopped` = it replied STOP, and only their START lifts it; `none` = the
   * line has not agreed it yet. The send needs BOTH the line's row and the texts grant (`lineGates`), so a texts grant
   * whose line row is missing — a run cut off between the two writes — is still to record: a re-run finishes it.
   */
  line: "agreed" | "stopped" | "none";
  consent: ContactConsentNow;
}

export interface AttestationSkip {
  driverId: string;
  name: string;
}
export interface AttestationEntry extends AttestationSkip {
  /** What the attestation writes for this driver: the channels not already granted and not refused by them. */
  channels: ContactChannel[];
}

/** `POST /api/driver-consent/attest/plan` — who the attestation would record, and everyone it leaves out, by name. */
export interface DriverAttestationPlan {
  toRecord: AttestationEntry[];
  /** Drive for an owner-operator (1099): the attestation cannot speak for them — send them the signed form. */
  ownerOperators: AttestationSkip[];
  withoutPhone: AttestationSkip[];
  /** Said STOP, or withdrew texts and calls: their word stands. */
  declined: AttestationSkip[];
  /** Already agreed to both, at their current number. */
  alreadyAgreed: number;
  /** The exact words the owner confirms, and their version — echoed back on record. */
  words: string;
  wordsVersion: string;
}

/** Each channel the attestation may write for this driver. A channel the driver refused, or already granted here, is not one. */
function channelsFor(c: AttestationCandidate & { phone: string }): { channels: ContactChannel[]; refused: boolean } {
  const channels: ContactChannel[] = [];
  let refused = false;
  for (const ch of ["texts", "calls"] as const) {
    const said = ch === "texts" ? c.consent.texts : c.consent.calls;
    const stopped = ch === "texts" && c.line === "stopped";
    const lineMissing = ch === "texts" && c.line === "none";
    if (said === "revoked" || stopped) refused = true;
    else if (!contactAllowed(c.consent, ch, c.phone) || lineMissing) channels.push(ch);
  }
  return { channels, refused };
}

export function planEmploymentAttestation(candidates: readonly AttestationCandidate[], carrier: string): DriverAttestationPlan {
  const plan: DriverAttestationPlan = {
    toRecord: [], ownerOperators: [], withoutPhone: [], declined: [], alreadyAgreed: 0,
    words: employmentAttestationWords(carrier), wordsVersion: DRIVER_EMPLOYMENT_ATTESTATION.version,
  };
  for (const c of candidates) {
    const who = { driverId: c.driverId, name: c.name };
    if (c.driverType !== "company") plan.ownerOperators.push(who);
    else if (!c.phone) plan.withoutPhone.push(who);
    else {
      const { channels, refused } = channelsFor({ ...c, phone: c.phone });
      if (channels.length > 0) plan.toRecord.push({ ...who, channels });
      else if (refused) plan.declined.push(who);
      else plan.alreadyAgreed += 1;
    }
  }
  return plan;
}

/**
 * `POST /api/driver-consent/attest`. The ids are the ones the dialog showed, so the attestation covers exactly the
 * drivers the owner read; the API plans again and records only ids that are still to be recorded. `wordsVersion`
 * is the version shown: if the words changed while the dialog was open, nothing is recorded (`words_changed`).
 * `confirmed` is the owner's tick — the API refuses the body without it, so no client can attest by omission.
 */
export const recordEmploymentAttestationSchema = z
  .object({
    driverIds: z.array(recordId()).min(1).max(DRIVER_CONSENT_SELECT_MAX),
    wordsVersion: z.string().trim().min(1).max(100),
    confirmed: z.literal(true),
  })
  .strict();
export type RecordEmploymentAttestationRequest = z.infer<typeof recordEmploymentAttestationSchema>;

/** What the attestation wrote, and who it did not (no longer to be recorded when the API planned again). */
export interface DriverAttestationResult {
  recorded: AttestationEntry[];
  notRecorded: AttestationSkip[];
}
