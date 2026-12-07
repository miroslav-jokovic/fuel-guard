import { z } from "zod";
import type { FieldCriticality } from "./shippingDocumentContract.js";

/**
 * RepairBill — the `repair_bill` profile's contract (REPAIR-WORKER-PLAN D-RW4, RW-B1; DOCUMENT-READER-PLAN D-DR1). One
 * outside shop's bill — an invoice or a receipt, a PDF or a phone photo — read once into what the bills worker needs
 * to match it (D-RW5: the unit, the vendor store, our work order) and to draft a 360 work order a person approves
 * (D-RW24): the invoice's number, date and total and every line behind the total.
 *
 * ── ONE READER, AND TWO WITNESSES THAT ARE NOT A MODEL ─────────────────────────────────────────────
 * `readers: 1`, `compliance_paper`'s and `mvr_report`'s rule (D-UF8). Nothing read here reaches FleetPal unseen:
 * every work order is approved by a person holding `maintenance.approve_work_orders` (D-RW24, D-RW25), who sees the
 * bill beside the draft. The second witness the money gets is CODE: `repairBillArithmetic` refuses to call a bill
 * whose lines do not reach its printed total "adds up" (D-RW29 A1), and only "adds up" may be drafted without a
 * hand-off.
 *
 * ── DATA AS PRINTED (D-DR2) ─────────────────────────────────────────────────────────────────────
 * Every value is the bill's text: an amount is the printed string ("$1,234.56", "(25.00)"), a date the printed date.
 * Turning them into cents and days is code's (`repairBillArithmetic`, the matcher), where a test can pin it. The one
 * judgement asked of the reader is each line's KIND, which D-RW4 lists — labor, part, fee, tax, tow, discount — so
 * the arithmetic can tell a discount from a charge when the bill prints it without a sign; `other` when it is none.
 *
 * ── WHAT IS NOT READ ────────────────────────────────────────────────────────────────────────────
 * Card numbers, payment authorisations, signatures, and the names of the shop's staff or of our driver. The match
 * needs the store and the truck, not people; what we do not transcribe cannot leak.
 *
 * Every field defaults to null (a list to [], a group to null, `partySchema`'s way), so `parse({})` is the empty bill.
 */

const str = (what: string) => z.string().nullable().default(null).describe(what);

export const REPAIR_BILL_PROFILE_VERSION = "repair_bill-1.0.0";

/** D-RW4's line kinds, plus `other` for a printed line that is none of them. */
export const REPAIR_BILL_LINE_KINDS = ["labor", "part", "fee", "tax", "tow", "discount", "other"] as const;
export type RepairBillLineKind = (typeof REPAIR_BILL_LINE_KINDS)[number];

const lineSchema = z.object({
  kind: z
    .enum(REPAIR_BILL_LINE_KINDS)
    .nullable()
    .default(null)
    .describe("What the line is: labor, part, fee (shop supplies, disposal, environmental, mileage), tax, tow, discount, or other."),
  description: str("The line's description, as printed."),
  partNumber: str("The part number on the line, if printed."),
  quantity: str("The quantity or hours, as printed."),
  unitPrice: str("The unit price or rate, as printed."),
  amount: str("The line's extended amount, exactly as printed with its sign or brackets — the money this line adds to the bill."),
});

export const repairBillSchema = z.object({
  title: str("The document's own title, as printed — for example INVOICE, RECEIPT, ESTIMATE, QUOTE, CREDIT MEMO, WORK ORDER."),
  vendor: z.object({
    name: str("The shop's or company's name, as printed at the top of the bill."),
    storeNumber: str("The store, location or branch number, as printed (for example a chain's store #)."),
    street: str("The shop's street address, as printed."),
    city: str("The shop's city, as printed."),
    state: str("The shop's state, as printed."),
    zip: str("The shop's ZIP code, as printed."),
    phone: str("The shop's phone number, as printed."),
  }).nullable().default(null),
  invoiceNumber: str("The invoice or receipt number, every character as printed."),
  invoiceDate: str("The invoice date, exactly as printed."),
  references: z.object({
    purchaseOrderNumber: str("The customer's PO number printed on the bill, as printed."),
    workOrderNumber: str("A customer work order or repair order number printed on the bill, as printed."),
  }).nullable().default(null),
  unit: z.object({
    unitNumber: str("The customer's unit, truck, trailer or fleet number, as printed."),
    vin: str("The vehicle identification number (VIN), every character as printed."),
    odometer: str("The odometer or mileage reading, as printed."),
  }).nullable().default(null),
  complaint: str("The complaint or reason for the repair, as printed."),
  cause: str("The cause found, as printed."),
  correction: str("The correction or work performed, as printed."),
  lines: z.array(lineSchema).default([]).describe("Every charge, tax and discount line, in the order printed."),
  subtotal: str("The subtotal, exactly as printed, if one is printed."),
  total: str("The bill's total or amount due, exactly as printed with its sign or brackets."),
});
export type RepairBill = z.infer<typeof repairBillSchema>;
export type RepairBillLine = RepairBill["lines"][number];

export const emptyRepairBill = (): RepairBill => repairBillSchema.parse({});

/**
 * Read in two requests (DOCUMENT-READER-PLAN Q-DR11), because the whole bill is 29 nullable fields and structured
 * outputs refuse more than 16 per request: measured 2026-12-07, the API answered 400 "29 parameters with type arrays
 * or anyOf … limit: 16". Who and which bill in one; the truck, the work and the money in the other — so every amount
 * the arithmetic sums, and the total it sums to, are read in ONE answer. Each section stays strictly under 16
 * (`wireSchema.test.ts` pins every sectioned profile): header 14, body 15.
 */
export const REPAIR_BILL_SECTIONS = [
  { name: "header", groups: ["title", "invoiceNumber", "invoiceDate", "vendor", "references"] },
  { name: "body", groups: ["unit", "complaint", "cause", "correction", "lines", "subtotal", "total"] },
] as const;

/**
 * What the money and the match rest on: a wrong one records money against the wrong truck or shop, or a wrong amount.
 * Read at the engine's bar.
 */
const DECIDING_PATHS = [
  /^invoiceNumber$/,
  /^invoiceDate$/,
  /^total$/,
  /^subtotal$/,
  /^lines\[\d+\]\.(amount|kind)$/,
  /^unit\.(unitNumber|vin)$/,
  /^vendor\.(storeNumber|phone|street|zip)$/,
  /^references\.(purchaseOrderNumber|workOrderNumber)$/,
];
export function repairBillFieldCriticality(path: string): FieldCriticality {
  return DECIDING_PATHS.some((rx) => rx.test(path)) ? "engine" : "standard";
}
