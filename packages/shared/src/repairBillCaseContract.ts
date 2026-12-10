import { z } from "zod";
import { REPAIR_BILL_WORKER_HAND_OFF_REASONS, type RepairBillWorkerHandOffReason } from "./ops/playbooks/repairBills.js";

/**
 * The bills on one Follow-ups case (REPAIR-WORKER-PLAN; lane B audit B#3, MAIN ruling 2026-12-10 Q1, migration 0770).
 *
 * A `repair_bills` hand-off opens a case on the bill's truck (or on the bill itself, D-RW49), and a second bill on the
 * same subject that day JOINS that case (D-ORC8). So the case drawer lists every bill whose ledger row names the case
 * (`repair_bill_mails.follow_up_id`) — one line per bill, with why it is a person's, its file, and the invoice number
 * and total as the reader read them — instead of one detail on the case that the next bill would overwrite.
 */

/**
 * The matcher's reasons (the api's `matchBill.ts`: which rung of the ladder was not exact). They live here, beside the
 * worker's own (`REPAIR_BILL_WORKER_HAND_OFF_REASONS`), so the desk's words below are checked against BOTH lists by the
 * compiler: a reason added to either one without its words does not build.
 */
export const REPAIR_BILL_MATCH_HAND_OFF_REASONS = [
  "no_store",
  "two_stores",
  "store_conflict",
  "no_bill_number",
  "no_unit",
  "two_units",
  "vin_not_in_fleet",
  "two_open_work_orders",
  "printed_number_elsewhere",
  "nothing_open",
] as const;
export type RepairBillMatchHandOffReason = (typeof REPAIR_BILL_MATCH_HAND_OFF_REASONS)[number];

export type RepairBillHandOffReason = RepairBillWorkerHandOffReason | RepairBillMatchHandOffReason;

/** Why a bill is a person's, in the office's words (the ledger's `hand_off_reason`). */
export const REPAIR_BILL_HAND_OFF_REASON_TEXT: Readonly<Record<RepairBillHandOffReason, string>> = {
  read_failed: "The bill could not be read",
  read_never_finished: "Reading the bill did not finish within a day",
  intake_refused: "The file could not be opened as a bill (too small, too many pages, locked, or not a PDF or photo)",
  not_a_bill: "An estimate or quote, not a bill",
  credit: "A credit — a person checks every credit",
  does_not_add_up: "The lines do not add up to the printed total",
  cannot_tell_if_it_adds_up: "Too little is printed to check the total",
  invoice_already_in_fleetpal: "This invoice number is already on a purchase order at this shop",
  file_already_settled: "This same file was already handled",
  fleetpal_wo_without_360_order: "It matches an open FleetPal work order that has no 360 work order behind it",
  no_store: "The shop is not in FleetPal's vendor list",
  two_stores: "Two FleetPal shops fit this bill",
  store_conflict: "The bill's shop details point to different FleetPal shops",
  no_bill_number: "No invoice number is printed",
  no_unit: "No truck or trailer of ours is named on the bill",
  two_units: "Two of our trucks or trailers fit this bill",
  vin_not_in_fleet: "The VIN on the bill is not in our fleet",
  two_open_work_orders: "Two open work orders fit this bill",
  printed_number_elsewhere: "Our number printed on the bill is not on any open work order for this truck at this shop",
  nothing_open: "No open work order for this truck at this shop",
};

const KNOWN_REASONS: ReadonlySet<string> = new Set([...REPAIR_BILL_WORKER_HAND_OFF_REASONS, ...REPAIR_BILL_MATCH_HAND_OFF_REASONS]);

/** The words for a stored reason; a reason this build does not know is shown as stored, never hidden. */
export function repairBillHandOffText(reason: string | null): string | null {
  if (!reason) return null;
  return KNOWN_REASONS.has(reason) ? REPAIR_BILL_HAND_OFF_REASON_TEXT[reason as RepairBillHandOffReason] : reason;
}

/** One bill on a case, as the drawer lists it. */
export const followUpCaseBillSchema = z.object({
  /** The ledger row (`repair_bill_mails.id`); the file route takes it. */
  id: z.string().min(1),
  fileName: z.string().nullable(),
  mailbox: z.string(),
  receivedAt: z.string(),
  /** Why it is a person's, in words (`repairBillHandOffText`); null while the row is not settled. */
  reason: z.string().nullable(),
  /** As printed and read; null when the read has not finished, failed, or found none. */
  invoiceNumber: z.string().nullable(),
  total: z.string().nullable(),
  vendorName: z.string().nullable(),
  /** False for a file intake refused: it was never stored, so there is nothing to open. */
  hasFile: z.boolean(),
});
export type FollowUpCaseBill = z.infer<typeof followUpCaseBillSchema>;
