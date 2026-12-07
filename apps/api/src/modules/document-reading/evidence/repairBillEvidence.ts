import type { FieldEvidence, RepairBill } from "@silvicom/shared";
import { positionalEvidence } from "./positionalEvidence.js";
import type { OcrPage } from "./rowWitness.js";

/**
 * A repair bill's evidence (REPAIR-WORKER-PLAN D-RW4, RW-B1): `positionalEvidence`'s rule with ONE reader,
 * `mvr_report`'s — the approver is the second witness (D-RW24), and `repairBillArithmetic` the money's. The OCR
 * witness is asked about the values the match and the money rest on: the invoice number and date, the total, and the
 * unit's number and VIN, so the approver sees which of them the page's own characters back.
 */
const DECIDING = [
  /^invoiceNumber$/,
  /^invoiceDate$/,
  /^total$/,
  /^unit\.(unitNumber|vin)$/,
];

type Doc = Partial<RepairBill>;

export function repairBillEvidence(
  a: Doc,
  b: Doc | null,
  ruleVersion: string,
  ocr: readonly OcrPage[] | null = null,
  textLayer: readonly OcrPage[] | null = null,
): FieldEvidence[] {
  return positionalEvidence({ deciding: DECIDING, readers: 1 }, a, b, ruleVersion, ocr, textLayer);
}
