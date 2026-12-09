// What the `repair_bills` worker does with one read bill (REPAIR-WORKER-PLAN RW-B4; MAIN rulings D-RW52, D-RW53) —
// pure: the bill as read (RW-B1), the matcher's answer (RW-B2), and the arithmetic, in, one reason out.
//
// In this version every outcome is a hand-off (repairBills.ts in packages/shared says why): the reason is what the
// person is told and what the ledger keeps. The order is the order a person would check: is it a bill at all, is it
// a credit (Q-RW9), is it already in FleetPal, where does it belong, does it add up. The exact match comes last and,
// until lane W's draft carries the FleetPal work order (D-RW52), is handed off with its own reason — so the replay
// counts how many bills the draft path will take over, and the switch to drafting changes one line.
import { moneyCents, repairBillArithmetic, type RepairBill } from "@silvicom/shared";
import type { BillMatch } from "../../../modules/fleetpal/index.js";

export interface RepairBillDecision {
  reason: string;
  /** The FleetPal unit the matcher found, exactly or not — the case goes on that truck or trailer (D-RW49). */
  unitFleetpalId: string | null;
}

// The title as printed: "ESTIMATE", "QUOTE", "CREDIT MEMO". Whole words, so "QUOTED PRICE" on an invoice is not one.
const NOT_A_BILL = /\b(estimate|quote|quotation)\b/i;
const CREDIT = /\bcredit\b/i;

export function decideRepairBill(bill: RepairBill, match: BillMatch): RepairBillDecision {
  const out = (reason: string): RepairBillDecision => ({ reason, unitFleetpalId: match.unitFleetpalId ?? null });
  if (bill.title && NOT_A_BILL.test(bill.title)) return out("not_a_bill");
  const total = moneyCents(bill.total);
  if ((bill.title && CREDIT.test(bill.title)) || (total !== null && total < 0)) return out("credit");
  if (match.outcome === "duplicate") return out(match.why === "same_file" ? "file_already_settled" : "invoice_already_in_fleetpal");
  if (match.outcome === "hand_off") return out(match.reason);
  const sum = repairBillArithmetic(bill);
  if (sum.verdict === "does_not_add_up") return out("does_not_add_up");
  if (sum.verdict === "cannot_tell") return out("cannot_tell_if_it_adds_up");
  // An exact match to an open FleetPal work order. D-RW52: drafted once lane W's draft names that work order and
  // lane F reuses it; until then a person enters it, as today.
  return out("fleetpal_wo_without_360_order");
}
