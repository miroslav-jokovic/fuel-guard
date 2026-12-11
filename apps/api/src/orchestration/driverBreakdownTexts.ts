// src/orchestration/ — the sanctioned home of cross-module chains (P1.8): messaging's driver line hears a BREAKDOWN
// text, roadrepair's door opens the unit's case. Neither module imports the other (lint:boundaries).
import type { SupabaseClient } from "@supabase/supabase-js";
import { REPAIRS_POLICY, driverReplySignal } from "@silvicom/shared";
import type { Env } from "../env.js";
import { redactNumber, sendSms } from "../lib/sms.js";
import { orgModuleSet } from "../middleware/requireModule.js";
import { DRIVER_TEXT_LINE, type InboundMessage } from "../modules/messaging/index.js";
import {
  isBreakdownFailure,
  openBreakdownAsPolicy,
  readDriverTruck,
  type BreakdownFailure,
  type BreakdownPolicyInput,
  type DriverTruck,
} from "../modules/roadrepair/index.js";

/**
 * D-RW83 slice 2 (lane M, 2026-12-11): a driver texts `BREAKDOWN` to the driver line, and the truck the roster
 * assigns them gets the signal on its ONE case — through roadrepair's detectors' door (0740 + 0746,
 * `open_breakdown_as_policy`) as `policy:repairs`, `opened_from = 'driver_reply'`. The signal is the ledger row
 * (`communications.id`), never the words (0740 keeps no source text; the case page will read them by id, lane R).
 *
 * ── GATED LIKE THE APP BUTTON, NOT LIKE THE DETECTORS ──────────────────────────────────────────────
 * The detectors open cases from Samsara warnings nobody asked about, so they sit behind `repairs_cases` (Shadow until
 * the owner saves it). A BREAKDOWN text is the driver's own report, the same act as the app's "Report a breakdown"
 * (S8a), which opens a case whenever the `roadrepair` module is on. So this is gated on that module alone: with
 * Breakdowns off nothing opens and nothing is answered, exactly as before this change.
 *
 * ── ONE ANSWER, TO THE DRIVER'S OWN TEXT (MAIN's Q4, 2026-12-11) ───────────────────────────────────
 * A transactional answer, as HELP's is: "the office has it, for truck N" when a case was opened or told, or "call your
 * dispatcher" when the roster gives the driver no truck — never a guessed unit. A replayed text (Telnyx re-delivery:
 * same ledger row, so the door writes nothing, `recorded: false`) is not answered twice. The HELP reply's words are
 * not touched (they are in the toll-free number's verified filing).
 *
 * ── AFTER THE LEDGER, NEVER IN THE WEBHOOK'S WAY ───────────────────────────────────────────────────
 * The text is already in the ledger when this runs. A refusal (BD001: a truck deleted since the roster read) or a
 * fault is logged and the webhook still answers ok: a 500 would make Telnyx re-deliver.
 */

export interface DriverBreakdownTextDeps {
  roadrepairOn(orgId: string): Promise<boolean>;
  readDriverTruck(orgId: string, driverId: string): Promise<DriverTruck | null>;
  openFromSignal(orgId: string, input: BreakdownPolicyInput): Promise<{ id: string; created: boolean; recorded: boolean } | BreakdownFailure>;
  /** The one answer, on the driver line, to the number that texted. */
  reply(body: string): Promise<boolean>;
}

export interface DriverBreakdownTextResult {
  opened: number;
  added: number;
  unchanged: number;
  noTruck: number;
  off: number;
  refused: number;
  answered: boolean;
}

export const BREAKDOWN_TEXT_NO_TRUCK_REPLY =
  "We got your BREAKDOWN text, but we could not tell which truck is yours. Please call your dispatcher.";
export const breakdownTextReply = (units: readonly string[]): string =>
  `Got it. The office has your breakdown report for truck ${units.join(", ")}.`;

export async function openDriverBreakdownTexts(
  rows: readonly InboundMessage[],
  at: Date,
  d: DriverBreakdownTextDeps,
): Promise<DriverBreakdownTextResult> {
  const out: DriverBreakdownTextResult = { opened: 0, added: 0, unchanged: 0, noTruck: 0, off: 0, refused: 0, answered: false };
  const told: string[] = [];
  for (const r of rows) {
    if (!(await d.roadrepairOn(r.orgId))) {
      out.off += 1;
      continue;
    }
    const truck = await d.readDriverTruck(r.orgId, r.driverId);
    if (!truck) {
      out.noTruck += 1;
      continue;
    }
    const res = await d.openFromSignal(r.orgId, {
      unit_kind: "truck",
      vehicle_id: truck.id,
      opened_from: "driver_reply",
      signal: driverReplySignal(r.communicationId, at.toISOString(), "sms"),
    });
    if (isBreakdownFailure(res)) {
      out.refused += 1;
      console.error("[driver-texts] BREAKDOWN case not opened", { orgId: r.orgId, driverId: r.driverId, code: res.code });
      continue;
    }
    if (res.created) out.opened += 1;
    else if (res.recorded) out.added += 1;
    else {
      out.unchanged += 1;
      continue;
    }
    told.push(truck.unitNumber ?? "on your record");
  }
  const body = told.length > 0 ? breakdownTextReply(told) : out.noTruck > 0 ? BREAKDOWN_TEXT_NO_TRUCK_REPLY : null;
  if (body) out.answered = await d.reply(body);
  return out;
}

/** The production wiring: the org's module set, roadrepair's truck rule and door, and the driver line. */
export function driverBreakdownTextDeps(admin: SupabaseClient, env: Env, phone: string): DriverBreakdownTextDeps {
  return {
    roadrepairOn: async (orgId) => (await orgModuleSet(admin, orgId, ["roadrepair"])).has("roadrepair"),
    readDriverTruck: (orgId, driverId) => readDriverTruck(admin, orgId, driverId),
    openFromSignal: (orgId, input) => openBreakdownAsPolicy(admin, orgId, REPAIRS_POLICY, input),
    reply: async (body) => {
      const sent = await sendSms(env, { to: phone, body, line: DRIVER_TEXT_LINE });
      if (!sent.ok) console.error(`[driver-texts] BREAKDOWN answer not sent to=${redactNumber(phone)}: ${sent.detail ?? "send failed"}`);
      return sent.ok;
    },
  };
}
